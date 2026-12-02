import { PUBLIC_NETWORK_EVENT_TYPES } from '#common/network-event-types.mjs'
import {
  DELIVERY_STATUSES,
  EACH_EVENT_EMAIL_INTERVAL_MINUTES
} from '#common/network-event-subscriptions.mjs'

// Due work older than this, on an active destination, is a stuck backlog.
export const STALE_PENDING_MINUTES = 60
// The cursor is behind when a public event recorded this long ago is still
// after it.
export const CURSOR_BEHIND_MINUTES = 15

// How long an unbatched email delivery may wait for its cadence before the
// stale clock starts: each_event waits out its interval, the digests their
// boundary.
const CADENCE_WAIT_MINUTES = {
  each_event: EACH_EVENT_EMAIL_INTERVAL_MINUTES,
  hourly_digest: 60,
  daily_digest: 24 * 60
}

// Joins a row aliased `alias` to its destination and subscription, keeping
// only active ones.
const active_destination_join = (alias) => `
  JOIN network_event_subscription_destinations AS destination
    ON destination.network_event_subscription_destination_id
      = ${alias}.network_event_subscription_destination_id
  JOIN network_event_subscriptions AS subscription
    ON subscription.network_event_subscription_id
      = destination.network_event_subscription_id
  WHERE destination.destination_status = 'active'
    AND subscription.subscription_status = 'active'`

// The heartbeat summary and the failure-report alarms. Counts cover active
// destinations only, so paused and cancelled work never raises an alarm.
const summarize_network_event_delivery_health = async ({ db, now }) => {
  const hour_ago = new Date(now.getTime() - 60 * 60 * 1000)
  const stale_before = new Date(
    now.getTime() - STALE_PENDING_MINUTES * 60 * 1000
  )

  const {
    rows: [pending]
  } = await db.raw(
    `SELECT count(*)::integer AS pending_delivery_count,
       extract(epoch from (? - min(delivery.next_attempt_at)))::integer
         AS oldest_pending_delivery_age_seconds
     FROM network_event_deliveries AS delivery
     ${active_destination_join('delivery')}
       AND delivery.delivery_status = 'pending'
       AND delivery.next_attempt_at <= ?`,
    [now, now]
  )

  const settled = await db('network_event_deliveries')
    .where('settled_at', '>', hour_ago)
    .groupBy('delivery_status')
    .select('delivery_status')
    .count('* as settled_count')
  const settled_last_hour = Object.fromEntries(
    [
      DELIVERY_STATUSES.delivered,
      DELIVERY_STATUSES.suppressed_by_hold_down,
      DELIVERY_STATUSES.cancelled_by_pause,
      DELIVERY_STATUSES.abandoned
    ].map((status) => [
      `${status}_last_hour`,
      Number(
        settled.find((row) => row.delivery_status === status)?.settled_count ??
          0
      )
    ])
  )

  const { batch_count } = await db('network_event_email_batches')
    .where('sent_at', '>', hour_ago)
    .count('* as batch_count')
    .first()
  const { account_email_count } = await db('network_event_account_emails')
    .where('sent_at', '>', hour_ago)
    .count('* as account_email_count')
    .first()

  const alarms = []

  const {
    rows: [stale_deliveries]
  } = await db.raw(
    `SELECT count(*)::integer AS stale_count
     FROM network_event_deliveries AS delivery
     ${active_destination_join('delivery')}
       AND delivery.delivery_status = 'pending'
       AND (
         (destination.delivery_channel = 'webhook' AND delivery.next_attempt_at < ?)
         OR (destination.delivery_channel = 'email'
           AND delivery.network_event_email_batch_id IS NULL
           AND delivery.next_attempt_at + make_interval(mins => CASE destination.email_cadence
             WHEN 'each_event' THEN ?::integer WHEN 'hourly_digest' THEN ?::integer ELSE ?::integer END) < ?)
       )`,
    [
      stale_before,
      CADENCE_WAIT_MINUTES.each_event,
      CADENCE_WAIT_MINUTES.hourly_digest,
      CADENCE_WAIT_MINUTES.daily_digest,
      stale_before
    ]
  )
  if (stale_deliveries.stale_count) {
    alarms.push(
      `${stale_deliveries.stale_count} deliveries due over ${STALE_PENDING_MINUTES} minutes ago are still pending`
    )
  }

  const {
    rows: [stale_batches]
  } = await db.raw(
    `SELECT count(*)::integer AS stale_count
     FROM network_event_email_batches AS batch
     ${active_destination_join('batch')}
       AND batch.batch_status = 'pending'
       AND batch.next_attempt_at < ?`,
    [stale_before]
  )
  if (stale_batches.stale_count) {
    alarms.push(
      `${stale_batches.stale_count} alert emails due over ${STALE_PENDING_MINUTES} minutes ago are still pending`
    )
  }

  const { stale_account_email_count } = await db('network_event_account_emails')
    .where({ email_status: 'pending' })
    .where('next_attempt_at', '<', stale_before)
    .count('* as stale_account_email_count')
    .first()
  if (Number(stale_account_email_count)) {
    alarms.push(
      `${stale_account_email_count} account emails due over ${STALE_PENDING_MINUTES} minutes ago are still pending`
    )
  }

  const cursor = await db('network_event_delivery_cursor').first()
  const { maximum_sequence } = await db('network_events')
    .max('network_event_sequence as maximum_sequence')
    .first()
  const behind = await db('network_events')
    .whereIn('network_event_type', PUBLIC_NETWORK_EVENT_TYPES)
    .where('network_event_sequence', '>', cursor.last_network_event_sequence)
    .where(
      'recorded_at',
      '<',
      new Date(now.getTime() - CURSOR_BEHIND_MINUTES * 60 * 1000)
    )
    .first('network_event_sequence')
  if (behind) {
    alarms.push(
      `delivery cursor ${cursor.last_network_event_sequence} is over ${CURSOR_BEHIND_MINUTES} minutes behind the newest public event`
    )
  }
  if (cursor.last_network_event_sequence > (maximum_sequence ?? 0)) {
    alarms.push(
      `delivery cursor ${cursor.last_network_event_sequence} is ahead of the newest event sequence ${maximum_sequence ?? 0}; a restore moved the events back`
    )
  }

  return {
    summary: {
      pending_delivery_count: pending.pending_delivery_count,
      oldest_pending_delivery_age_seconds:
        pending.oldest_pending_delivery_age_seconds,
      ...settled_last_hour,
      email_batches_sent_last_hour: Number(batch_count),
      account_emails_sent_last_hour: Number(account_email_count),
      last_network_event_sequence: cursor.last_network_event_sequence
    },
    alarms
  }
}

export default summarize_network_event_delivery_health
