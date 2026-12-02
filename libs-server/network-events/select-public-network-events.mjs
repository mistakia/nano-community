import { epoch_seconds_sql } from '#libs-server/epoch-seconds.mjs'

import { PUBLIC_NETWORK_EVENT_TYPES } from '#common/network-event-types.mjs'

export const NETWORK_EVENT_COLUMNS = [
  'network_event_sequence',
  'network_event_id',
  'network_event_condition_id',
  'network_event_type',
  'network_event_phase',
  'severity',
  'representative_account',
  'peer_address',
  'node_id',
  'evidence'
]

// The one read of network_events for anything public: the routes, the feeds
// and the subscription delivery worker. Only public types are ever selected,
// so an operator-only event cannot reach a page, a feed or a subscriber. The
// response keeps epoch-seconds observed_at and recorded_at. Columns are
// qualified so a caller can join.
const select_public_network_events = (db) =>
  db('network_events')
    .select(NETWORK_EVENT_COLUMNS.map((column) => `network_events.${column}`))
    .select(
      db.raw(epoch_seconds_sql('network_events.observed_at', 'observed_at')),
      db.raw(epoch_seconds_sql('network_events.recorded_at', 'recorded_at'))
    )
    .whereIn('network_events.network_event_type', PUBLIC_NETWORK_EVENT_TYPES)

export default select_public_network_events
