/* global describe before beforeEach after it */
import chai from 'chai'

import knex from '#db'
import enqueue_network_event_deliveries from '#libs-server/network-event-subscriptions/enqueue-network-event-deliveries.mjs'
import summarize_network_event_delivery_health from '#libs-server/network-event-subscriptions/summarize-network-event-delivery-health.mjs'
import { mochaGlobalSetup } from './global.mjs'
import {
  insert_events,
  insert_test_subscription,
  offline_began,
  reset_network_event_subscriptions
} from './utils/network-event-subscription-fixtures.mjs'

const expect = chai.expect

const MINUTE_MS = 60 * 1000

const health_at = (now) =>
  summarize_network_event_delivery_health({ db: knex, now })

describe('network event delivery health', () => {
  before(mochaGlobalSetup)
  beforeEach(reset_network_event_subscriptions)
  after(reset_network_event_subscriptions)

  it('raises no alarm with nothing pending and the cursor current', async () => {
    const health = await health_at(new Date())
    expect(health.alarms).to.deep.equal([])
  })

  it('alarms on a webhook delivery due over an hour ago', async () => {
    await insert_test_subscription({
      destinations: [{ delivery_channel: 'webhook' }]
    })
    const began_at = Math.floor(Date.now() / 1000)
    await insert_events([offline_began({ began_at })])
    const now = new Date()
    await enqueue_network_event_deliveries({ db: knex, now })

    const soon = await health_at(new Date(now.getTime() + 30 * MINUTE_MS))
    expect(soon.alarms).to.deep.equal([])
    expect(soon.summary.pending_delivery_count).to.equal(1)

    const later = await health_at(new Date(now.getTime() + 61 * MINUTE_MS))
    expect(later.alarms.join()).to.match(/1 deliveries due over 60 minutes ago/)
  })

  it('gives a daily digest its day before alarming', async () => {
    await insert_test_subscription({
      destinations: [
        { delivery_channel: 'email', email_cadence: 'daily_digest' }
      ]
    })
    await insert_events([
      {
        network_event_type: 'block_fork_detected',
        network_event_phase: 'occurred',
        evidence: { root: 'r', block_hash: 'h' },
        observed_at: Math.floor(Date.now() / 1000)
      }
    ])
    const now = new Date()
    await enqueue_network_event_deliveries({ db: knex, now })
    const within_day = await health_at(
      new Date(now.getTime() + 20 * 60 * MINUTE_MS)
    )
    expect(within_day.alarms).to.deep.equal([])
    const past_day = await health_at(
      new Date(now.getTime() + 26 * 60 * MINUTE_MS)
    )
    expect(past_day.alarms).to.have.length(1)
  })

  it('alarms when the cursor is behind the newest public event', async () => {
    await insert_events([
      offline_began({ began_at: Math.floor(Date.now() / 1000) })
    ])
    const fresh = await health_at(new Date())
    expect(fresh.alarms).to.deep.equal([])
    const late = await health_at(new Date(Date.now() + 16 * MINUTE_MS))
    expect(late.alarms.join()).to.match(/behind the newest public event/)
  })

  it('alarms when the cursor is ahead of the newest sequence', async () => {
    const { maximum } = await knex('network_events')
      .max('network_event_sequence as maximum')
      .first()
    const cursor = await knex('network_event_delivery_cursor').first()
    await knex('network_event_delivery_cursor').update({
      last_network_event_sequence:
        Math.max(maximum ?? 0, cursor.last_network_event_sequence) + 10
    })
    const health = await health_at(new Date())
    expect(health.alarms.join()).to.match(/ahead of the newest event sequence/)
  })
})
