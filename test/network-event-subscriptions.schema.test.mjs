/* global describe before after it */
import chai from 'chai'

import knex from '#db'
import insert_network_events from '#libs-server/network-events/insert-network-events.mjs'
import { mochaGlobalSetup } from './global.mjs'

const expect = chai.expect

const REPRESENTATIVE_ACCOUNT = `nano_3${'2'.repeat(59)}`

const SUBSCRIPTION_TABLES = [
  'network_event_subscriptions',
  'network_event_subscription_destinations',
  'network_event_email_batches',
  'network_event_account_emails',
  'network_event_rejected_email_addresses',
  'network_event_deliveries',
  'network_event_delivery_cursor',
  'accepted_community_request_digests'
]

const subscription_row = (overrides = {}) => ({
  network_event_types: ['representative_offline'],
  contact_email_address: 'someone@example.com',
  management_token_hash: `management-${Math.random()}`,
  management_token_encrypted: 'k1:x',
  unsubscribe_token_hash: `unsubscribe-${Math.random()}`,
  unsubscribe_token_encrypted: 'k1:x',
  subscription_status: 'active',
  ...overrides
})

const insert_subscription = async (overrides) => {
  const [row] = await knex('network_event_subscriptions')
    .insert(subscription_row(overrides))
    .returning('*')
  return row.network_event_subscription_id
}

describe('network event subscriptions schema', () => {
  before(async () => {
    await mochaGlobalSetup()
  })

  after(async () => {
    await knex('network_event_subscriptions').del()
    await knex('network_events')
      .where({ representative_account: REPRESENTATIVE_ACCOUNT })
      .del()
  })

  it('never moves the delivery cursor when the schema is re-applied', async () => {
    const before_cursor = await knex('network_event_delivery_cursor').first()
    await insert_network_events({
      network_events: [
        {
          network_event_type: 'representative_cemented_behind',
          network_event_phase: 'began',
          representative_account: REPRESENTATIVE_ACCOUNT,
          evidence: { began_at: 2000, cemented_behind: [1500, 1600] },
          observed_at: 2000
        }
      ]
    })
    const { maximum } = await knex('network_events')
      .max('network_event_sequence as maximum')
      .first()
    expect(Number(maximum)).to.be.above(
      Number(before_cursor.last_network_event_sequence)
    )

    await mochaGlobalSetup()

    const cursor_rows = await knex('network_event_delivery_cursor')
    expect(cursor_rows).to.have.length(1)
    expect(cursor_rows[0].last_network_event_sequence).to.equal(
      before_cursor.last_network_event_sequence
    )
  })

  it('grants the reader role nothing on the subscription tables', async () => {
    for (const table_name of SUBSCRIPTION_TABLES) {
      const { rows } = await knex.raw(
        "SELECT has_table_privilege('nano_production_reader', ?, 'SELECT') AS can_read",
        [`public.${table_name}`]
      )
      expect(rows[0].can_read, table_name).to.equal(false)
    }
  })

  it('requires a contact email unless an owner account is set', async () => {
    let error = null
    try {
      await insert_subscription({ contact_email_address: null })
    } catch (caught) {
      error = caught
    }
    expect(error?.message).to.match(/check constraint/)

    const subscription_id = await insert_subscription({
      contact_email_address: null,
      owner_account: REPRESENTATIVE_ACCOUNT
    })
    expect(subscription_id).to.be.a('string')
  })

  it('refuses more than 25 representatives and an empty type list', async () => {
    for (const overrides of [
      {
        representative_accounts: Array(26).fill(REPRESENTATIVE_ACCOUNT)
      },
      { network_event_types: [] }
    ]) {
      let error = null
      try {
        await insert_subscription(overrides)
      } catch (caught) {
        error = caught
      }
      expect(error?.message).to.match(/check constraint/)
    }
  })

  it('allows one email destination and refuses channel-crossed columns', async () => {
    const subscription_id = await insert_subscription()
    const email_destination = {
      network_event_subscription_id: subscription_id,
      delivery_channel: 'email',
      email_cadence: 'each_event'
    }
    await knex('network_event_subscription_destinations').insert(
      email_destination
    )

    const refusals = [
      email_destination,
      { ...email_destination, webhook_url: 'https://example.com/hook' },
      {
        network_event_subscription_id: subscription_id,
        delivery_channel: 'webhook',
        webhook_url: 'https://example.com/hook',
        webhook_signing_secret_encrypted: 'k1:x',
        email_cadence: 'hourly_digest'
      },
      {
        network_event_subscription_id: subscription_id,
        delivery_channel: 'webhook',
        webhook_url: 'https://example.com/hook',
        webhook_signing_secret_encrypted: 'k1:x',
        destination_status: 'disabled_after_email_rejection'
      }
    ]
    for (const row of refusals) {
      let error = null
      try {
        await knex('network_event_subscription_destinations').insert(row)
      } catch (caught) {
        error = caught
      }
      expect(error?.message).to.match(/constraint/)
    }
  })

  it('cascades a subscription delete to its destinations', async () => {
    const subscription_id = await insert_subscription()
    await knex('network_event_subscription_destinations').insert({
      network_event_subscription_id: subscription_id,
      delivery_channel: 'webhook',
      webhook_url: 'https://example.com/hook',
      webhook_signing_secret_encrypted: 'k1:x'
    })
    await knex('network_event_subscriptions')
      .where({ network_event_subscription_id: subscription_id })
      .del()
    const destinations = await knex(
      'network_event_subscription_destinations'
    ).where({ network_event_subscription_id: subscription_id })
    expect(destinations).to.have.length(0)
  })
})
