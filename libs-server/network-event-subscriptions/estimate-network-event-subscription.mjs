import select_public_network_events from '#libs-server/network-events/select-public-network-events.mjs'
import { match_network_event_filters } from './match-network-event-subscription.mjs'

export const ESTIMATE_WINDOW_DAYS = 30

// How many alerts a filter set would have produced over the last 30 days,
// run through the worker's own matcher. Public events only, so an
// operator-only type cannot be counted. network_events is the 30-day window,
// passed in so a caller can cache it across filter sets.
export const load_estimate_network_events = ({ db, now = new Date() }) =>
  select_public_network_events(db).where(
    'network_events.observed_at',
    '>=',
    new Date(now.getTime() - ESTIMATE_WINDOW_DAYS * 24 * 60 * 60 * 1000)
  )

const estimate_network_event_subscription = ({ filters, network_events }) => {
  const alert_count = network_events.filter((network_event) =>
    match_network_event_filters({ ...filters, network_event })
  ).length
  return {
    alert_count,
    alerts_per_week:
      Math.round(((alert_count * 7) / ESTIMATE_WINDOW_DAYS) * 10) / 10
  }
}

export default estimate_network_event_subscription
