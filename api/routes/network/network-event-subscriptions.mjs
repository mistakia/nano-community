import express from 'express'

import visitor_address from '#api/visitor-address.mjs'
import verify_turnstile_token from '#libs-server/network-event-subscriptions/verify-turnstile-token.mjs'
import { send_network_event_webhook_test } from '#libs-server/network-event-subscriptions/send-network-event-webhook.mjs'
import { NETWORK_EVENT_EMAIL_TAGS } from '#libs-server/network-event-subscriptions/send-network-event-email.mjs'
import {
  generate_webhook_signing_secret,
  verify_standard_webhook
} from '#libs-server/network-event-subscriptions/sign-standard-webhook.mjs'
import config from '#config'
import {
  WebhookAddressRefused,
  parse_webhook_url
} from '#libs-server/network-event-subscriptions/resolve-public-webhook-address.mjs'
import {
  decrypt_with_keyring,
  encrypt_with_keyring,
  generate_subscription_token,
  hash_email_address,
  hash_subscription_token,
  hash_visitor_address,
  normalize_email_address
} from '#libs-server/network-event-subscriptions/network-event-subscription-secrets.mjs'
import estimate_network_event_subscription, {
  load_estimate_network_events
} from '#libs-server/network-event-subscriptions/estimate-network-event-subscription.mjs'

import verify_community_request, {
  CommunityRequestError,
  is_plain_object
} from '#libs-server/verify-community-request.mjs'
import resolve_signer_account from '#libs-server/resolve-signer-account.mjs'
import { describe_internal_error } from '#libs-server/network-event-subscriptions/process-network-event-deliveries.mjs'

import {
  REPRESENTATIVE_ACCOUNT_RE,
  is_public_network_event_type
} from '#common/network-event-types.mjs'
import {
  ACCOUNT_EMAIL_KINDS,
  CONFIRMATION_EXPIRY_HOURS,
  DELIVERY_CHANNELS,
  DELIVERY_STATUSES,
  DESTINATION_STATUSES,
  EMAIL_CADENCES,
  MAX_ACCOUNT_EMAILS_PER_ADDRESS_PER_DAY,
  MAX_ACCOUNT_EMAILS_PER_VISITOR_PER_DAY,
  MAX_REPRESENTATIVE_ACCOUNTS_PER_SUBSCRIPTION,
  MAX_SUBSCRIPTIONS_PER_CONTACT_EMAIL_ADDRESS,
  MAX_SUBSCRIPTIONS_PER_OWNER_ACCOUNT,
  MAX_SUBSCRIPTIONS_PER_VISITOR_PER_DAY,
  MAX_WEBHOOK_DESTINATIONS_PER_SUBSCRIPTION,
  SUBSCRIPTION_STATUSES,
  TIMED_PAUSE_HOURS,
  WEBHOOK_SECRET_ROTATION_OVERLAP_HOURS
} from '#common/network-event-subscriptions.mjs'

const router = express.Router()

const MANAGEMENT_TOKEN_HEADER = 'network-event-subscription-token'
const UNSUBSCRIBE_PATH = '/api/network/subscriptions/email-unsubscribe'

const HOUR_MS = 60 * 60 * 1000
const DAY_MS = 24 * HOUR_MS
const CONFIRMATION_RESEND_INTERVAL_MS = 60 * 1000
const SEND_TEST_INTERVAL_MS = 10 * 1000
const RECENT_DELIVERY_LIMIT = 20
const ESTIMATE_CACHE_SECONDS = 5 * 60
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
// No display names, lists or quoting: one bare address, so each mailbox has
// one hash for the per-address caps.
const EMAIL_RE = /^[^\s@<>",;()]+@[^\s@<>",;()]+\.[^\s@<>",;()]+$/
const MAX_EMAIL_LENGTH = 254
const MAX_WEBHOOK_URL_LENGTH = 2048

// Swappable by specs, which run offline.
export const network_event_subscription_services = {
  verify_turnstile_token,
  send_network_event_webhook_test
}

// The query string of the unsubscribe path carries a token, so the access log
// records it redacted. Express routes paths case-insensitively, so the match
// is too.
export const redact_logged_url = (url) =>
  typeof url === 'string' && url.toLowerCase().startsWith(UNSUBSCRIBE_PATH)
    ? url.replace(/([?&]token=)[^&]*/g, '$1[redacted]')
    : url

const refuse = (status, message) => {
  throw new CommunityRequestError(status, message)
}

// Wraps a handler: a CommunityRequestError answers with its status, anything else is
// a 500 logged by class and code only, because a database error's message
// carries its query bindings, contact addresses among them.
const handle = (handler) => async (req, res) => {
  try {
    await handler(req, res)
  } catch (error) {
    if (error instanceof CommunityRequestError) {
      return res.status(error.status).send({ error: error.message })
    }
    req.app.locals.logger(
      `network event subscriptions ${req.method} ${req.route?.path}: ${describe_internal_error(error)}`
    )
    return res.status(500).send({ error: 'internal error' })
  }
}

const request_visitor_hash = (req) => hash_visitor_address(visitor_address(req))

const hours_from = (now, hours) => new Date(now.getTime() + hours * HOUR_MS)

// Parsing

const parse_email_address = (value, field = 'contact_email_address') => {
  if (
    typeof value !== 'string' ||
    value.length > MAX_EMAIL_LENGTH ||
    !EMAIL_RE.test(value.trim())
  ) {
    refuse(400, `invalid ${field}`)
  }
  return normalize_email_address(value)
}

// Filters from a create or a patch. partial leaves absent fields out.
const parse_filters = (input, { partial = false } = {}) => {
  const filters = {}
  if (!partial || input.representative_accounts !== undefined) {
    const accounts = input.representative_accounts ?? null
    if (accounts !== null) {
      if (
        !Array.isArray(accounts) ||
        !accounts.length ||
        accounts.some(
          (account) =>
            typeof account !== 'string' ||
            !REPRESENTATIVE_ACCOUNT_RE.test(account)
        )
      ) {
        refuse(400, 'invalid representative_accounts')
      }
      const unique = [...new Set(accounts)]
      if (unique.length > MAX_REPRESENTATIVE_ACCOUNTS_PER_SUBSCRIPTION) {
        refuse(
          400,
          `at most ${MAX_REPRESENTATIVE_ACCOUNTS_PER_SUBSCRIPTION} representatives`
        )
      }
      filters.representative_accounts = unique
    } else {
      filters.representative_accounts = null
    }
  }
  if (!partial || input.network_event_types !== undefined) {
    const types = input.network_event_types
    if (
      !Array.isArray(types) ||
      !types.length ||
      types.some((type) => !is_public_network_event_type(type))
    ) {
      refuse(400, 'invalid network_event_types')
    }
    filters.network_event_types = [...new Set(types)]
  }
  if (!partial || input.include_condition_ended_events !== undefined) {
    const include = input.include_condition_ended_events ?? true
    if (typeof include !== 'boolean') {
      refuse(400, 'invalid include_condition_ended_events')
    }
    filters.include_condition_ended_events = include
  }
  return filters
}

const parse_webhook_destination_url = (value) => {
  if (typeof value !== 'string' || value.length > MAX_WEBHOOK_URL_LENGTH) {
    refuse(400, 'invalid webhook_url')
  }
  try {
    parse_webhook_url(value)
  } catch (error) {
    if (error instanceof WebhookAddressRefused) refuse(400, error.message)
    throw error
  }
  return value
}

const parse_email_cadence = (value) => {
  if (!Object.values(EMAIL_CADENCES).includes(value)) {
    refuse(400, 'invalid email_cadence')
  }
  return value
}

const parse_destination = (input) => {
  if (!input || typeof input !== 'object') refuse(400, 'invalid destination')
  if (input.delivery_channel === DELIVERY_CHANNELS.email) {
    return {
      delivery_channel: DELIVERY_CHANNELS.email,
      email_cadence: parse_email_cadence(input.email_cadence)
    }
  }
  if (input.delivery_channel === DELIVERY_CHANNELS.webhook) {
    return {
      delivery_channel: DELIVERY_CHANNELS.webhook,
      webhook_url: parse_webhook_destination_url(input.webhook_url)
    }
  }
  return refuse(400, 'invalid delivery_channel')
}

const parse_destinations = (input) => {
  if (!Array.isArray(input) || !input.length) {
    refuse(400, 'at least one destination is required')
  }
  const destinations = input.map(parse_destination)
  const count = (channel) =>
    destinations.filter(
      (destination) => destination.delivery_channel === channel
    ).length
  if (count(DELIVERY_CHANNELS.email) > 1)
    refuse(400, 'at most one email destination')
  if (
    count(DELIVERY_CHANNELS.webhook) > MAX_WEBHOOK_DESTINATIONS_PER_SUBSCRIPTION
  ) {
    refuse(
      400,
      `at most ${MAX_WEBHOOK_DESTINATIONS_PER_SUBSCRIPTION} webhook destinations`
    )
  }
  return destinations
}

// Tokens

const seal_token = () => {
  const token = generate_subscription_token()
  return {
    token,
    hash: hash_subscription_token(token),
    encrypted: encrypt_with_keyring(token)
  }
}

const new_subscription_tokens = () => {
  const management = seal_token()
  const unsubscribe = seal_token()
  return {
    management_token: management.token,
    columns: {
      management_token_hash: management.hash,
      management_token_encrypted: management.encrypted,
      unsubscribe_token_hash: unsubscribe.hash,
      unsubscribe_token_encrypted: unsubscribe.encrypted
    }
  }
}

const new_confirmation_columns = (now) => {
  const confirmation = seal_token()
  return {
    confirmation_token_hash: confirmation.hash,
    confirmation_token_encrypted: confirmation.encrypted,
    confirmation_expires_at: hours_from(now, CONFIRMATION_EXPIRY_HOURS)
  }
}

// Rate records and account emails

// Every cap counts rows and then inserts, so each check first takes a
// transaction advisory lock on its key: concurrent requests for one key queue
// instead of all seeing a count under the cap. Callers run inside a
// transaction and take the locks in one order (visitor, owner, contact
// address, email allowance), so they never deadlock.
const lock_cap_key = (trx, scope, key) =>
  trx.raw('SELECT pg_advisory_xact_lock(hashtext(?))', [`${scope}:${key}`])

// Refuses when the address already had its account emails for the day, or
// the requesting visitor already asked for its share. The rows outlive their
// subscription, so deleting one never hands the allowance back.
const ensure_account_email_allowance = async ({
  db,
  email_address_hash,
  requested_by_visitor_hash,
  now
}) => {
  const day_ago = new Date(now.getTime() - DAY_MS)
  await lock_cap_key(db, 'account_email', email_address_hash)
  const { sent_count } = await db('network_event_account_emails')
    .where({ email_address_hash })
    .where('created_at', '>', day_ago)
    .count('* as sent_count')
    .first()
  if (Number(sent_count) >= MAX_ACCOUNT_EMAILS_PER_ADDRESS_PER_DAY) {
    refuse(429, 'too many emails to this address today; try again tomorrow')
  }
  await lock_cap_key(db, 'account_email_visitor', requested_by_visitor_hash)
  const { requested_count } = await db('network_event_account_emails')
    .where({ requested_by_visitor_hash })
    .where('created_at', '>', day_ago)
    .count('* as requested_count')
    .first()
  if (Number(requested_count) >= MAX_ACCOUNT_EMAILS_PER_VISITOR_PER_DAY) {
    refuse(429, 'too many emails requested today; try again tomorrow')
  }
}

const queue_account_email = ({
  db,
  account_email_kind,
  email_address,
  requested_by_visitor_hash,
  network_event_subscription_id = null,
  recovery_email_address_encrypted = null,
  now
}) =>
  db('network_event_account_emails').insert({
    account_email_kind,
    email_address_hash: hash_email_address(email_address),
    requested_by_visitor_hash,
    network_event_subscription_id,
    recovery_email_address_encrypted,
    next_attempt_at: now,
    created_at: now
  })

// Destinations

const build_destination_row = ({
  network_event_subscription_id,
  destination,
  now
}) => {
  if (destination.delivery_channel === DELIVERY_CHANNELS.email) {
    return {
      row: {
        network_event_subscription_id,
        delivery_channel: DELIVERY_CHANNELS.email,
        email_cadence: destination.email_cadence,
        created_at: now
      },
      webhook_signing_secret: null
    }
  }
  const webhook_signing_secret = generate_webhook_signing_secret()
  return {
    row: {
      network_event_subscription_id,
      delivery_channel: DELIVERY_CHANNELS.webhook,
      webhook_url: destination.webhook_url,
      webhook_signing_secret_encrypted: encrypt_with_keyring(
        webhook_signing_secret
      ),
      created_at: now
    },
    webhook_signing_secret
  }
}

// Marks pending deliveries of the given destinations cancelled and abandons
// their pending batches, so a pause takes effect at once. The worker's
// housekeeping does the same each cycle.
const cancel_pending_work = async ({ db, destination_ids, now }) => {
  if (!destination_ids.length) return
  await db('network_event_deliveries')
    .whereIn('network_event_subscription_destination_id', destination_ids)
    .where({ delivery_status: DELIVERY_STATUSES.pending })
    .update({
      delivery_status: DELIVERY_STATUSES.cancelled_by_pause,
      settled_at: now
    })
  await db('network_event_email_batches')
    .whereIn('network_event_subscription_destination_id', destination_ids)
    .where({ batch_status: 'pending' })
    .update({
      batch_status: 'abandoned',
      last_attempt_error: 'destination paused or disabled'
    })
}

// Serialization: never a token, secret or ciphertext.

const serialize_destination = (destination) => ({
  network_event_subscription_destination_id:
    destination.network_event_subscription_destination_id,
  delivery_channel: destination.delivery_channel,
  email_cadence: destination.email_cadence,
  webhook_url: destination.webhook_url,
  destination_status: destination.destination_status,
  consecutive_failure_began_at: destination.consecutive_failure_began_at,
  last_delivered_at: destination.last_delivered_at,
  last_response_status_code: destination.last_response_status_code,
  previous_webhook_signing_secret_expires_at:
    destination.previous_webhook_signing_secret_expires_at,
  created_at: destination.created_at
})

const serialize_subscription = ({ subscription, destinations }) => ({
  network_event_subscription_id: subscription.network_event_subscription_id,
  representative_accounts: subscription.representative_accounts,
  network_event_types: subscription.network_event_types,
  include_condition_ended_events: subscription.include_condition_ended_events,
  contact_email_address: subscription.contact_email_address,
  pending_contact_email_address: subscription.pending_contact_email_address,
  owner_account: subscription.owner_account ? subscription.owner_account : null,
  subscription_status: subscription.subscription_status,
  pause_ends_at: subscription.pause_ends_at,
  confirmation_expires_at: subscription.confirmation_expires_at,
  created_at: subscription.created_at,
  confirmed_at: subscription.confirmed_at,
  destinations: destinations.map(serialize_destination)
})

const load_destinations = (db, network_event_subscription_id) =>
  db('network_event_subscription_destinations')
    .where({ network_event_subscription_id })
    .orderBy('created_at')

// Creation, shared by the unsigned and signed routes. Runs inside trx.
const create_subscription = async ({
  trx,
  filters,
  destinations,
  contact_email_address,
  owner_account = null,
  created_by_visitor_hash = null,
  requested_by_visitor_hash,
  now
}) => {
  const tokens = new_subscription_tokens()
  const is_pending = Boolean(contact_email_address)
  const [subscription] = await trx('network_event_subscriptions')
    .insert({
      ...filters,
      contact_email_address,
      owner_account,
      ...tokens.columns,
      ...(is_pending ? new_confirmation_columns(now) : {}),
      created_by_visitor_hash,
      subscription_status: is_pending
        ? SUBSCRIPTION_STATUSES.pending_confirmation
        : SUBSCRIPTION_STATUSES.active,
      confirmed_at: is_pending ? null : now,
      created_at: now
    })
    .returning('*')

  const webhook_signing_secrets = []
  const destination_rows = []
  for (const destination of destinations) {
    const built = build_destination_row({
      network_event_subscription_id: subscription.network_event_subscription_id,
      destination,
      now
    })
    const [row] = await trx('network_event_subscription_destinations')
      .insert(built.row)
      .returning('*')
    destination_rows.push(row)
    if (built.webhook_signing_secret) {
      webhook_signing_secrets.push({
        network_event_subscription_destination_id:
          row.network_event_subscription_destination_id,
        webhook_signing_secret: built.webhook_signing_secret
      })
    }
  }

  if (is_pending) {
    await queue_account_email({
      db: trx,
      account_email_kind: ACCOUNT_EMAIL_KINDS.subscription_confirmation,
      email_address: contact_email_address,
      requested_by_visitor_hash,
      network_event_subscription_id: subscription.network_event_subscription_id,
      now
    })
  }

  return {
    network_event_subscription: serialize_subscription({
      subscription,
      destinations: destination_rows
    }),
    management_token: tokens.management_token,
    webhook_signing_secrets
  }
}

const ensure_visitor_capacity = async ({
  trx,
  created_by_visitor_hash,
  now
}) => {
  await lock_cap_key(trx, 'visitor', created_by_visitor_hash)
  const { visitor_count } = await trx('network_event_subscriptions')
    .where({ created_by_visitor_hash })
    .where('created_at', '>', new Date(now.getTime() - DAY_MS))
    .count('* as visitor_count')
    .first()
  if (Number(visitor_count) >= MAX_SUBSCRIPTIONS_PER_VISITOR_PER_DAY) {
    refuse(429, 'too many subscriptions created today; try again tomorrow')
  }
}

const ensure_contact_email_capacity = async ({
  db,
  contact_email_address,
  requested_by_visitor_hash,
  now
}) => {
  await lock_cap_key(
    db,
    'contact_email',
    hash_email_address(contact_email_address)
  )
  // A change still waiting for its link counts too, so confirming several
  // at once cannot pass the cap.
  const { subscription_count } = await db('network_event_subscriptions')
    .where({ contact_email_address })
    .orWhere({ pending_contact_email_address: contact_email_address })
    .count('* as subscription_count')
    .first()
  if (
    Number(subscription_count) >= MAX_SUBSCRIPTIONS_PER_CONTACT_EMAIL_ADDRESS
  ) {
    refuse(
      409,
      `at most ${MAX_SUBSCRIPTIONS_PER_CONTACT_EMAIL_ADDRESS} subscriptions per email address`
    )
  }
  await ensure_account_email_allowance({
    db,
    email_address_hash: hash_email_address(contact_email_address),
    requested_by_visitor_hash,
    now
  })
}

const require_turnstile = async (req) => {
  const { turnstile_token } = req.body ?? {}
  if (typeof turnstile_token !== 'string' || !turnstile_token) {
    refuse(400, 'turnstile_token is required')
  }
  const result =
    await network_event_subscription_services.verify_turnstile_token({
      turnstile_token,
      remote_ip: visitor_address(req)
    })
  if (!result.success) refuse(403, 'the human check failed; try again')
}

// Token authentication: the subscription whose id and management token hash
// both match, else 404 for a wrong token and an unknown id alike.
const load_authorized_subscription = async (req) => {
  const { network_event_subscription_id } = req.params
  const token = req.get(MANAGEMENT_TOKEN_HEADER)
  if (!UUID_RE.test(network_event_subscription_id) || !token) {
    refuse(404, 'subscription not found')
  }
  const subscription = await req.app.locals
    .db('network_event_subscriptions')
    .where({
      network_event_subscription_id,
      management_token_hash: hash_subscription_token(token)
    })
    .first()
  if (!subscription) refuse(404, 'subscription not found')
  return subscription
}

const load_authorized_destination = async (req, subscription) => {
  const { network_event_subscription_destination_id } = req.params
  if (!UUID_RE.test(network_event_subscription_destination_id)) {
    refuse(404, 'destination not found')
  }
  const destination = await req.app.locals
    .db('network_event_subscription_destinations')
    .where({
      network_event_subscription_id: subscription.network_event_subscription_id,
      network_event_subscription_destination_id
    })
    .first()
  if (!destination) refuse(404, 'destination not found')
  return destination
}

// The last deliveries of each destination, newest first.
const load_recent_deliveries = async (db, destination_ids) => {
  if (!destination_ids.length) return []
  const result = await db.raw(
    `SELECT * FROM (
       SELECT delivery.network_event_subscription_destination_id,
         delivery.network_event_id, event.network_event_type,
         event.network_event_phase, extract(epoch from event.observed_at)::bigint AS observed_at,
         delivery.delivery_status, delivery.attempt_count,
         delivery.last_response_status_code, delivery.delivered_at,
         delivery.settled_at, delivery.created_at,
         row_number() OVER (
           PARTITION BY delivery.network_event_subscription_destination_id
           ORDER BY delivery.created_at DESC, event.network_event_sequence DESC
         ) AS recent_rank
       FROM network_event_deliveries AS delivery
       JOIN network_events AS event ON event.network_event_id = delivery.network_event_id
       WHERE delivery.network_event_subscription_destination_id = ANY(?::uuid[])
     ) ranked
     WHERE recent_rank <= ?
     ORDER BY network_event_subscription_destination_id, recent_rank`,
    [destination_ids, RECENT_DELIVERY_LIMIT]
  )
  return result.rows.map(({ recent_rank, ...row }) => row)
}

// Resend's signed delivery events (Svix headers, the Standard Webhooks
// scheme), verified over the raw body, so server.mjs mounts this ahead of the
// JSON parser. A permanent bounce, a complaint or a suppression disables the
// email destination the message went to; a temporary bounce changes nothing.
// An email is found by its Resend email id, else by the row id tag the
// sender attached (a 409-acknowledged send stored no email id). An unknown
// email is a no-op 200.
const REJECTION_EVENT_TYPES = [
  'email.bounced',
  'email.complained',
  'email.suppressed'
]

export const receive_email_events = handle(async (req, res) => {
  const { db } = req.app.locals
  const secret = config.network_event_delivery?.resend_webhook_signing_secret
  if (!secret) refuse(503, 'email events are not configured')
  const payload = Buffer.isBuffer(req.body) ? req.body.toString('utf8') : ''
  if (
    !verify_standard_webhook({
      secret,
      headers: req.headers,
      payload,
      header_prefix: 'svix'
    })
  ) {
    refuse(401, 'invalid signature')
  }
  let event
  try {
    event = JSON.parse(payload)
  } catch {
    return refuse(400, 'invalid JSON')
  }
  const resend_email_id = event?.data?.email_id
  const tag_id = (name) => {
    const value = event?.data?.tags?.[name]
    return typeof value === 'string' && UUID_RE.test(value) ? value : null
  }
  const tagged_batch_id = tag_id(NETWORK_EVENT_EMAIL_TAGS.email_batch_id)
  const tagged_account_email_id = tag_id(
    NETWORK_EVENT_EMAIL_TAGS.account_email_id
  )
  const is_rejection =
    REJECTION_EVENT_TYPES.includes(event?.type) &&
    !(
      event.type === 'email.bounced' && event.data?.bounce?.type !== 'Permanent'
    )
  const has_email_reference =
    typeof resend_email_id === 'string' ||
    tagged_batch_id ||
    tagged_account_email_id
  if (!is_rejection || !has_email_reference) {
    return res.status(200).send({ is_applied: false })
  }
  // Matches a batch or account email row (aliased `alias`) by email id or tag.
  const find_email = (query, alias, id_column, tagged_id) =>
    query.where((builder) => {
      if (typeof resend_email_id === 'string') {
        builder.orWhere(`${alias}.resend_email_id`, resend_email_id)
      }
      if (tagged_id) builder.orWhere(`${alias}.${id_column}`, tagged_id)
    })

  const now = new Date()
  const is_applied = await db.transaction(async (trx) => {
    // The rejected address: the batch or account email row holds the hash
    // of the address it went to, which a contact change since does not move.
    let subscription = null
    const batch = await find_email(
      trx('network_event_email_batches as batch').join(
        'network_event_subscription_destinations as destination',
        'destination.network_event_subscription_destination_id',
        'batch.network_event_subscription_destination_id'
      ),
      'batch',
      'network_event_email_batch_id',
      tagged_batch_id
    ).first(
      'destination.network_event_subscription_id',
      'batch.email_address_hash'
    )
    const account_email = batch
      ? null
      : await find_email(
          trx('network_event_account_emails as account_email'),
          'account_email',
          'network_event_account_email_id',
          tagged_account_email_id
        ).first('email_address_hash', 'network_event_subscription_id')
    const network_event_subscription_id =
      batch?.network_event_subscription_id ??
      account_email?.network_event_subscription_id
    if (network_event_subscription_id) {
      subscription = await trx('network_event_subscriptions')
        .where({ network_event_subscription_id })
        .forUpdate()
        .first()
    }
    const email_address_hash = (batch ?? account_email)?.email_address_hash
    if (!email_address_hash) return false

    await trx('network_event_rejected_email_addresses')
      .insert({
        email_address_hash,
        rejection_event_type: event.type,
        rejected_at: now
      })
      .onConflict('email_address_hash')
      .merge()

    // A requested new address that bounced drops the change; the current
    // address keeps working.
    if (
      subscription?.pending_contact_email_address &&
      hash_email_address(subscription.pending_contact_email_address) ===
        email_address_hash
    ) {
      await trx('network_event_subscriptions')
        .where({ network_event_subscription_id })
        .update({
          pending_contact_email_address: null,
          confirmation_token_hash: null,
          confirmation_token_encrypted: null,
          confirmation_expires_at: null
        })
      return true
    }

    // Every email destination sending to the rejected address stops.
    if (
      subscription?.contact_email_address &&
      hash_email_address(subscription.contact_email_address) ===
        email_address_hash
    ) {
      const rows = await trx(
        'network_event_subscription_destinations as destination'
      )
        .join(
          'network_event_subscriptions as subscription',
          'subscription.network_event_subscription_id',
          'destination.network_event_subscription_id'
        )
        .where({
          'subscription.contact_email_address':
            subscription.contact_email_address,
          'destination.delivery_channel': DELIVERY_CHANNELS.email
        })
        .select('destination.network_event_subscription_destination_id')
      const destination_ids = rows.map(
        (row) => row.network_event_subscription_destination_id
      )
      if (destination_ids.length) {
        await trx('network_event_subscription_destinations')
          .whereIn('network_event_subscription_destination_id', destination_ids)
          .update({
            destination_status:
              DESTINATION_STATUSES.disabled_after_email_rejection
          })
        await cancel_pending_work({ db: trx, destination_ids, now })
      }
    }
    return true
  })
  req.app.locals.logger(
    `email event ${event.type} ${is_applied ? 'recorded a rejected address' : 'matched no sent email'}`
  )
  res.status(200).send({ is_applied })
})

// Read-only

router.get(
  '/estimate',
  handle(async (req, res) => {
    const { db, cache } = req.app.locals
    // Each filter is one comma-separated value; a repeated parameter would
    // arrive as an array and silently widen the filter, so it is refused.
    for (const key of [
      'representative_accounts',
      'network_event_types',
      'include_condition_ended_events'
    ]) {
      if (req.query[key] !== undefined && typeof req.query[key] !== 'string') {
        refuse(400, `${key} must be given once, comma-separated`)
      }
    }
    const split = (value) => (value ? value.split(',') : undefined)
    const filters = parse_filters({
      representative_accounts: split(req.query.representative_accounts) ?? null,
      network_event_types: split(req.query.network_event_types),
      include_condition_ended_events:
        req.query.include_condition_ended_events === undefined
          ? undefined
          : req.query.include_condition_ended_events === 'true'
    })
    // Keyed on the sorted filter, so reorderings share one entry.
    const cache_key = `/api/network/subscriptions/estimate:${JSON.stringify({
      ...filters,
      representative_accounts: filters.representative_accounts
        ? [...filters.representative_accounts].sort()
        : null,
      network_event_types: [...filters.network_event_types].sort()
    })}`
    const cached = cache.get(cache_key)
    if (cached) return res.status(200).send(cached)

    const events_cache_key = '/api/network/subscriptions/estimate:events'
    let network_events = cache.get(events_cache_key)
    if (!network_events) {
      network_events = await load_estimate_network_events({ db })
      cache.set(events_cache_key, network_events, ESTIMATE_CACHE_SECONDS)
    }
    const estimate = estimate_network_event_subscription({
      filters,
      network_events
    })
    cache.set(cache_key, estimate, ESTIMATE_CACHE_SECONDS)
    res.status(200).send(estimate)
  })
)

// Token-in-body

router.post(
  '/email-confirmation',
  handle(async (req, res) => {
    const { db } = req.app.locals
    const { confirmation_token } = req.body ?? {}
    if (typeof confirmation_token !== 'string' || !confirmation_token) {
      refuse(404, 'confirmation not found')
    }
    const now = new Date()
    const confirmed = await db.transaction(async (trx) => {
      const subscription = await trx('network_event_subscriptions')
        .where({
          confirmation_token_hash: hash_subscription_token(confirmation_token)
        })
        .where('confirmation_expires_at', '>', now)
        .forUpdate()
        .first()
      if (!subscription) refuse(404, 'confirmation not found or expired')
      // A click from the address proves it receives mail again.
      await trx('network_event_rejected_email_addresses')
        .where({
          email_address_hash: hash_email_address(
            subscription.pending_contact_email_address ??
              subscription.contact_email_address
          )
        })
        .del()

      const cleared = {
        confirmation_token_hash: null,
        confirmation_token_encrypted: null,
        confirmation_expires_at: null
      }
      const where = {
        network_event_subscription_id:
          subscription.network_event_subscription_id
      }
      if (
        subscription.subscription_status ===
        SUBSCRIPTION_STATUSES.pending_confirmation
      ) {
        await trx('network_event_subscriptions')
          .where(where)
          .update({
            ...cleared,
            subscription_status: SUBSCRIPTION_STATUSES.active,
            confirmed_at: now
          })
      } else {
        // A confirmed contact change: the new address replaces the old, and
        // an email destination disabled by the old address's rejection
        // resumes.
        await trx('network_event_subscriptions')
          .where(where)
          .update({
            ...cleared,
            contact_email_address: subscription.pending_contact_email_address,
            pending_contact_email_address: null
          })
        await trx('network_event_subscription_destinations')
          .where(where)
          .where({
            destination_status:
              DESTINATION_STATUSES.disabled_after_email_rejection
          })
          .update({ destination_status: DESTINATION_STATUSES.active })
      }
      return subscription
    })
    res.status(200).send({
      network_event_subscription_id: confirmed.network_event_subscription_id,
      is_confirmed: true
    })
  })
)

// RFC 8058 one-click unsubscribe: the mailbox provider POSTs
// List-Unsubscribe=One-Click as a form body to the List-Unsubscribe URL. The
// token can only remove the email destination. Unknown tokens answer the same,
// so the route reveals nothing.
router.post(
  '/email-unsubscribe',
  express.urlencoded({ extended: false, limit: '1kb' }),
  handle(async (req, res) => {
    const { db } = req.app.locals
    const token = req.query.token ?? req.body?.unsubscribe_token
    if (typeof token === 'string' && token) {
      await db.transaction(async (trx) => {
        const subscription = await trx('network_event_subscriptions')
          .where({ unsubscribe_token_hash: hash_subscription_token(token) })
          .forUpdate()
          .first()
        if (!subscription) return
        await remove_destination({
          trx,
          subscription,
          where: { delivery_channel: DELIVERY_CHANNELS.email }
        })
      })
    }
    res.status(200).send({ is_unsubscribed: true })
  })
)

// Removes destinations and deletes the subscription when none remain.
const remove_destination = async ({ trx, subscription, where }) => {
  const subscription_where = {
    network_event_subscription_id: subscription.network_event_subscription_id
  }
  // Serializes concurrent removals, so the last one always sees no
  // destinations left and deletes the subscription.
  await trx('network_event_subscriptions')
    .where(subscription_where)
    .forUpdate()
    .first()
  await trx('network_event_subscription_destinations')
    .where(subscription_where)
    .where(where)
    .del()
  const { remaining } = await trx('network_event_subscription_destinations')
    .where(subscription_where)
    .count('* as remaining')
    .first()
  if (!Number(remaining)) {
    await trx('network_event_subscriptions').where(subscription_where).del()
    return { is_subscription_deleted: true }
  }
  return { is_subscription_deleted: false }
}

// Unsigned, Turnstile-gated

router.post(
  '/',
  handle(async (req, res) => {
    const { db } = req.app.locals
    const body = req.body ?? {}
    await require_turnstile(req)
    const contact_email_address = parse_email_address(
      body.contact_email_address
    )
    const filters = parse_filters(body)
    const destinations = parse_destinations(body.destinations)
    const now = new Date()
    const created_by_visitor_hash = request_visitor_hash(req)

    const created = await db.transaction(async (trx) => {
      await ensure_visitor_capacity({ trx, created_by_visitor_hash, now })
      await ensure_contact_email_capacity({
        db: trx,
        contact_email_address,
        requested_by_visitor_hash: created_by_visitor_hash,
        now
      })
      return create_subscription({
        trx,
        filters,
        destinations,
        contact_email_address,
        created_by_visitor_hash,
        requested_by_visitor_hash: created_by_visitor_hash,
        now
      })
    })
    res.status(201).send(created)
  })
)

// Re-sends the pending confirmation, of a new subscription or of a contact
// change, at most once a minute.
router.post(
  '/:network_event_subscription_id/confirmation-resend',
  handle(async (req, res) => {
    const { db } = req.app.locals
    const subscription = await load_authorized_subscription(req)
    await require_turnstile(req)
    const now = new Date()
    const is_new =
      subscription.subscription_status ===
      SUBSCRIPTION_STATUSES.pending_confirmation
    if (!is_new && !subscription.pending_contact_email_address) {
      refuse(409, 'nothing is waiting for confirmation')
    }
    const account_email_kind = is_new
      ? ACCOUNT_EMAIL_KINDS.subscription_confirmation
      : ACCOUNT_EMAIL_KINDS.contact_email_change_confirmation
    const email_address = is_new
      ? subscription.contact_email_address
      : subscription.pending_contact_email_address
    const requested_by_visitor_hash = request_visitor_hash(req)

    await db.transaction(async (trx) => {
      // The allowance check takes the address lock first, so two re-sends at
      // once cannot both pass the once-a-minute check.
      await ensure_account_email_allowance({
        db: trx,
        email_address_hash: hash_email_address(email_address),
        requested_by_visitor_hash,
        now
      })
      const recent = await trx('network_event_account_emails')
        .where({
          network_event_subscription_id:
            subscription.network_event_subscription_id,
          account_email_kind
        })
        .where(
          'created_at',
          '>',
          new Date(now.getTime() - CONFIRMATION_RESEND_INTERVAL_MS)
        )
        .first()
      if (recent) refuse(429, 'wait a minute before sending it again')
      await queue_account_email({
        db: trx,
        account_email_kind,
        email_address,
        requested_by_visitor_hash,
        network_event_subscription_id:
          subscription.network_event_subscription_id,
        now
      })
    })
    res.status(202).send({ is_queued: true })
  })
)

// Mints new management tokens for every subscription on the address and
// mails the links. The answer is the same whether or not any exist, and
// whether or not the address is over its daily emails.
router.post(
  '/manage-link-recovery',
  handle(async (req, res) => {
    const { db } = req.app.locals
    await require_turnstile(req)
    const email_address = parse_email_address(
      req.body?.email_address,
      'email_address'
    )
    const now = new Date()
    const requested_by_visitor_hash = request_visitor_hash(req)
    await db.transaction(async (trx) => {
      const subscriptions = await trx('network_event_subscriptions')
        .where({ contact_email_address: email_address })
        .forUpdate()
        .select('network_event_subscription_id')
      if (!subscriptions.length) return
      try {
        await ensure_account_email_allowance({
          db: trx,
          email_address_hash: hash_email_address(email_address),
          requested_by_visitor_hash,
          now
        })
      } catch (error) {
        if (error instanceof CommunityRequestError) return
        throw error
      }
      for (const { network_event_subscription_id } of subscriptions) {
        const management = seal_token()
        await trx('network_event_subscriptions')
          .where({ network_event_subscription_id })
          .update({
            management_token_hash: management.hash,
            management_token_encrypted: management.encrypted
          })
      }
      await queue_account_email({
        db: trx,
        account_email_kind: ACCOUNT_EMAIL_KINDS.manage_link_recovery,
        email_address,
        requested_by_visitor_hash,
        recovery_email_address_encrypted: encrypt_with_keyring(email_address),
        now
      })
    })
    res.status(202).send({
      message:
        'If that address has subscriptions, an email with their manage links is on its way.'
    })
  })
)

// Token-authenticated

router.get(
  '/:network_event_subscription_id',
  handle(async (req, res) => {
    const { db } = req.app.locals
    const subscription = await load_authorized_subscription(req)
    const destinations = await load_destinations(
      db,
      subscription.network_event_subscription_id
    )
    const recent_deliveries = await load_recent_deliveries(
      db,
      destinations.map(
        (destination) => destination.network_event_subscription_destination_id
      )
    )
    res.status(200).send({
      ...serialize_subscription({ subscription, destinations }),
      recent_deliveries
    })
  })
)

// Applies a patch of filters, contact email and pause state. Shared by the
// token and signed routes. Runs inside trx.
const update_subscription = async ({
  trx,
  subscription,
  body,
  requested_by_visitor_hash,
  now
}) => {
  const changes = parse_filters(body, { partial: true })
  const where = {
    network_event_subscription_id: subscription.network_event_subscription_id
  }
  const is_pending =
    subscription.subscription_status ===
    SUBSCRIPTION_STATUSES.pending_confirmation

  // A pending subscription's address is replaced and confirmed afresh. Any
  // other change waits in pending_contact_email_address until its link is
  // clicked, so the current address, or a signed subscription's webhooks,
  // keep working meanwhile.
  if (body.contact_email_address !== undefined) {
    const contact_email_address = parse_email_address(
      body.contact_email_address
    )
    if (contact_email_address !== subscription.contact_email_address) {
      await ensure_contact_email_capacity({
        db: trx,
        contact_email_address,
        requested_by_visitor_hash,
        now
      })
      Object.assign(changes, new_confirmation_columns(now))
      if (is_pending) {
        changes.contact_email_address = contact_email_address
      } else {
        changes.pending_contact_email_address = contact_email_address
      }
      await queue_account_email({
        db: trx,
        account_email_kind: is_pending
          ? ACCOUNT_EMAIL_KINDS.subscription_confirmation
          : ACCOUNT_EMAIL_KINDS.contact_email_change_confirmation,
        email_address: contact_email_address,
        requested_by_visitor_hash,
        network_event_subscription_id:
          subscription.network_event_subscription_id,
        now
      })
    }
  }

  // A page loaded before pause_hours replaced it still sends pause_ends_at:
  // null for a plain pause, which is harmless, and a time for a timed pause,
  // which ignored would pause indefinitely, so that is refused.
  if (body.pause_ends_at != null) {
    refuse(400, 'send pause_hours; the server sets pause_ends_at')
  }
  if (body.pause_hours != null && body.subscription_status !== 'paused') {
    refuse(400, 'pause_hours needs subscription_status paused')
  }

  if (body.subscription_status !== undefined) {
    if (is_pending) refuse(409, 'confirm the subscription first')
    if (body.subscription_status === SUBSCRIPTION_STATUSES.paused) {
      // The server's clock sets the end of a timed pause, so a client with
      // a skewed clock still gets the pause it asked for.
      let pause_ends_at = null
      if (body.pause_hours !== undefined && body.pause_hours !== null) {
        if (
          !Number.isInteger(body.pause_hours) ||
          body.pause_hours < 1 ||
          body.pause_hours > TIMED_PAUSE_HOURS
        ) {
          refuse(
            400,
            `pause_hours must be a whole number from 1 to ${TIMED_PAUSE_HOURS}`
          )
        }
        pause_ends_at = hours_from(now, body.pause_hours)
      }
      changes.subscription_status = SUBSCRIPTION_STATUSES.paused
      changes.pause_ends_at = pause_ends_at
      const destinations = await load_destinations(
        trx,
        subscription.network_event_subscription_id
      )
      await cancel_pending_work({
        db: trx,
        destination_ids: destinations.map(
          (destination) => destination.network_event_subscription_destination_id
        ),
        now
      })
    } else if (body.subscription_status === SUBSCRIPTION_STATUSES.active) {
      changes.subscription_status = SUBSCRIPTION_STATUSES.active
      changes.pause_ends_at = null
      // The pause ended any failure streak. The housekeeping pass clears it
      // for a pause it sees, but a pause and resume between two passes would
      // otherwise keep the clock running. A disabled webhook keeps its clock.
      if (subscription.subscription_status === SUBSCRIPTION_STATUSES.paused) {
        await trx('network_event_subscription_destinations')
          .where(where)
          .whereNot({
            destination_status: DESTINATION_STATUSES.disabled_after_failures
          })
          .update({ consecutive_failure_began_at: null })
      }
    } else {
      refuse(400, 'invalid subscription_status')
    }
  }

  if (Object.keys(changes).length) {
    await trx('network_event_subscriptions').where(where).update(changes)
  }
  return trx('network_event_subscriptions').where(where).first()
}

router.patch(
  '/:network_event_subscription_id',
  handle(async (req, res) => {
    const { db } = req.app.locals
    const subscription = await load_authorized_subscription(req)
    // A contact change sends an email to the new address, so the unsigned
    // route gates it like every other email-sending request.
    if (req.body?.contact_email_address !== undefined) {
      await require_turnstile(req)
    }
    const now = new Date()
    const updated = await db.transaction(async (trx) => {
      // Re-read under lock, so a confirmation landing meanwhile is seen.
      const locked = await trx('network_event_subscriptions')
        .where({
          network_event_subscription_id:
            subscription.network_event_subscription_id
        })
        .forUpdate()
        .first()
      if (!locked) refuse(404, 'subscription not found')
      return update_subscription({
        trx,
        subscription: locked,
        body: req.body ?? {},
        requested_by_visitor_hash: request_visitor_hash(req),
        now
      })
    })
    const destinations = await load_destinations(
      db,
      subscription.network_event_subscription_id
    )
    res
      .status(200)
      .send(serialize_subscription({ subscription: updated, destinations }))
  })
)

router.delete(
  '/:network_event_subscription_id',
  handle(async (req, res) => {
    const { db } = req.app.locals
    const subscription = await load_authorized_subscription(req)
    await db('network_event_subscriptions')
      .where({
        network_event_subscription_id:
          subscription.network_event_subscription_id
      })
      .del()
    res.status(204).send()
  })
)

router.post(
  '/:network_event_subscription_id/destinations',
  handle(async (req, res) => {
    const { db } = req.app.locals
    const subscription = await load_authorized_subscription(req)
    const destination = parse_destination(req.body)
    const now = new Date()

    const created = await db.transaction(async (trx) => {
      // The subscription row lock serialises concurrent adds, so the count
      // below holds.
      await trx('network_event_subscriptions')
        .where({
          network_event_subscription_id:
            subscription.network_event_subscription_id
        })
        .forUpdate()
        .first()
      const existing = await load_destinations(
        trx,
        subscription.network_event_subscription_id
      )
      const count = (channel) =>
        existing.filter((row) => row.delivery_channel === channel).length
      if (destination.delivery_channel === DELIVERY_CHANNELS.email) {
        if (count(DELIVERY_CHANNELS.email))
          refuse(409, 'an email destination exists')
        if (!subscription.contact_email_address) {
          refuse(409, 'add a contact email first')
        }
      } else if (
        count(DELIVERY_CHANNELS.webhook) >=
        MAX_WEBHOOK_DESTINATIONS_PER_SUBSCRIPTION
      ) {
        refuse(
          409,
          `at most ${MAX_WEBHOOK_DESTINATIONS_PER_SUBSCRIPTION} webhook destinations`
        )
      }
      const built = build_destination_row({
        network_event_subscription_id:
          subscription.network_event_subscription_id,
        destination,
        now
      })
      const [row] = await trx('network_event_subscription_destinations')
        .insert(built.row)
        .returning('*')

      // A copy of the manage link goes to a confirmed contact address. Over
      // the address's daily emails, the copy is skipped, not the webhook.
      if (
        built.webhook_signing_secret &&
        subscription.contact_email_address &&
        subscription.subscription_status !==
          SUBSCRIPTION_STATUSES.pending_confirmation
      ) {
        try {
          const requested_by_visitor_hash = request_visitor_hash(req)
          await ensure_account_email_allowance({
            db: trx,
            email_address_hash: hash_email_address(
              subscription.contact_email_address
            ),
            requested_by_visitor_hash,
            now
          })
          await queue_account_email({
            db: trx,
            account_email_kind: ACCOUNT_EMAIL_KINDS.webhook_created,
            email_address: subscription.contact_email_address,
            requested_by_visitor_hash,
            network_event_subscription_id:
              subscription.network_event_subscription_id,
            now
          })
        } catch (error) {
          if (!(error instanceof CommunityRequestError)) throw error
        }
      }
      return {
        network_event_subscription_destination: serialize_destination(row),
        webhook_signing_secret: built.webhook_signing_secret
      }
    })
    res.status(201).send(created)
  })
)

router.patch(
  '/:network_event_subscription_id/destinations/:network_event_subscription_destination_id',
  handle(async (req, res) => {
    const { db } = req.app.locals
    const subscription = await load_authorized_subscription(req)
    const destination = await load_authorized_destination(req, subscription)
    const body = req.body ?? {}
    const now = new Date()
    const changes = {}

    if (body.email_cadence !== undefined) {
      if (destination.delivery_channel !== DELIVERY_CHANNELS.email) {
        refuse(400, 'email_cadence applies to email destinations')
      }
      changes.email_cadence = parse_email_cadence(body.email_cadence)
    }
    if (body.webhook_url !== undefined) {
      if (destination.delivery_channel !== DELIVERY_CHANNELS.webhook) {
        refuse(400, 'webhook_url applies to webhook destinations')
      }
      changes.webhook_url = parse_webhook_destination_url(body.webhook_url)
    }
    let is_pausing = false
    if (body.destination_status !== undefined) {
      if (body.destination_status === DESTINATION_STATUSES.paused) {
        changes.destination_status = DESTINATION_STATUSES.paused
        is_pausing = true
      } else if (body.destination_status === DESTINATION_STATUSES.active) {
        // Resume or re-enable. A rejected email address stays disabled until
        // the contact email is changed and confirmed; checked under the row
        // lock below, so a bounce landing meanwhile is seen.
        changes.destination_status = DESTINATION_STATUSES.active
        changes.consecutive_failure_began_at = null
      } else {
        refuse(400, 'invalid destination_status')
      }
    }

    const where = {
      network_event_subscription_destination_id:
        destination.network_event_subscription_destination_id
    }
    const updated = await db.transaction(async (trx) => {
      const locked = await trx('network_event_subscription_destinations')
        .where(where)
        .forUpdate()
        .first()
      if (!locked) refuse(404, 'destination not found')
      if (
        changes.destination_status === DESTINATION_STATUSES.active &&
        locked.destination_status ===
          DESTINATION_STATUSES.disabled_after_email_rejection
      ) {
        refuse(409, 'change the contact email to re-enable email delivery')
      }
      if (Object.keys(changes).length) {
        await trx('network_event_subscription_destinations')
          .where(where)
          .update(changes)
      }
      if (is_pausing) {
        await cancel_pending_work({
          db: trx,
          destination_ids: [
            destination.network_event_subscription_destination_id
          ],
          now
        })
      }
      return trx('network_event_subscription_destinations').where(where).first()
    })
    res.status(200).send(serialize_destination(updated))
  })
)

router.delete(
  '/:network_event_subscription_id/destinations/:network_event_subscription_destination_id',
  handle(async (req, res) => {
    const { db } = req.app.locals
    const subscription = await load_authorized_subscription(req)
    const destination = await load_authorized_destination(req, subscription)
    const result = await db.transaction((trx) =>
      remove_destination({
        trx,
        subscription,
        where: {
          network_event_subscription_destination_id:
            destination.network_event_subscription_destination_id
        }
      })
    )
    res.status(200).send(result)
  })
)

// One test per destination per 10 seconds. In memory: one server process.
const last_test_at_by_destination = new Map()

router.post(
  '/:network_event_subscription_id/destinations/:network_event_subscription_destination_id/test',
  handle(async (req, res) => {
    const subscription = await load_authorized_subscription(req)
    const destination = await load_authorized_destination(req, subscription)
    if (destination.delivery_channel !== DELIVERY_CHANNELS.webhook) {
      refuse(400, 'only webhook destinations can be tested')
    }
    // An unconfirmed subscription sends nothing, a test included.
    if (
      subscription.subscription_status ===
      SUBSCRIPTION_STATUSES.pending_confirmation
    ) {
      refuse(409, 'confirm the subscription before sending a test')
    }
    const now_ms = Date.now()
    const destination_id = destination.network_event_subscription_destination_id
    const last_test_at = last_test_at_by_destination.get(destination_id)
    if (last_test_at && now_ms - last_test_at < SEND_TEST_INTERVAL_MS) {
      refuse(429, 'wait 10 seconds between tests')
    }
    last_test_at_by_destination.set(destination_id, now_ms)
    for (const [id, tested_at] of last_test_at_by_destination) {
      if (now_ms - tested_at > SEND_TEST_INTERVAL_MS) {
        last_test_at_by_destination.delete(id)
      }
    }
    const result =
      await network_event_subscription_services.send_network_event_webhook_test(
        {
          network_event_subscription_destination: destination,
          message_id: `test_${generate_subscription_token().slice(0, 16)}`
        }
      )
    res.status(200).send(result)
  })
)

router.post(
  '/:network_event_subscription_id/destinations/:network_event_subscription_destination_id/secret-rotation',
  handle(async (req, res) => {
    const { db } = req.app.locals
    const subscription = await load_authorized_subscription(req)
    const destination = await load_authorized_destination(req, subscription)
    if (destination.delivery_channel !== DELIVERY_CHANNELS.webhook) {
      refuse(400, 'only webhook destinations have a signing secret')
    }
    const now = new Date()
    const where = {
      network_event_subscription_destination_id:
        destination.network_event_subscription_destination_id
    }
    const webhook_signing_secret = generate_webhook_signing_secret()
    await db.transaction(async (trx) => {
      // Locked, so two rotations at once cannot both pass the check below
      // and leave one caller holding a secret that never signs.
      const locked = await trx('network_event_subscription_destinations')
        .where(where)
        .forUpdate()
        .first()
      if (!locked) refuse(404, 'destination not found')
      // A second rotation inside the overlap would drop the secret consumers
      // may still hold, so it waits until the previous one expires.
      if (
        locked.previous_webhook_signing_secret_expires_at &&
        new Date(locked.previous_webhook_signing_secret_expires_at) > now
      ) {
        refuse(
          409,
          'a rotation is already in progress; rotate again once the previous secret expires'
        )
      }
      // The current secret keeps signing beside the new one for the overlap.
      // It is re-sealed so the row never holds the same ciphertext twice.
      const current_secret = decrypt_with_keyring(
        locked.webhook_signing_secret_encrypted
      )
      await trx('network_event_subscription_destinations')
        .where(where)
        .update({
          webhook_signing_secret_encrypted: encrypt_with_keyring(
            webhook_signing_secret
          ),
          previous_webhook_signing_secret_encrypted:
            encrypt_with_keyring(current_secret),
          previous_webhook_signing_secret_expires_at: hours_from(
            now,
            WEBHOOK_SECRET_ROTATION_OVERLAP_HOURS
          )
        })
    })
    res.status(200).send({
      webhook_signing_secret,
      previous_webhook_signing_secret_expires_at: hours_from(
        now,
        WEBHOOK_SECRET_ROTATION_OVERLAP_HOURS
      )
    })
  })
)

// Signed-account mode. A signed request acts for the account resolve_signer_account
// gives: a linked key's account, else the account the message names. Its
// digest is recorded in the action's transaction, so a replay conflicts.

const SIGNED_SUBSCRIPTION_ACTIONS = [
  'create_network_event_subscription',
  'update_network_event_subscription',
  'delete_network_event_subscription',
  'list_network_event_subscriptions',
  'claim_network_event_subscription'
]

const SIGNED_PARAMETER_KEYS = {
  create_network_event_subscription: [
    'representative_accounts',
    'network_event_types',
    'include_condition_ended_events',
    'contact_email_address',
    'destinations'
  ],
  update_network_event_subscription: [
    'network_event_subscription_id',
    'representative_accounts',
    'network_event_types',
    'include_condition_ended_events',
    'contact_email_address',
    'subscription_status',
    'pause_hours'
  ],
  delete_network_event_subscription: ['network_event_subscription_id'],
  list_network_event_subscriptions: [],
  claim_network_event_subscription: ['network_event_subscription_id']
}

const check_signed_parameters = ({ action, parameters }) => {
  if (!is_plain_object(parameters)) refuse(400, 'parameters must be an object')
  const allowed = SIGNED_PARAMETER_KEYS[action]
  const unknown = Object.keys(parameters).filter(
    (key) => !allowed.includes(key)
  )
  if (unknown.length) refuse(400, `unknown parameters: ${unknown.join(', ')}`)
  if (
    allowed.includes('network_event_subscription_id') &&
    !UUID_RE.test(parameters.network_event_subscription_id ?? '')
  ) {
    refuse(400, 'invalid network_event_subscription_id')
  }
}

const ensure_owner_capacity = async ({ trx, owner_account }) => {
  await lock_cap_key(trx, 'owner', owner_account)
  const { owned_count } = await trx('network_event_subscriptions')
    .where({ owner_account })
    .count('* as owned_count')
    .first()
  if (Number(owned_count) >= MAX_SUBSCRIPTIONS_PER_OWNER_ACCOUNT) {
    refuse(
      409,
      `at most ${MAX_SUBSCRIPTIONS_PER_OWNER_ACCOUNT} subscriptions per account`
    )
  }
}

const load_owned_subscription = async ({
  trx,
  network_event_subscription_id,
  owner_account
}) => {
  const subscription = await trx('network_event_subscriptions')
    .where({ network_event_subscription_id, owner_account })
    .forUpdate()
    .first()
  if (!subscription) refuse(404, 'subscription not found')
  return subscription
}

const run_signed_action = async ({
  trx,
  req,
  action,
  parameters,
  account,
  now
}) => {
  switch (action) {
    case 'create_network_event_subscription': {
      const contact_email_address =
        parameters.contact_email_address === undefined ||
        parameters.contact_email_address === null
          ? null
          : parse_email_address(parameters.contact_email_address)
      const filters = parse_filters(parameters)
      const destinations = parse_destinations(parameters.destinations)
      if (
        !contact_email_address &&
        destinations.some(
          (destination) =>
            destination.delivery_channel === DELIVERY_CHANNELS.email
        )
      ) {
        refuse(400, 'an email destination needs a contact_email_address')
      }
      // A signed create needs no Turnstile, but one that mails a contact
      // address counts against its visitor like an unsigned create, so fresh
      // keys cannot mail an unbounded list of addresses.
      const created_by_visitor_hash = contact_email_address
        ? request_visitor_hash(req)
        : null
      if (created_by_visitor_hash) {
        await ensure_visitor_capacity({ trx, created_by_visitor_hash, now })
      }
      await ensure_owner_capacity({ trx, owner_account: account })
      if (contact_email_address) {
        await ensure_contact_email_capacity({
          db: trx,
          contact_email_address,
          requested_by_visitor_hash: created_by_visitor_hash,
          now
        })
      }
      return {
        status: 201,
        body: await create_subscription({
          trx,
          filters,
          destinations,
          contact_email_address,
          owner_account: account,
          created_by_visitor_hash,
          requested_by_visitor_hash: created_by_visitor_hash,
          now
        })
      }
    }

    case 'update_network_event_subscription': {
      const subscription = await load_owned_subscription({
        trx,
        network_event_subscription_id: parameters.network_event_subscription_id,
        owner_account: account
      })
      const { network_event_subscription_id, ...body } = parameters
      const updated = await update_subscription({
        trx,
        subscription,
        body,
        requested_by_visitor_hash: request_visitor_hash(req),
        now
      })
      const destinations = await load_destinations(
        trx,
        network_event_subscription_id
      )
      return {
        status: 200,
        body: serialize_subscription({ subscription: updated, destinations })
      }
    }

    case 'delete_network_event_subscription': {
      const subscription = await load_owned_subscription({
        trx,
        network_event_subscription_id: parameters.network_event_subscription_id,
        owner_account: account
      })
      await trx('network_event_subscriptions')
        .where({
          network_event_subscription_id:
            subscription.network_event_subscription_id
        })
        .del()
      return { status: 200, body: { is_deleted: true } }
    }

    case 'list_network_event_subscriptions': {
      const subscriptions = await trx('network_event_subscriptions')
        .where({ owner_account: account })
        .orderBy('created_at')
      const listed = []
      for (const subscription of subscriptions) {
        listed.push(
          serialize_subscription({
            subscription,
            destinations: await load_destinations(
              trx,
              subscription.network_event_subscription_id
            )
          })
        )
      }
      return { status: 200, body: { network_event_subscriptions: listed } }
    }

    case 'claim_network_event_subscription': {
      // The management token travels in the header, never in the signed
      // message, so it never appears in a message the CLI echoes.
      const token = req.get(MANAGEMENT_TOKEN_HEADER)
      const subscription = token
        ? await trx('network_event_subscriptions')
            .where({
              network_event_subscription_id:
                parameters.network_event_subscription_id,
              management_token_hash: hash_subscription_token(token)
            })
            .forUpdate()
            .first()
        : null
      if (!subscription) refuse(404, 'subscription not found')
      if (subscription.owner_account !== account) {
        await ensure_owner_capacity({ trx, owner_account: account })
        await trx('network_event_subscriptions')
          .where({
            network_event_subscription_id:
              subscription.network_event_subscription_id
          })
          .update({ owner_account: account })
      }
      return {
        status: 200,
        body: {
          network_event_subscription_id:
            subscription.network_event_subscription_id,
          owner_account: account
        }
      }
    }

    default:
      return refuse(400, 'unknown action')
  }
}

router.post(
  '/signed',
  handle(async (req, res) => {
    const { db } = req.app.locals
    const { payload, public_key, message_digest } = verify_community_request({
      wire_unit: req.body,
      actions: SIGNED_SUBSCRIPTION_ACTIONS
    })
    check_signed_parameters({
      action: payload.action,
      parameters: payload.parameters
    })
    const now = new Date()

    const result = await db.transaction(async (trx) => {
      const accepted = await trx('accepted_community_request_digests')
        .insert({ message_digest, accepted_at: now })
        .onConflict('message_digest')
        .ignore()
        .returning('message_digest')
      if (!accepted.length) refuse(409, 'this signed request was already used')
      const account = await resolve_signer_account({
        connection: trx,
        public_key,
        issued_at: payload.issued_at,
        account: payload.account,
        now_seconds: Math.floor(now.getTime() / 1000)
      })
      return run_signed_action({
        trx,
        req,
        action: payload.action,
        parameters: payload.parameters,
        account,
        now
      })
    })
    res.status(result.status).send(result.body)
  })
)

export default router
