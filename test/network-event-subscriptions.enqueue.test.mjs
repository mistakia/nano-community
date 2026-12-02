/* global describe before beforeEach after it */
import chai from 'chai'

import knex from '#db'
import enqueue_network_event_deliveries from '#libs-server/network-event-subscriptions/enqueue-network-event-deliveries.mjs'
import { mochaGlobalSetup } from './global.mjs'
import {
  insert_events,
  insert_test_subscription,
  load_deliveries,
  offline_began,
  offline_ended,
  reset_network_event_subscriptions
} from './utils/network-event-subscription-fixtures.mjs'

const expect = chai.expect

const MINUTE_MS = 60 * 1000
const BEGAN_AT = 1_800_000_000

const enqueue = (now = new Date()) =>
  enqueue_network_event_deliveries({ db: knex, now })

describe('network event delivery enqueue', () => {
  before(mochaGlobalSetup)
  beforeEach(reset_network_event_subscriptions)
  after(reset_network_event_subscriptions)

  it('writes no delivery for an operator-only event', async () => {
    await insert_test_subscription({
      network_event_types: ['representative_offline'],
      destinations: [{ delivery_channel: 'webhook' }]
    })
    await insert_events([
      {
        network_event_type: 'representative_rpc_control_enabled',
        network_event_phase: 'began',
        representative_account: `nano_3${'1'.repeat(59)}`,
        evidence: { began_at: BEGAN_AT },
        observed_at: BEGAN_AT
      }
    ])
    const result = await enqueue()
    expect(result.network_event_count).to.equal(0)
    expect(await load_deliveries()).to.have.length(0)
  })

  it('writes one row per destination: email and two webhooks', async () => {
    await insert_test_subscription({
      destinations: [
        { delivery_channel: 'email', email_cadence: 'each_event' },
        { delivery_channel: 'webhook' },
        { delivery_channel: 'webhook' }
      ]
    })
    await insert_events([offline_began({ began_at: BEGAN_AT })])
    const result = await enqueue()
    expect(result.delivery_count).to.equal(3)
    expect(await load_deliveries()).to.have.length(3)
  })

  it('skips paused, pending and disabled subscriptions and destinations', async () => {
    await insert_test_subscription({
      subscription_status: 'paused',
      destinations: [{ delivery_channel: 'webhook' }]
    })
    await insert_test_subscription({
      destinations: [
        {
          delivery_channel: 'webhook',
          destination_status: 'disabled_after_failures'
        }
      ]
    })
    await insert_events([offline_began({ began_at: BEGAN_AT })])
    await enqueue()
    expect(await load_deliveries()).to.have.length(0)
  })

  it('is idempotent when re-run over the same events', async () => {
    await insert_test_subscription({
      destinations: [{ delivery_channel: 'webhook' }]
    })
    await insert_events([offline_began({ began_at: BEGAN_AT })])
    await enqueue()
    const cursor = await knex('network_event_delivery_cursor').first()

    // Rewind the cursor, as a crash after commit but before the caller saw
    // the result would replay the same window.
    await knex('network_event_delivery_cursor').update({
      last_network_event_sequence: cursor.last_network_event_sequence - 1
    })
    const replay = await enqueue()
    expect(replay.network_event_count).to.equal(1)
    expect(replay.delivery_count).to.equal(0)
    expect(await load_deliveries()).to.have.length(1)
  })

  it('leaves the cursor and deliveries unchanged when the batch fails', async () => {
    await insert_test_subscription({
      destinations: [{ delivery_channel: 'webhook' }]
    })
    await insert_events([offline_began({ began_at: BEGAN_AT })])
    const before_cursor = await knex('network_event_delivery_cursor').first()

    await knex.raw(`
      CREATE OR REPLACE FUNCTION pg_temp.refuse_cursor_update() RETURNS trigger
        LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'forced enqueue failure'; END $$;
      CREATE TRIGGER refuse_cursor_update BEFORE UPDATE ON network_event_delivery_cursor
        FOR EACH ROW EXECUTE FUNCTION pg_temp.refuse_cursor_update();
    `)
    let error = null
    try {
      await enqueue()
    } catch (caught) {
      error = caught
    } finally {
      await knex.raw(
        'DROP TRIGGER refuse_cursor_update ON network_event_delivery_cursor'
      )
    }
    expect(error?.message).to.match(/forced enqueue failure/)
    expect(await load_deliveries()).to.have.length(0)
    const after_cursor = await knex('network_event_delivery_cursor').first()
    expect(after_cursor.last_network_event_sequence).to.equal(
      before_cursor.last_network_event_sequence
    )

    await enqueue()
    expect(await load_deliveries()).to.have.length(1)
  })

  it('makes an email ended row due no earlier than its began row', async () => {
    await insert_test_subscription({
      destinations: [
        { delivery_channel: 'email', email_cadence: 'each_event' },
        { delivery_channel: 'webhook' }
      ]
    })
    const began_at = Math.floor(Date.now() / 1000)
    await insert_events([offline_began({ began_at })])
    const began_arrived = new Date(began_at * 1000 + MINUTE_MS)
    await enqueue(began_arrived)

    // Ends 3 minutes in and arrives at once, before the began row is due.
    const ended_at = began_at + 180
    await insert_events([offline_ended({ began_at, ended_at })])
    const ended_arrived = new Date(ended_at * 1000 + MINUTE_MS)
    await enqueue(ended_arrived)

    const deliveries = await load_deliveries()
    const find = (delivery_channel, network_event_phase) =>
      deliveries.find(
        (delivery) =>
          delivery.delivery_channel === delivery_channel &&
          delivery.network_event_phase === network_event_phase
      )
    const email_began = find('email', 'began')
    const email_ended = find('email', 'ended')
    const webhook_began = find('webhook', 'began')
    const webhook_ended = find('webhook', 'ended')
    expect(email_began.next_attempt_at.getTime()).to.equal(
      began_at * 1000 + 20 * MINUTE_MS
    )
    expect(email_ended.next_attempt_at.getTime()).to.be.at.least(
      email_began.next_attempt_at.getTime()
    )
    expect(webhook_began.next_attempt_at.getTime()).to.equal(
      began_arrived.getTime()
    )
    expect(webhook_ended.next_attempt_at.getTime()).to.equal(
      ended_arrived.getTime()
    )
  })
})
