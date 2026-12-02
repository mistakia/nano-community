// Constants for network event subscriptions, shared by the delivery worker,
// the subscription routes and the client form. Like the type registry it is
// read by the client, so it takes no node-only imports.

export const MAX_REPRESENTATIVE_ACCOUNTS_PER_SUBSCRIPTION = 25
export const MAX_WEBHOOK_DESTINATIONS_PER_SUBSCRIPTION = 3
export const MAX_SUBSCRIPTIONS_PER_CONTACT_EMAIL_ADDRESS = 5
export const MAX_SUBSCRIPTIONS_PER_OWNER_ACCOUNT = 20
export const MAX_SUBSCRIPTIONS_PER_VISITOR_PER_DAY = 20
export const MAX_ACCOUNT_EMAILS_PER_ADDRESS_PER_DAY = 3

export const DELIVERY_CHANNELS = {
  email: 'email',
  webhook: 'webhook'
}

export const EMAIL_CADENCES = {
  each_event: 'each_event',
  hourly_digest: 'hourly_digest',
  daily_digest: 'daily_digest'
}

export const SUBSCRIPTION_STATUSES = {
  pending_confirmation: 'pending_confirmation',
  active: 'active',
  paused: 'paused'
}

export const DESTINATION_STATUSES = {
  active: 'active',
  paused: 'paused',
  disabled_after_failures: 'disabled_after_failures',
  disabled_after_email_rejection: 'disabled_after_email_rejection'
}

export const DELIVERY_STATUSES = {
  pending: 'pending',
  delivered: 'delivered',
  suppressed_by_hold_down: 'suppressed_by_hold_down',
  cancelled_by_pause: 'cancelled_by_pause',
  abandoned: 'abandoned'
}

export const ACCOUNT_EMAIL_KINDS = {
  subscription_confirmation: 'subscription_confirmation',
  contact_email_change_confirmation: 'contact_email_change_confirmation',
  manage_link_recovery: 'manage_link_recovery',
  webhook_created: 'webhook_created',
  webhook_disabled_notice: 'webhook_disabled_notice'
}

// Email hold-down: a condition that ends within this long of beginning sends
// nothing. The detector-lag margin gives a late ended row time to arrive, so
// a began row is decided at began.observed_at plus both.
export const EMAIL_HOLD_DOWN_MINUTES = 15
export const EMAIL_DETECTOR_LAG_MINUTES = 5

// each_event sends at most one email per this many minutes per destination.
export const EACH_EVENT_EMAIL_INTERVAL_MINUTES = 15
// The daily digest goes out at this UTC hour; the hourly digest at the top of
// each hour.
export const DAILY_DIGEST_UTC_HOUR = 14

// After each failed attempt the next waits this long; one more failure after
// the last delay abandons the row. Shared by webhooks and emails.
export const DELIVERY_RETRY_DELAYS_MINUTES = [1, 5, 30, 120, 360, 720, 1440]

// A webhook failing with no success for this long is disabled.
export const WEBHOOK_DISABLE_AFTER_FAILURE_DAYS = 3

// A claimed row's next_attempt_at moves this far out, so a crash mid-send
// leaves it to be claimed again once the lease lapses.
export const DELIVERY_CLAIM_LEASE_MINUTES = 2

export const CONFIRMATION_EXPIRY_HOURS = 24
export const TIMED_PAUSE_HOURS = 24
export const WEBHOOK_SECRET_ROTATION_OVERLAP_HOURS = 24
