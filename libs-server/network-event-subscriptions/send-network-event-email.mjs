import config from '#config'

import {
  render_account_email,
  render_alert_email
} from './render-network-event-email.mjs'
import {
  decrypt_with_keyring,
  hash_email_address
} from './network-event-subscription-secrets.mjs'
import {
  ACCOUNT_EMAIL_KINDS,
  DELIVERY_CHANNELS,
  DESTINATION_STATUSES
} from '#common/network-event-subscriptions.mjs'

import { SEND_OUTCOMES } from './process-network-event-deliveries.mjs'

// Sends one email through Resend's REST API with fetch; no SDK. The
// Idempotency-Key is the batch or account email id, so a retry within Resend's
// 24-hour window cannot send twice, and a retry with different content would
// be refused (409 invalid_idempotent_request), which is why batch membership
// is frozen. A missing key is "not configured": the row stays pending and the
// worker's backlog alarm surfaces it. Any refusal throws with the provider's
// message, and the worker retries on its schedule.

// Each email carries its row id as a Resend tag, which Resend echoes in its
// event webhooks. A send answered 409 invalid_idempotent_request has no
// email id, so the event receiver maps that email's bounce by the tag.
export const NETWORK_EVENT_EMAIL_TAGS = {
  email_batch_id: 'network_event_email_batch_id',
  account_email_id: 'network_event_account_email_id'
}

export const RESEND_EMAILS_URL = 'https://api.resend.com/emails'
const RESEND_TIMEOUT_MS = 15 * 1000

export class ResendRefusal extends Error {
  constructor({ status, name, message }) {
    super(
      `the mail provider refused the message: ${status} ${name}: ${message}`
    )
    this.status = status
    this.resend_error_name = name
  }
}

const send_network_event_email = async ({
  idempotency_key,
  to,
  subject,
  html,
  text,
  headers,
  tags,
  fetch_function = fetch
}) => {
  const { resend_api_key, email_from_address } =
    config.network_event_delivery || {}
  if (!resend_api_key) return { outcome: SEND_OUTCOMES.not_configured }

  const response = await fetch_function(RESEND_EMAILS_URL, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${resend_api_key}`,
      'content-type': 'application/json',
      'idempotency-key': idempotency_key
    },
    body: JSON.stringify({
      from: email_from_address,
      to: [to],
      subject,
      html,
      text,
      ...(headers ? { headers } : {}),
      ...(tags
        ? {
            tags: Object.entries(tags).map(([name, value]) => ({ name, value }))
          }
        : {})
    }),
    signal: AbortSignal.timeout(RESEND_TIMEOUT_MS)
  })

  let body = null
  try {
    body = await response.json()
  } catch {
    // a body that is not JSON is reported by its status
  }
  // A reused key with a different body means an earlier attempt under this
  // key was accepted, so the email went out.
  if (response.status === 409 && body?.name === 'invalid_idempotent_request') {
    return { outcome: SEND_OUTCOMES.delivered, resend_email_id: null }
  }
  if (!response.ok || body?.error || !body?.id) {
    throw new ResendRefusal({
      status: response.status,
      name: body?.name ?? body?.error?.name ?? 'unknown_error',
      message: body?.message ?? body?.error?.message ?? 'no message'
    })
  }
  return { outcome: SEND_OUTCOMES.delivered, resend_email_id: body.id }
}

export default send_network_event_email

const get_site_url = () =>
  config.network_event_delivery?.site_url || 'https://nano.community'

const permanent_failure = (error) => ({
  outcome: SEND_OUTCOMES.permanent_failure,
  error
})

const load_alias_by_account = async ({ db, network_events }) => {
  const accounts = [
    ...new Set(
      network_events
        .map((network_event) => network_event.representative_account?.trim())
        .filter(Boolean)
    )
  ]
  if (!accounts.length) return {}
  const rows = await db('accounts')
    .whereIn('account', accounts)
    .whereNotNull('alias')
    .select('account', 'alias')
  return Object.fromEntries(rows.map((row) => [row.account.trim(), row.alias]))
}

const SYSTEM_ACCOUNT_EMAIL_KINDS = [
  ACCOUNT_EMAIL_KINDS.webhook_created,
  ACCOUNT_EMAIL_KINDS.webhook_disabled_notice
]

const is_email_address_rejected = async ({ db, email_address }) =>
  Boolean(
    email_address &&
    (await db('network_event_rejected_email_addresses')
      .where({ email_address_hash: hash_email_address(email_address) })
      .first('email_address_hash'))
  )

// The worker's email senders. send defaults to send_network_event_email and
// is replaced in specs.
export const create_network_event_email_senders = ({
  db,
  send = send_network_event_email
}) => ({
  send_email_batch: async ({
    network_event_email_batch,
    network_event_subscription,
    network_event_subscription_destination,
    network_events
  }) => {
    if (
      network_event_subscription_destination.delivery_channel !==
      DELIVERY_CHANNELS.email
    ) {
      return permanent_failure('not an email destination')
    }
    if (!network_events.length) return permanent_failure('the batch is empty')
    // Another subscription's mail to this address may have bounced.
    if (
      await is_email_address_rejected({
        db,
        email_address: network_event_subscription.contact_email_address
      })
    ) {
      await db('network_event_subscription_destinations')
        .where({
          network_event_subscription_destination_id:
            network_event_subscription_destination.network_event_subscription_destination_id
        })
        .update({
          destination_status:
            DESTINATION_STATUSES.disabled_after_email_rejection
        })
      return permanent_failure('the address rejected earlier mail')
    }
    const rendered = render_alert_email({
      network_events,
      network_event_subscription,
      alias_by_account: await load_alias_by_account({ db, network_events }),
      management_token: decrypt_with_keyring(
        network_event_subscription.management_token_encrypted
      ),
      unsubscribe_token: decrypt_with_keyring(
        network_event_subscription.unsubscribe_token_encrypted
      ),
      site_url: get_site_url()
    })
    return send({
      idempotency_key: network_event_email_batch.network_event_email_batch_id,
      tags: {
        [NETWORK_EVENT_EMAIL_TAGS.email_batch_id]:
          network_event_email_batch.network_event_email_batch_id
      },
      to: network_event_subscription.contact_email_address,
      ...rendered
    })
  },

  send_account_email: async ({
    network_event_account_email,
    network_event_subscription
  }) => {
    const kind = network_event_account_email.account_email_kind
    const entry_for = (subscription) => ({
      network_event_subscription: subscription,
      management_token: decrypt_with_keyring(
        subscription.management_token_encrypted
      ),
      confirmation_token: subscription.confirmation_token_encrypted
        ? decrypt_with_keyring(subscription.confirmation_token_encrypted)
        : null
    })

    let to
    let subscriptions
    if (kind === ACCOUNT_EMAIL_KINDS.manage_link_recovery) {
      to = decrypt_with_keyring(
        network_event_account_email.recovery_email_address_encrypted
      )
      const rows = await db('network_event_subscriptions')
        .where({ contact_email_address: to })
        .orderBy('created_at')
      if (!rows.length) return permanent_failure('no subscriptions remain')
      subscriptions = rows.map(entry_for)
    } else {
      if (!network_event_subscription) {
        return permanent_failure('the subscription is gone')
      }
      const entry = entry_for(network_event_subscription)
      const is_confirmation = [
        ACCOUNT_EMAIL_KINDS.subscription_confirmation,
        ACCOUNT_EMAIL_KINDS.contact_email_change_confirmation
      ].includes(kind)
      if (is_confirmation && !entry.confirmation_token) {
        return permanent_failure('nothing is waiting for confirmation')
      }
      to =
        kind === ACCOUNT_EMAIL_KINDS.contact_email_change_confirmation
          ? network_event_subscription.pending_contact_email_address
          : network_event_subscription.contact_email_address
      if (!to) return permanent_failure('no address to send to')
      subscriptions = [entry]
    }

    // Mail the worker sends on its own stops at a rejected address; mail
    // the user asked for still goes, and its confirmation clears the record.
    if (
      SYSTEM_ACCOUNT_EMAIL_KINDS.includes(kind) &&
      (await is_email_address_rejected({ db, email_address: to }))
    ) {
      return permanent_failure('the address rejected earlier mail')
    }

    return send({
      idempotency_key:
        network_event_account_email.network_event_account_email_id,
      tags: {
        [NETWORK_EVENT_EMAIL_TAGS.account_email_id]:
          network_event_account_email.network_event_account_email_id
      },
      to,
      ...render_account_email({
        account_email_kind: kind,
        subscriptions,
        site_url: get_site_url()
      })
    })
  }
})
