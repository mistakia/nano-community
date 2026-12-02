import knex from '#db'
import insert_network_events from '#libs-server/network-events/insert-network-events.mjs'
import {
  encrypt_with_keyring,
  generate_subscription_token,
  hash_subscription_token
} from '#libs-server/network-event-subscriptions/network-event-subscription-secrets.mjs'

export const WATCHED_ACCOUNT = `nano_3${'1'.repeat(59)}`
export const OTHER_ACCOUNT = `nano_3${'3'.repeat(59)}`

// Empties every subscription table and the events, and moves the cursor to
// the current maximum so a spec starts from no backlog.
export const reset_network_event_subscriptions = async () => {
  await knex('network_event_subscriptions').del()
  await knex('network_event_account_emails').del()
  await knex('network_event_rejected_email_addresses').del()
  await knex('accepted_community_request_digests').del()
  await knex('network_events').del()
  await knex('network_event_coverage').del()
  const { maximum } = await knex('network_events')
    .max('network_event_sequence as maximum')
    .first()
  await knex('network_event_delivery_cursor').update({
    last_network_event_sequence: maximum ?? 0
  })
}

const sealed_token = () => {
  const token = generate_subscription_token()
  return {
    hash: hash_subscription_token(token),
    encrypted: encrypt_with_keyring(token)
  }
}

// Inserts a subscription and its destinations. A destination is
// { delivery_channel: 'email', email_cadence } or { delivery_channel:
// 'webhook', webhook_url }, plus any column override.
export const insert_test_subscription = async ({
  destinations = [],
  ...overrides
} = {}) => {
  const management_token = sealed_token()
  const unsubscribe_token = sealed_token()
  const [subscription] = await knex('network_event_subscriptions')
    .insert({
      network_event_types: ['representative_offline', 'block_fork_detected'],
      contact_email_address: 'subscriber@example.com',
      management_token_hash: management_token.hash,
      management_token_encrypted: management_token.encrypted,
      unsubscribe_token_hash: unsubscribe_token.hash,
      unsubscribe_token_encrypted: unsubscribe_token.encrypted,
      subscription_status: 'active',
      confirmed_at: new Date(),
      ...overrides
    })
    .returning('*')

  const destination_rows = []
  for (const destination of destinations) {
    const webhook_columns =
      destination.delivery_channel === 'webhook'
        ? {
            webhook_url: 'https://hooks.example.com/nano',
            webhook_signing_secret_encrypted: encrypt_with_keyring(
              `whsec_${Buffer.alloc(32, 7).toString('base64')}`
            )
          }
        : {}
    const [row] = await knex('network_event_subscription_destinations')
      .insert({
        network_event_subscription_id:
          subscription.network_event_subscription_id,
        ...webhook_columns,
        ...destination
      })
      .returning('*')
    destination_rows.push(row)
  }
  return { subscription, destinations: destination_rows }
}

export const offline_began = ({
  began_at,
  representative_account = WATCHED_ACCOUNT,
  evidence = {}
}) => ({
  network_event_type: 'representative_offline',
  network_event_phase: 'began',
  representative_account,
  evidence: { began_at, ...evidence },
  observed_at: began_at
})

export const offline_ended = ({
  began_at,
  ended_at,
  representative_account = WATCHED_ACCOUNT
}) => ({
  network_event_type: 'representative_offline',
  network_event_phase: 'ended',
  representative_account,
  evidence: { began_at, ended_at },
  observed_at: ended_at
})

export const insert_events = (network_events) =>
  insert_network_events({ network_events })

export const load_deliveries = () =>
  knex('network_event_deliveries as delivery')
    .join(
      'network_events as event',
      'event.network_event_id',
      'delivery.network_event_id'
    )
    .join(
      'network_event_subscription_destinations as destination',
      'destination.network_event_subscription_destination_id',
      'delivery.network_event_subscription_destination_id'
    )
    .select(
      'destination.delivery_channel',
      'delivery.*',
      'event.network_event_type',
      'event.network_event_phase'
    )
    .orderBy('event.network_event_sequence')
