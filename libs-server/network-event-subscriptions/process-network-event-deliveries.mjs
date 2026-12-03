import select_public_network_events from '#libs-server/network-events/select-public-network-events.mjs'
import { hash_email_address } from './network-event-subscription-secrets.mjs'

import {
  ACCOUNT_EMAIL_KINDS,
  DAILY_DIGEST_UTC_HOUR,
  DELIVERY_CHANNELS,
  DELIVERY_CLAIM_LEASE_MINUTES,
  DELIVERY_RETRY_DELAYS_MINUTES,
  DELIVERY_STATUSES,
  DESTINATION_STATUSES,
  EACH_EVENT_EMAIL_INTERVAL_MINUTES,
  EMAIL_CADENCES,
  EMAIL_HOLD_DOWN_MINUTES,
  SUBSCRIPTION_STATUSES,
  WEBHOOK_DISABLE_AFTER_FAILURE_DAYS
} from '#common/network-event-subscriptions.mjs'

const MINUTE_MS = 60 * 1000
const HOUR_MS = 60 * MINUTE_MS
const DAY_MS = 24 * HOUR_MS

const WEBHOOK_CLAIM_LIMIT = 20
const EMAIL_CLAIM_LIMIT = 10
// Emails send one at a time, so a pass starts no email send after this
// budget. With the 15 s Resend timeout a pass stays well inside the 2-minute
// claim lease and pm2's 120 s kill_timeout.
export const SEND_PASS_BUDGET_MS = 60 * 1000

// Settled delivered, suppressed and cancelled rows, sent batches and sent
// account emails are pruned after this long. Abandoned rows stay until their
// subscription is deleted, so the manage page can show what was dropped.
export const DELIVERY_RETENTION_DAYS = 90
// Signed-request digests outlive the +-600 s signing window by this margin.
export const ACCEPTED_DIGEST_RETENTION_MINUTES = 25

// A sender resolves to one of these outcomes:
//   delivered          sent; resend_email_id for email
//   failed             retry on the schedule, abandon after the last delay
//   permanent_failure  abandon now (a refusal no retry can change)
//   not_configured     the channel has no credentials: release the claim with
//                      its due time and attempt count unchanged, so the
//                      backlog alarm sees it age
export const SEND_OUTCOMES = {
  delivered: 'delivered',
  failed: 'failed',
  permanent_failure: 'permanent_failure',
  not_configured: 'not_configured'
}

// A send failure whose message the code wrote itself (a provider refusal it
// formatted), so it is safe to store. Any other error a sender throws is
// recorded by describe_internal_error.
export class SendFailure extends Error {}

// A fixed label plus the error's class and code (or its cause's, as fetch
// reports a network failure). knex inlines query bindings into a database
// error's message, and a system error's message can name a host, so neither
// the message nor the stack is ever stored or logged.
export const describe_internal_error = (error) => {
  const code = error?.code ?? error?.cause?.code
  return [
    'internal error:',
    error?.name ?? typeof error,
    ...(code ? [code] : [])
  ].join(' ')
}

const describe_send_error = (error) =>
  error instanceof SendFailure ? error.message : describe_internal_error(error)

const minutes_after = (now, minutes) =>
  new Date(now.getTime() + minutes * MINUTE_MS)

// The next attempt after the given number of failed attempts, or null once
// the schedule is spent.
export const get_retry_at = ({ now, attempt_count }) => {
  const delay_minutes = DELIVERY_RETRY_DELAYS_MINUTES[attempt_count - 1]
  return delay_minutes === undefined ? null : minutes_after(now, delay_minutes)
}

// The digest boundary at or before now: deliveries due by it go into the
// digest frozen after it.
export const get_digest_boundary = ({ email_cadence, now }) => {
  if (email_cadence === EMAIL_CADENCES.hourly_digest) {
    return new Date(Math.floor(now.getTime() / HOUR_MS) * HOUR_MS)
  }
  if (email_cadence === EMAIL_CADENCES.daily_digest) {
    const today = Date.UTC(
      now.getUTCFullYear(),
      now.getUTCMonth(),
      now.getUTCDate(),
      DAILY_DIGEST_UTC_HOUR
    )
    return new Date(today <= now.getTime() ? today : today - DAY_MS)
  }
  return now
}

// Housekeeping run before each processing pass: resume timed pauses, drop
// expired confirmations, clear expired previous signing secrets, stop the
// failure clock of anything paused, disable webhooks failing for too long
// (queuing the notice), and cancel the pending work of anything no longer
// active.
export const run_network_event_subscription_housekeeping = async ({
  db,
  now
}) => {
  const resumed_subscription_count = await db('network_event_subscriptions')
    .where({ subscription_status: SUBSCRIPTION_STATUSES.paused })
    .where('pause_ends_at', '<=', now)
    .update({
      subscription_status: SUBSCRIPTION_STATUSES.active,
      pause_ends_at: null
    })

  const expired_subscription_count = await db('network_event_subscriptions')
    .where({ subscription_status: SUBSCRIPTION_STATUSES.pending_confirmation })
    .where('confirmation_expires_at', '<=', now)
    .del()

  // An unconfirmed contact address change lapses; the old address stays.
  await db('network_event_subscriptions')
    .whereNot({
      subscription_status: SUBSCRIPTION_STATUSES.pending_confirmation
    })
    .whereNotNull('pending_contact_email_address')
    .where('confirmation_expires_at', '<=', now)
    .update({
      pending_contact_email_address: null,
      confirmation_token_hash: null,
      confirmation_token_encrypted: null,
      confirmation_expires_at: null
    })

  await db('network_event_subscription_destinations')
    .where('previous_webhook_signing_secret_expires_at', '<=', now)
    .update({
      previous_webhook_signing_secret_encrypted: null,
      previous_webhook_signing_secret_expires_at: null
    })

  const inactive_destination_ids = db(
    'network_event_subscription_destinations as destination'
  )
    .join(
      'network_event_subscriptions as subscription',
      'subscription.network_event_subscription_id',
      'destination.network_event_subscription_id'
    )
    .where((builder) =>
      builder
        .whereNot('destination.destination_status', DESTINATION_STATUSES.active)
        .orWhereNot(
          'subscription.subscription_status',
          SUBSCRIPTION_STATUSES.active
        )
    )
    .select('destination.network_event_subscription_destination_id')
  const active_subscription_ids = db('network_event_subscriptions')
    .where({ subscription_status: SUBSCRIPTION_STATUSES.active })
    .select('network_event_subscription_id')

  // A pause cancels the pending work, so the failure streak ends with it: a
  // webhook resumed after days paused starts a fresh clock on its next
  // failure instead of being disabled before it is tried again.
  // A disabled webhook keeps its clock, which the manage page shows.
  await db('network_event_subscription_destinations')
    .whereNotNull('consecutive_failure_began_at')
    .where((builder) =>
      builder
        .where({ destination_status: DESTINATION_STATUSES.paused })
        .orWhereNotIn('network_event_subscription_id', active_subscription_ids)
    )
    .update({ consecutive_failure_began_at: null })

  const disabled_webhook_count = await db.transaction(async (trx) => {
    const disabled = await trx('network_event_subscription_destinations')
      .where({
        delivery_channel: DELIVERY_CHANNELS.webhook,
        destination_status: DESTINATION_STATUSES.active
      })
      .whereIn('network_event_subscription_id', active_subscription_ids)
      .where(
        'consecutive_failure_began_at',
        '<=',
        new Date(now.getTime() - WEBHOOK_DISABLE_AFTER_FAILURE_DAYS * DAY_MS)
      )
      .update({
        destination_status: DESTINATION_STATUSES.disabled_after_failures
      })
      .returning('network_event_subscription_id')
    const subscription_ids = [...new Set(disabled)]
    if (subscription_ids.length) {
      const subscriptions = await trx('network_event_subscriptions')
        .whereIn('network_event_subscription_id', subscription_ids)
        .whereNotNull('contact_email_address')
        .whereNot({
          subscription_status: SUBSCRIPTION_STATUSES.pending_confirmation
        })
        .select('network_event_subscription_id', 'contact_email_address')
      if (subscriptions.length) {
        await trx('network_event_account_emails').insert(
          subscriptions.map((subscription) => ({
            account_email_kind: ACCOUNT_EMAIL_KINDS.webhook_disabled_notice,
            network_event_subscription_id:
              subscription.network_event_subscription_id,
            email_address_hash: hash_email_address(
              subscription.contact_email_address
            ),
            next_attempt_at: now,
            created_at: now
          }))
        )
      }
    }
    return disabled.length
  })

  const cancelled_delivery_count = await db('network_event_deliveries')
    .where({ delivery_status: DELIVERY_STATUSES.pending })
    .whereIn(
      'network_event_subscription_destination_id',
      inactive_destination_ids
    )
    .update({
      delivery_status: DELIVERY_STATUSES.cancelled_by_pause,
      settled_at: now
    })
  const abandoned_batch_count = await db('network_event_email_batches')
    .where({ batch_status: 'pending' })
    .whereIn(
      'network_event_subscription_destination_id',
      inactive_destination_ids
    )
    .update({
      batch_status: 'abandoned',
      last_attempt_error: 'destination paused or disabled'
    })

  return {
    resumed_subscription_count,
    expired_subscription_count,
    disabled_webhook_count,
    cancelled_delivery_count,
    abandoned_batch_count
  }
}

// The email pair rule, applied to unbatched email deliveries once due. A
// began row is suppressed when its condition ended under the hold-down. An
// ended row is suppressed when its began row was suppressed or never reached
// this destination, so email never sends a recovery it never announced. Began
// rows go first, and an ended row is never due before its began row.
export const apply_email_hold_down = async ({ db, now }) => {
  const due_unbatched_email = `
    delivery.delivery_status = 'pending'
    AND delivery.network_event_email_batch_id IS NULL
    AND delivery.next_attempt_at <= ?
    AND delivery.network_event_subscription_destination_id IN (
      SELECT network_event_subscription_destination_id
      FROM network_event_subscription_destinations
      WHERE delivery_channel = 'email'
    )`

  const suppressed_began = await db.raw(
    `UPDATE network_event_deliveries AS delivery
     SET delivery_status = 'suppressed_by_hold_down', settled_at = ?
     FROM network_events AS began
     WHERE began.network_event_id = delivery.network_event_id
       AND began.network_event_phase = 'began'
       AND ${due_unbatched_email}
       AND EXISTS (
         SELECT 1 FROM network_events AS ended
         WHERE ended.network_event_condition_id = began.network_event_id
           AND ended.network_event_phase = 'ended'
           AND ended.observed_at - began.observed_at < make_interval(mins => ?::integer)
       )`,
    [now, now, EMAIL_HOLD_DOWN_MINUTES]
  )

  const suppressed_ended = await db.raw(
    `UPDATE network_event_deliveries AS delivery
     SET delivery_status = 'suppressed_by_hold_down', settled_at = ?
     FROM network_events AS ended
     WHERE ended.network_event_id = delivery.network_event_id
       AND ended.network_event_phase = 'ended'
       AND ${due_unbatched_email}
       AND NOT EXISTS (
         SELECT 1 FROM network_event_deliveries AS began_delivery
         WHERE began_delivery.network_event_subscription_destination_id
             = delivery.network_event_subscription_destination_id
           AND began_delivery.network_event_id = ended.network_event_condition_id
           AND began_delivery.delivery_status IN ('pending', 'delivered')
       )`,
    [now, now]
  )

  return {
    suppressed_count: suppressed_began.rowCount + suppressed_ended.rowCount
  }
}

// Freezes due email deliveries into a batch per destination by cadence:
// each_event when no batch went out in the last 15 minutes, the digests once
// per boundary. No new batch is frozen while one is still pending, so a retry
// resends the same content.
export const freeze_network_event_email_batches = async ({ db, now }) => {
  const destinations = await db(
    'network_event_subscription_destinations as destination'
  )
    .join(
      'network_event_subscriptions as subscription',
      'subscription.network_event_subscription_id',
      'destination.network_event_subscription_id'
    )
    .where({
      'destination.delivery_channel': DELIVERY_CHANNELS.email,
      'destination.destination_status': DESTINATION_STATUSES.active,
      'subscription.subscription_status': SUBSCRIPTION_STATUSES.active
    })
    .whereExists(
      db('network_event_deliveries as delivery')
        .whereRaw(
          'delivery.network_event_subscription_destination_id = destination.network_event_subscription_destination_id'
        )
        .where('delivery.delivery_status', DELIVERY_STATUSES.pending)
        .whereNull('delivery.network_event_email_batch_id')
        .where('delivery.next_attempt_at', '<=', now)
    )
    .whereNotExists(
      db('network_event_email_batches as batch')
        .whereRaw(
          'batch.network_event_subscription_destination_id = destination.network_event_subscription_destination_id'
        )
        .where('batch.batch_status', 'pending')
    )
    .select(
      'destination.network_event_subscription_destination_id',
      'destination.email_cadence'
    )

  let frozen_batch_count = 0
  for (const destination of destinations) {
    const destination_id = destination.network_event_subscription_destination_id
    const due_by = get_digest_boundary({
      email_cadence: destination.email_cadence,
      now
    })

    const is_frozen = await db.transaction(async (trx) => {
      // The destination row lock keeps an overlapping worker from freezing
      // the same deliveries twice.
      await trx('network_event_subscription_destinations')
        .where({ network_event_subscription_destination_id: destination_id })
        .forUpdate()
        .first()
      // Re-checked under the lock: a worker that froze first leaves a
      // pending batch, or a sent one inside the each_event interval or since
      // the digest boundary. The last keeps a row enqueued late, but due
      // before the boundary, out of a second digest for the same period.
      const blocking_batch = await trx('network_event_email_batches')
        .where({ network_event_subscription_destination_id: destination_id })
        .where((builder) => {
          builder.where({ batch_status: 'pending' })
          if (destination.email_cadence === EMAIL_CADENCES.each_event) {
            builder.orWhere(
              'sent_at',
              '>',
              minutes_after(now, -EACH_EVENT_EMAIL_INTERVAL_MINUTES)
            )
          } else {
            builder.orWhere('sent_at', '>=', due_by)
          }
        })
        .first()
      if (blocking_batch) return false
      const unbatched_due = trx('network_event_deliveries')
        .where({
          network_event_subscription_destination_id: destination_id,
          delivery_status: DELIVERY_STATUSES.pending
        })
        .whereNull('network_event_email_batch_id')
        .where('next_attempt_at', '<=', due_by)
      // A digest destination with rows due by now but none by its boundary
      // has nothing to freeze yet.
      if (!(await unbatched_due.clone().first('network_event_delivery_id'))) {
        return false
      }
      const [batch] = await trx('network_event_email_batches')
        .insert({
          network_event_subscription_destination_id: destination_id,
          next_attempt_at: now,
          created_at: now
        })
        .returning('*')
      await unbatched_due.update({
        network_event_email_batch_id: batch.network_event_email_batch_id
      })
      return true
    })
    if (is_frozen) frozen_batch_count += 1
  }
  return { frozen_batch_count }
}

// Leases up to `limit` due rows: next_attempt_at moves out by the lease and
// attempt_count counts the attempt, committed before any send. due_rows is a
// query selecting the id and next_attempt_at of due rows in claim order. Each
// row comes back with claimed_due_at, its due time before the claim.
const claim_due_rows = async ({
  db,
  now,
  table,
  id_column,
  due_rows,
  lock_clause = 'FOR UPDATE SKIP LOCKED',
  limit
}) => {
  const { sql, bindings } = due_rows.toSQL()
  const result = await db.raw(
    `WITH claimable AS (
       ${sql}
       LIMIT ?
       ${lock_clause}
     )
     UPDATE ${table} AS claimed
     SET next_attempt_at = ?, attempt_count = claimed.attempt_count + 1
     FROM claimable
     WHERE claimed.${id_column} = claimable.${id_column}
     RETURNING claimed.*, claimable.next_attempt_at AS claimed_due_at`,
    [...bindings, limit, minutes_after(now, DELIVERY_CLAIM_LEASE_MINUTES)]
  )
  return result.rows
}

// The state change for a send outcome on a claimed row. settled_status is the
// terminal status a give-up moves to; null means the row stays pending.
const resolve_attempt = ({ outcome, row, now }) => {
  if (outcome === SEND_OUTCOMES.not_configured) {
    return {
      settled_status: null,
      next_attempt_at: row.claimed_due_at,
      attempt_count: row.attempt_count - 1
    }
  }
  if (outcome === SEND_OUTCOMES.failed) {
    const retry_at = get_retry_at({ now, attempt_count: row.attempt_count })
    if (retry_at) {
      return { settled_status: null, next_attempt_at: retry_at }
    }
  }
  return { settled_status: 'abandoned' }
}

// Claims released as not_configured were never attempted, nor were rows
// deleted since their claim (a null outcome).
const count_attempts = (outcomes) =>
  outcomes.filter(
    (outcome) => outcome && outcome !== SEND_OUTCOMES.not_configured
  ).length

const process_due_webhook_deliveries = async ({ db, now, send_webhook }) => {
  const claimed = await claim_due_rows({
    db,
    now,
    table: 'network_event_deliveries',
    id_column: 'network_event_delivery_id',
    limit: WEBHOOK_CLAIM_LIMIT,
    due_rows: db
      .select('delivery.network_event_delivery_id', 'delivery.next_attempt_at')
      .from('network_event_deliveries as delivery')
      .join(
        'network_event_subscription_destinations as destination',
        'destination.network_event_subscription_destination_id',
        'delivery.network_event_subscription_destination_id'
      )
      .join(
        'network_event_subscriptions as subscription',
        'subscription.network_event_subscription_id',
        'destination.network_event_subscription_id'
      )
      .where({
        'delivery.delivery_status': DELIVERY_STATUSES.pending,
        'destination.delivery_channel': DELIVERY_CHANNELS.webhook,
        'destination.destination_status': DESTINATION_STATUSES.active,
        'subscription.subscription_status': SUBSCRIPTION_STATUSES.active
      })
      .where('delivery.next_attempt_at', '<=', now)
      .orderBy('delivery.next_attempt_at'),
    lock_clause: 'FOR UPDATE OF delivery SKIP LOCKED'
  })
  if (!claimed.length) return { attempted_webhook_count: 0 }

  const destinations = await db(
    'network_event_subscription_destinations'
  ).whereIn('network_event_subscription_destination_id', [
    ...new Set(
      claimed.map((row) => row.network_event_subscription_destination_id)
    )
  ])
  const destination_by_id = new Map(
    destinations.map((destination) => [
      destination.network_event_subscription_destination_id,
      destination
    ])
  )
  const network_events = await select_public_network_events(db).whereIn(
    'network_event_id',
    [...new Set(claimed.map((row) => row.network_event_id))]
  )
  const network_event_by_id = new Map(
    network_events.map((network_event) => [
      network_event.network_event_id,
      network_event
    ])
  )

  const outcomes = await Promise.all(
    claimed.map(async (delivery) => {
      const destination = destination_by_id.get(
        delivery.network_event_subscription_destination_id
      )
      // Deleted since the claim; its deliveries went with it.
      if (!destination) return null
      const network_event = network_event_by_id.get(delivery.network_event_id)
      let result
      try {
        result = network_event
          ? await send_webhook({
              network_event_delivery_id: delivery.network_event_delivery_id,
              network_event_subscription_destination: destination,
              network_event
            })
          : {
              outcome: SEND_OUTCOMES.permanent_failure,
              error: 'event is not public'
            }
      } catch (error) {
        result = {
          outcome: SEND_OUTCOMES.failed,
          error: describe_send_error(error)
        }
      }
      await record_webhook_attempt({ db, now, delivery, result })
      return result.outcome
    })
  )
  return { attempted_webhook_count: count_attempts(outcomes) }
}

const record_webhook_attempt = async ({ db, now, delivery, result }) => {
  const is_claim_holder = {
    network_event_delivery_id: delivery.network_event_delivery_id,
    attempt_count: delivery.attempt_count
  }
  const destination_where = {
    network_event_subscription_destination_id:
      delivery.network_event_subscription_destination_id
  }
  const response_status_code = result.response_status_code ?? null

  if (result.outcome === SEND_OUTCOMES.delivered) {
    await db('network_event_deliveries').where(is_claim_holder).update({
      delivery_status: DELIVERY_STATUSES.delivered,
      delivered_at: now,
      settled_at: now,
      last_response_status_code: response_status_code,
      last_attempt_error: null
    })
    await db('network_event_subscription_destinations')
      .where(destination_where)
      .update({
        last_delivered_at: now,
        consecutive_failure_began_at: null,
        last_response_status_code: response_status_code
      })
    return
  }

  const attempt = resolve_attempt({
    outcome: result.outcome,
    row: delivery,
    now
  })
  await db('network_event_deliveries')
    .where(is_claim_holder)
    .update({
      ...(attempt.settled_status
        ? { delivery_status: attempt.settled_status, settled_at: now }
        : { next_attempt_at: attempt.next_attempt_at }),
      ...(attempt.attempt_count === undefined
        ? {}
        : { attempt_count: attempt.attempt_count }),
      last_attempt_error: result.error ?? null,
      last_response_status_code: response_status_code
    })
  if (result.outcome !== SEND_OUTCOMES.not_configured) {
    await db('network_event_subscription_destinations')
      .where(destination_where)
      .update({
        consecutive_failure_began_at: db.raw(
          'coalesce(consecutive_failure_began_at, ?)',
          [now]
        ),
        last_response_status_code: response_status_code
      })
  }
}

// Claims and handles due rows one at a time, up to `limit`, until none is due
// or the pass deadline passes. A row is claimed only just before its send, so
// a slow send never holds unsent claims past their lease. A not_configured
// outcome ends the loop: the released row is due again at once, and so is
// every other row on the unconfigured channel.
const for_each_claimed_row = async ({
  claim_next,
  limit,
  deadline_ms,
  handle
}) => {
  for (let count = 0; count < limit && Date.now() < deadline_ms; count++) {
    const [row] = await claim_next()
    if (!row) return
    const outcome = await handle(row)
    if (outcome === SEND_OUTCOMES.not_configured) return
  }
}

const process_due_email_batches = async ({
  db,
  now,
  deadline_ms,
  send_email_batch
}) => {
  const outcomes = []
  await for_each_claimed_row({
    limit: EMAIL_CLAIM_LIMIT,
    deadline_ms,
    claim_next: () =>
      claim_due_rows({
        db,
        now,
        table: 'network_event_email_batches',
        id_column: 'network_event_email_batch_id',
        limit: 1,
        due_rows: db('network_event_email_batches')
          .select('network_event_email_batch_id', 'next_attempt_at')
          .where({ batch_status: 'pending' })
          .where('next_attempt_at', '<=', now)
          .orderBy('next_attempt_at')
      }),
    handle: async (batch) => {
      const destination = await db('network_event_subscription_destinations')
        .where({
          network_event_subscription_destination_id:
            batch.network_event_subscription_destination_id
        })
        .first()
      const network_event_subscription =
        destination &&
        (await db('network_event_subscriptions')
          .where({
            network_event_subscription_id:
              destination.network_event_subscription_id
          })
          .first())
      // Deleted since the claim: the batch went with it by cascade, so there
      // is nothing to send or record.
      if (!network_event_subscription) return null
      const network_events = await select_public_network_events(db)
        .join(
          'network_event_deliveries as delivery',
          'delivery.network_event_id',
          'network_events.network_event_id'
        )
        .where(
          'delivery.network_event_email_batch_id',
          batch.network_event_email_batch_id
        )
        .orderBy('network_events.network_event_sequence')

      // Where the batch goes is recorded before the first send, so a bounce
      // reported before the send returns maps to this address. A retry after
      // a contact change keeps the first: Resend's idempotency key means the
      // first send is the one that went out.
      await db('network_event_email_batches')
        .where({
          network_event_email_batch_id: batch.network_event_email_batch_id
        })
        .update({
          email_address_hash: db.raw('coalesce(email_address_hash, ?)', [
            hash_email_address(network_event_subscription.contact_email_address)
          ])
        })

      let result
      try {
        result = await send_email_batch({
          network_event_email_batch: batch,
          network_event_subscription,
          network_event_subscription_destination: destination,
          network_events
        })
      } catch (error) {
        result = {
          outcome: SEND_OUTCOMES.failed,
          error: describe_send_error(error)
        }
      }
      await record_email_batch_attempt({ db, now, batch, destination, result })
      outcomes.push(result.outcome)
      return result.outcome
    }
  })
  return { attempted_batch_count: count_attempts(outcomes) }
}

const record_email_batch_attempt = async ({
  db,
  now,
  batch,
  destination,
  result
}) => {
  const is_claim_holder = {
    network_event_email_batch_id: batch.network_event_email_batch_id,
    attempt_count: batch.attempt_count
  }
  const members = db('network_event_deliveries')
    .where({ network_event_email_batch_id: batch.network_event_email_batch_id })
    .where({ delivery_status: DELIVERY_STATUSES.pending })

  if (result.outcome === SEND_OUTCOMES.delivered) {
    await db.transaction(async (trx) => {
      const updated = await trx('network_event_email_batches')
        .where(is_claim_holder)
        .update({
          batch_status: 'sent',
          sent_at: now,
          resend_email_id: result.resend_email_id ?? null,
          last_attempt_error: null
        })
      if (!updated) return
      await members.clone().transacting(trx).update({
        delivery_status: DELIVERY_STATUSES.delivered,
        delivered_at: now,
        settled_at: now
      })
      await trx('network_event_subscription_destinations')
        .where({
          network_event_subscription_destination_id:
            destination.network_event_subscription_destination_id
        })
        .update({ last_delivered_at: now })
    })
    return
  }

  const attempt = resolve_attempt({ outcome: result.outcome, row: batch, now })
  await db.transaction(async (trx) => {
    const updated = await trx('network_event_email_batches')
      .where(is_claim_holder)
      .update({
        ...(attempt.settled_status
          ? { batch_status: attempt.settled_status }
          : { next_attempt_at: attempt.next_attempt_at }),
        ...(attempt.attempt_count === undefined
          ? {}
          : { attempt_count: attempt.attempt_count }),
        last_attempt_error: result.error ?? null
      })
    if (updated && attempt.settled_status) {
      await members
        .clone()
        .transacting(trx)
        .update({
          delivery_status: DELIVERY_STATUSES.abandoned,
          settled_at: now,
          last_attempt_error: result.error ?? null
        })
    }
  })
}

const process_due_account_emails = async ({
  db,
  now,
  deadline_ms,
  send_account_email
}) => {
  const outcomes = []
  await for_each_claimed_row({
    limit: EMAIL_CLAIM_LIMIT,
    deadline_ms,
    claim_next: () =>
      claim_due_rows({
        db,
        now,
        table: 'network_event_account_emails',
        id_column: 'network_event_account_email_id',
        limit: 1,
        due_rows: db('network_event_account_emails')
          .select('network_event_account_email_id', 'next_attempt_at')
          .where({ email_status: 'pending' })
          .where('next_attempt_at', '<=', now)
          .orderBy('next_attempt_at')
      }),
    handle: async (account_email) => {
      const network_event_subscription =
        account_email.network_event_subscription_id
          ? await db('network_event_subscriptions')
              .where({
                network_event_subscription_id:
                  account_email.network_event_subscription_id
              })
              .first()
          : null
      let result
      try {
        result = await send_account_email({
          network_event_account_email: account_email,
          network_event_subscription
        })
      } catch (error) {
        result = {
          outcome: SEND_OUTCOMES.failed,
          error: describe_send_error(error)
        }
      }

      outcomes.push(result.outcome)
      const is_claim_holder = {
        network_event_account_email_id:
          account_email.network_event_account_email_id,
        attempt_count: account_email.attempt_count
      }
      if (result.outcome === SEND_OUTCOMES.delivered) {
        await db('network_event_account_emails')
          .where(is_claim_holder)
          .update({
            email_status: 'sent',
            sent_at: now,
            resend_email_id: result.resend_email_id ?? null,
            recovery_email_address_encrypted: null,
            last_attempt_error: null
          })
        return result.outcome
      }
      const attempt = resolve_attempt({
        outcome: result.outcome,
        row: account_email,
        now
      })
      await db('network_event_account_emails')
        .where(is_claim_holder)
        .update({
          ...(attempt.settled_status
            ? {
                email_status: 'abandoned',
                recovery_email_address_encrypted: null
              }
            : { next_attempt_at: attempt.next_attempt_at }),
          ...(attempt.attempt_count === undefined
            ? {}
            : { attempt_count: attempt.attempt_count }),
          last_attempt_error: result.error ?? null
        })
      return result.outcome
    }
  })
  return { attempted_account_email_count: count_attempts(outcomes) }
}

// Deletes settled rows past retention and expired request digests.
export const prune_network_event_subscription_rows = async ({ db, now }) => {
  const retention_cutoff = new Date(
    now.getTime() - DELIVERY_RETENTION_DAYS * DAY_MS
  )
  const pruned_delivery_count = await db('network_event_deliveries')
    .whereIn('delivery_status', [
      DELIVERY_STATUSES.delivered,
      DELIVERY_STATUSES.suppressed_by_hold_down,
      DELIVERY_STATUSES.cancelled_by_pause
    ])
    .where('settled_at', '<', retention_cutoff)
    // A delivered began row of a condition still open is kept, because the
    // email pair rule reads it when the ended row arrives, however late.
    .whereNotExists(function () {
      this.select(db.raw('1'))
        .from('network_events as began')
        .whereRaw(
          'began.network_event_id = network_event_deliveries.network_event_id'
        )
        .where('began.network_event_phase', 'began')
        .whereNotExists(function () {
          this.select(db.raw('1'))
            .from('network_events as ended')
            .whereRaw(
              'ended.network_event_condition_id = began.network_event_condition_id'
            )
            .where('ended.network_event_phase', 'ended')
        })
    })
    .del()
  const pruned_batch_count = await db('network_event_email_batches')
    .where({ batch_status: 'sent' })
    .where('sent_at', '<', retention_cutoff)
    .del()
  // Sent and abandoned account emails both go; a recovery row has no
  // subscription to cascade from, so nothing else would remove it.
  const pruned_account_email_count = await db('network_event_account_emails')
    .whereIn('email_status', ['sent', 'abandoned'])
    .where('created_at', '<', retention_cutoff)
    .del()
  const pruned_digest_count = await db('accepted_community_request_digests')
    .where(
      'accepted_at',
      '<',
      minutes_after(now, -ACCEPTED_DIGEST_RETENTION_MINUTES)
    )
    .del()
  return {
    pruned_delivery_count,
    pruned_batch_count,
    pruned_account_email_count,
    pruned_digest_count
  }
}

// One processing pass: housekeeping, the email pair rule, batch freezing,
// then the claimed sends of every channel. senders holds send_webhook,
// send_email_batch and send_account_email.
const process_network_event_deliveries = async ({
  db,
  now = new Date(),
  senders,
  send_pass_budget_ms = SEND_PASS_BUDGET_MS
}) => {
  const deadline_ms = Date.now() + send_pass_budget_ms
  const housekeeping = await run_network_event_subscription_housekeeping({
    db,
    now
  })
  const hold_down = await apply_email_hold_down({ db, now })
  const batches = await freeze_network_event_email_batches({ db, now })
  const webhooks = await process_due_webhook_deliveries({
    db,
    now,
    send_webhook: senders.send_webhook
  })
  // Account emails go before alert batches: a person is usually waiting on
  // one, and Turnstile and the per-address cap keep them few, so a slow
  // Resend cannot hold a confirmation behind a backlog of alerts.
  const account_emails = await process_due_account_emails({
    db,
    now,
    deadline_ms,
    send_account_email: senders.send_account_email
  })
  const email_batches = await process_due_email_batches({
    db,
    now,
    deadline_ms,
    send_email_batch: senders.send_email_batch
  })
  return {
    ...housekeeping,
    ...hold_down,
    ...batches,
    ...webhooks,
    ...email_batches,
    ...account_emails
  }
}

export default process_network_event_deliveries
