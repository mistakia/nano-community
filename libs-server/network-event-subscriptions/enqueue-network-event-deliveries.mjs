import select_public_network_events from '#libs-server/network-events/select-public-network-events.mjs'
import match_network_event_subscription from './match-network-event-subscription.mjs'

import { NETWORK_EVENT_PHASES } from '#common/network-event-types.mjs'
import {
  DELIVERY_CHANNELS,
  DESTINATION_STATUSES,
  EMAIL_DETECTOR_LAG_MINUTES,
  EMAIL_HOLD_DOWN_MINUTES,
  SUBSCRIPTION_STATUSES
} from '#common/network-event-subscriptions.mjs'

const MINUTE_MS = 60 * 1000
const DEFAULT_BATCH_SIZE = 500
const INSERT_CHUNK_SIZE = 1000

// When an email delivery is first due. A began row waits out the hold-down
// plus the detector-lag margin, so a short condition can be suppressed. An
// ended row is due no earlier than its began row, so the pair is decided
// before the ended row is processed. Every other delivery is due on arrival.
export const get_email_first_due_at = ({
  network_event,
  began_observed_at,
  now
}) => {
  const decision_delay_ms =
    (EMAIL_HOLD_DOWN_MINUTES + EMAIL_DETECTOR_LAG_MINUTES) * MINUTE_MS
  if (network_event.network_event_phase === NETWORK_EVENT_PHASES.began) {
    return new Date(network_event.observed_at * 1000 + decision_delay_ms)
  }
  if (
    network_event.network_event_phase === NETWORK_EVENT_PHASES.ended &&
    began_observed_at !== null
  ) {
    const began_due_ms = began_observed_at * 1000 + decision_delay_ms
    return new Date(Math.max(now.getTime(), began_due_ms))
  }
  return now
}

const load_active_destinations = (trx) =>
  trx('network_event_subscription_destinations as destination')
    .join(
      'network_event_subscriptions as subscription',
      'subscription.network_event_subscription_id',
      'destination.network_event_subscription_id'
    )
    .where('subscription.subscription_status', SUBSCRIPTION_STATUSES.active)
    .where('destination.destination_status', DESTINATION_STATUSES.active)
    .select(
      'destination.network_event_subscription_destination_id',
      'destination.delivery_channel',
      'destination.destination_status',
      'subscription.subscription_status',
      'subscription.representative_accounts',
      'subscription.network_event_types',
      'subscription.include_condition_ended_events'
    )

// observed_at of the began rows the given ended rows close, by condition id.
const load_began_observed_at = async ({ trx, network_events }) => {
  const condition_ids = [
    ...new Set(
      network_events
        .filter(
          (network_event) =>
            network_event.network_event_phase === NETWORK_EVENT_PHASES.ended &&
            network_event.network_event_condition_id
        )
        .map((network_event) => network_event.network_event_condition_id)
    )
  ]
  if (!condition_ids.length) return new Map()
  const began_events = await select_public_network_events(trx).whereIn(
    'network_event_id',
    condition_ids
  )
  return new Map(
    began_events.map((began) => [began.network_event_id, began.observed_at])
  )
}

// Reads public events after the cursor, writes one delivery per matching
// active destination and advances the cursor, all in one transaction: a crash
// or a database outage resumes with no loss and no duplicate. The cursor row
// lock serialises a deploy-restart overlap. Returns how many events it read,
// so the caller repeats while a full batch came back.
const enqueue_network_event_deliveries = async ({
  db,
  now = new Date(),
  batch_size = DEFAULT_BATCH_SIZE
}) =>
  db.transaction(async (trx) => {
    const cursor = await trx('network_event_delivery_cursor')
      .forUpdate()
      .first()
    const network_events = await select_public_network_events(trx)
      .where('network_event_sequence', '>', cursor.last_network_event_sequence)
      .orderBy('network_event_sequence', 'asc')
      .limit(batch_size)
    if (!network_events.length) {
      return { network_event_count: 0, delivery_count: 0 }
    }

    const destinations = await load_active_destinations(trx)
    const began_observed_at_by_condition = await load_began_observed_at({
      trx,
      network_events
    })

    const deliveries = []
    for (const network_event of network_events) {
      for (const destination of destinations) {
        if (
          !match_network_event_subscription({
            network_event_subscription: destination,
            network_event_subscription_destination: destination,
            network_event
          })
        ) {
          continue
        }
        const next_attempt_at =
          destination.delivery_channel === DELIVERY_CHANNELS.email
            ? get_email_first_due_at({
                network_event,
                began_observed_at:
                  began_observed_at_by_condition.get(
                    network_event.network_event_condition_id
                  ) ?? null,
                now
              })
            : now
        deliveries.push({
          network_event_subscription_destination_id:
            destination.network_event_subscription_destination_id,
          network_event_id: network_event.network_event_id,
          next_attempt_at,
          created_at: now
        })
      }
    }

    let delivery_count = 0
    for (let index = 0; index < deliveries.length; index += INSERT_CHUNK_SIZE) {
      const inserted = await trx('network_event_deliveries')
        .insert(deliveries.slice(index, index + INSERT_CHUNK_SIZE))
        .onConflict([
          'network_event_subscription_destination_id',
          'network_event_id'
        ])
        .ignore()
        .returning('network_event_delivery_id')
      delivery_count += inserted.length
    }

    const last_network_event_sequence =
      network_events[network_events.length - 1].network_event_sequence
    await trx('network_event_delivery_cursor').update({
      last_network_event_sequence,
      updated_at: now
    })

    return {
      network_event_count: network_events.length,
      delivery_count,
      last_network_event_sequence
    }
  })

export default enqueue_network_event_deliveries
