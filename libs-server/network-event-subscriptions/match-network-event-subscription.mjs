import {
  NETWORK_EVENT_PHASES,
  is_public_network_event_type
} from '#common/network-event-types.mjs'
import {
  DESTINATION_STATUSES,
  SUBSCRIPTION_STATUSES
} from '#common/network-event-subscriptions.mjs'

// The filter half, shared by the worker and the estimate. An event with no
// representative_account (a network-wide type) passes a representative
// filter. A first_observation began row is not news and never matches; its
// ended row still can, so a webhook consumer can close the condition.
export const match_network_event_filters = ({
  representative_accounts,
  network_event_types,
  include_condition_ended_events,
  network_event
}) => {
  if (!is_public_network_event_type(network_event.network_event_type)) {
    return false
  }
  if (!network_event_types.includes(network_event.network_event_type)) {
    return false
  }
  if (
    representative_accounts &&
    network_event.representative_account &&
    !representative_accounts.includes(network_event.representative_account)
  ) {
    return false
  }
  if (
    network_event.network_event_phase === NETWORK_EVENT_PHASES.ended &&
    !include_condition_ended_events
  ) {
    return false
  }
  if (
    network_event.network_event_phase === NETWORK_EVENT_PHASES.began &&
    network_event.evidence?.first_observation === true
  ) {
    return false
  }
  return true
}

// Only an active destination of an active subscription matches.
const match_network_event_subscription = ({
  network_event_subscription,
  network_event_subscription_destination,
  network_event
}) =>
  network_event_subscription.subscription_status ===
    SUBSCRIPTION_STATUSES.active &&
  network_event_subscription_destination.destination_status ===
    DESTINATION_STATUSES.active &&
  match_network_event_filters({ ...network_event_subscription, network_event })

export default match_network_event_subscription
