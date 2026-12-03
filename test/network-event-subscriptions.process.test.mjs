/* global describe before beforeEach after it */
import chai from 'chai'

import knex from '#db'
import enqueue_network_event_deliveries from '#libs-server/network-event-subscriptions/enqueue-network-event-deliveries.mjs'
import process_network_event_deliveries, {
  SEND_OUTCOMES,
  SendFailure,
  get_retry_at,
  prune_network_event_subscription_rows
} from '#libs-server/network-event-subscriptions/process-network-event-deliveries.mjs'
import summarize_network_event_delivery_health from '#libs-server/network-event-subscriptions/summarize-network-event-delivery-health.mjs'
import { DELIVERY_RETRY_DELAYS_MINUTES } from '#common/network-event-subscriptions.mjs'
import { hash_email_address } from '#libs-server/network-event-subscriptions/network-event-subscription-secrets.mjs'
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
const HOUR_MS = 60 * MINUTE_MS
const DAY_MS = 24 * HOUR_MS
// 2027-01-05 10:00 UTC, on an hour boundary.
const START_MS = Date.UTC(2027, 0, 5, 10)
const START_SECONDS = START_MS / 1000

const at = (minutes) => new Date(START_MS + minutes * MINUTE_MS)
const seconds_at = (minutes) => START_SECONDS + minutes * 60

// Senders that record each call and answer with the outcome set for them.
const create_senders = ({
  webhook_outcome = SEND_OUTCOMES.delivered,
  email_outcome = SEND_OUTCOMES.delivered
} = {}) => {
  const calls = { webhooks: [], email_batches: [], account_emails: [] }
  return {
    calls,
    senders: {
      send_webhook: async (input) => {
        calls.webhooks.push(input)
        return { outcome: webhook_outcome, response_status_code: 200 }
      },
      send_email_batch: async (input) => {
        calls.email_batches.push(input)
        return { outcome: email_outcome, resend_email_id: 'resend-id' }
      },
      send_account_email: async (input) => {
        calls.account_emails.push(input)
        return { outcome: email_outcome, resend_email_id: 'resend-id' }
      }
    }
  }
}

// One worker cycle at a simulated time.
const run_cycle = async ({ now, senders }) => {
  await enqueue_network_event_deliveries({ db: knex, now })
  return process_network_event_deliveries({ db: knex, now, senders })
}

const phases_sent = (calls) =>
  calls.email_batches.map((batch) =>
    batch.network_events.map(
      (network_event) => network_event.network_event_phase
    )
  )

describe('network event delivery processing', () => {
  before(mochaGlobalSetup)
  beforeEach(reset_network_event_subscriptions)
  after(reset_network_event_subscriptions)

  describe('email hold-down', () => {
    const email_subscription = () =>
      insert_test_subscription({
        destinations: [
          { delivery_channel: 'email', email_cadence: 'each_event' }
        ]
      })

    it('suppresses both rows of a condition that ends 10 minutes in', async () => {
      await email_subscription()
      const { calls, senders } = create_senders()
      await insert_events([offline_began({ began_at: seconds_at(0) })])
      await run_cycle({ now: at(1), senders })
      await insert_events([
        offline_ended({ began_at: seconds_at(0), ended_at: seconds_at(10) })
      ])
      for (const minute of [11, 20, 21, 40]) {
        await run_cycle({ now: at(minute), senders })
      }
      const deliveries = await load_deliveries()
      expect(
        deliveries.map((delivery) => delivery.delivery_status)
      ).to.deep.equal(['suppressed_by_hold_down', 'suppressed_by_hold_down'])
      expect(calls.email_batches).to.have.length(0)
    })

    it('sends began then ended for a condition lasting 30 minutes', async () => {
      await email_subscription()
      const { calls, senders } = create_senders()
      await insert_events([offline_began({ began_at: seconds_at(0) })])
      await run_cycle({ now: at(1), senders })
      await run_cycle({ now: at(20), senders })
      await insert_events([
        offline_ended({ began_at: seconds_at(0), ended_at: seconds_at(30) })
      ])
      await run_cycle({ now: at(31), senders })
      await run_cycle({ now: at(36), senders })
      expect(phases_sent(calls)).to.deep.equal([['began'], ['ended']])
      const deliveries = await load_deliveries()
      expect(
        deliveries.every((delivery) => delivery.delivery_status === 'delivered')
      ).to.equal(true)
    })

    it('still suppresses a 14-minute episode whose ended row arrives 5 minutes late', async () => {
      await email_subscription()
      const { calls, senders } = create_senders()
      await insert_events([offline_began({ began_at: seconds_at(0) })])
      await run_cycle({ now: at(1), senders })
      await insert_events([
        offline_ended({ began_at: seconds_at(0), ended_at: seconds_at(14) })
      ])
      await run_cycle({ now: at(19), senders })
      await run_cycle({ now: at(20), senders })
      await run_cycle({ now: at(40), senders })
      expect(calls.email_batches).to.have.length(0)
      const deliveries = await load_deliveries()
      expect(
        deliveries.map((delivery) => delivery.delivery_status)
      ).to.deep.equal(['suppressed_by_hold_down', 'suppressed_by_hold_down'])
    })
  })

  it('sends a webhook created mid-episode the ended row', async () => {
    const { calls, senders } = create_senders()
    await insert_events([offline_began({ began_at: seconds_at(0) })])
    await run_cycle({ now: at(1), senders })
    await insert_test_subscription({
      destinations: [{ delivery_channel: 'webhook' }]
    })
    await insert_events([
      offline_ended({ began_at: seconds_at(0), ended_at: seconds_at(30) })
    ])
    await run_cycle({ now: at(31), senders })
    expect(
      calls.webhooks.map((call) => call.network_event.network_event_phase)
    ).to.deep.equal(['ended'])
  })

  it('keeps a delivered began row past retention while its condition is open', async () => {
    const { senders } = create_senders()
    await insert_test_subscription({
      destinations: [{ delivery_channel: 'webhook' }]
    })
    await insert_events([offline_began({ began_at: seconds_at(0) })])
    await run_cycle({ now: at(1), senders })
    await prune_network_event_subscription_rows({
      db: knex,
      now: new Date(at(1).getTime() + 91 * DAY_MS)
    })
    expect(
      (await load_deliveries()).map((row) => row.delivery_status)
    ).to.deep.equal(['delivered'])

    await insert_events([
      offline_ended({ began_at: seconds_at(0), ended_at: seconds_at(30) })
    ])
    await run_cycle({ now: new Date(at(2).getTime() + 91 * DAY_MS), senders })
    await prune_network_event_subscription_rows({
      db: knex,
      now: new Date(at(3).getTime() + 182 * DAY_MS)
    })
    expect(await load_deliveries()).to.have.length(0)
  })

  describe('email cadence', () => {
    // Occurrences are due on arrival, so they isolate the cadence.
    const fork = (minute) => ({
      network_event_type: 'block_fork_detected',
      network_event_phase: 'occurred',
      evidence: { root: `root-${minute}`, block_hash: `hash-${minute}` },
      observed_at: seconds_at(minute)
    })

    it('sends each_event at most once per 15 minutes', async () => {
      await insert_test_subscription({
        destinations: [
          { delivery_channel: 'email', email_cadence: 'each_event' }
        ]
      })
      const { calls, senders } = create_senders()
      await insert_events([fork(0)])
      await run_cycle({ now: at(0), senders })
      await insert_events([fork(5)])
      await run_cycle({ now: at(5), senders })
      await insert_events([fork(10)])
      await run_cycle({ now: at(10), senders })
      expect(calls.email_batches).to.have.length(1)
      await run_cycle({ now: at(15.5), senders })
      expect(
        calls.email_batches.map((batch) => batch.network_events.length)
      ).to.deep.equal([1, 2])
    })

    it('batches hourly_digest at the top of the hour', async () => {
      await insert_test_subscription({
        destinations: [
          { delivery_channel: 'email', email_cadence: 'hourly_digest' }
        ]
      })
      const { calls, senders } = create_senders()
      await insert_events([fork(5), fork(30)])
      await run_cycle({ now: at(30), senders })
      await run_cycle({ now: at(59), senders })
      expect(calls.email_batches).to.have.length(0)
      await run_cycle({ now: at(60.25), senders })
      expect(
        calls.email_batches.map((batch) => batch.network_events.length)
      ).to.deep.equal([2])
    })

    it('sends one hourly_digest per hour when a row due before the boundary is enqueued after its digest went', async () => {
      await insert_test_subscription({
        destinations: [
          { delivery_channel: 'email', email_cadence: 'hourly_digest' }
        ]
      })
      const { calls, senders } = create_senders()
      await insert_events([fork(5)])
      await run_cycle({ now: at(5), senders })
      // 11:00:10: the 11:00 digest goes.
      await run_cycle({ now: at(60 + 10 / 60), senders })
      expect(calls.email_batches).to.have.length(1)
      // A began row observed 10:39:50 is due 10:59:50, before the boundary,
      // but is enqueued only at 11:00:30.
      await insert_events([
        offline_began({ began_at: seconds_at(39 + 50 / 60) })
      ])
      await run_cycle({ now: at(60.5), senders })
      await run_cycle({ now: at(119), senders })
      expect(calls.email_batches).to.have.length(1)
      await run_cycle({ now: at(120.25), senders })
      expect(phases_sent(calls)).to.deep.equal([['occurred'], ['began']])
    })

    it('freezes no batch for a digest whose due rows fall after its boundary', async () => {
      await insert_test_subscription({
        destinations: [
          { delivery_channel: 'email', email_cadence: 'hourly_digest' }
        ]
      })
      const { calls, senders } = create_senders()
      // Due on arrival at 11:10, after the 11:00 boundary.
      await insert_events([fork(70)])
      const result = await run_cycle({ now: at(70), senders })
      expect(result.frozen_batch_count).to.equal(0)
      expect(await knex('network_event_email_batches')).to.have.length(0)
      await run_cycle({ now: at(120.25), senders })
      expect(calls.email_batches).to.have.length(1)
    })

    it('batches daily_digest at 14:00 UTC', async () => {
      await insert_test_subscription({
        destinations: [
          { delivery_channel: 'email', email_cadence: 'daily_digest' }
        ]
      })
      const { calls, senders } = create_senders()
      await insert_events([fork(5)])
      await run_cycle({ now: at(5), senders })
      // 13:59 UTC
      await run_cycle({ now: at(239), senders })
      expect(calls.email_batches).to.have.length(0)
      // 14:00:15 UTC
      await run_cycle({ now: at(240.25), senders })
      expect(calls.email_batches).to.have.length(1)
    })
  })

  describe('pausing', () => {
    it('cancels pending rows, the alarm ignores them, and a 24-hour pause resumes on time', async () => {
      const { subscription } = await insert_test_subscription({
        destinations: [{ delivery_channel: 'webhook' }]
      })
      const { calls, senders } = create_senders()
      await insert_events([offline_began({ began_at: seconds_at(0) })])
      await enqueue_network_event_deliveries({ db: knex, now: at(0) })
      await knex('network_event_subscriptions')
        .where({
          network_event_subscription_id:
            subscription.network_event_subscription_id
        })
        .update({ subscription_status: 'paused', pause_ends_at: at(24 * 60) })

      await run_cycle({ now: at(1), senders })
      const [delivery] = await load_deliveries()
      expect(delivery.delivery_status).to.equal('cancelled_by_pause')
      expect(calls.webhooks).to.have.length(0)

      const health = await summarize_network_event_delivery_health({
        db: knex,
        now: at(3 * 60)
      })
      expect(health.alarms).to.deep.equal([])
      expect(health.summary.pending_delivery_count).to.equal(0)

      await run_cycle({ now: at(24 * 60 - 1), senders })
      let row = await knex('network_event_subscriptions').first()
      expect(row.subscription_status).to.equal('paused')
      await run_cycle({ now: at(24 * 60), senders })
      row = await knex('network_event_subscriptions').first()
      expect(row.subscription_status).to.equal('active')
      expect(row.pause_ends_at).to.equal(null)
    })
  })

  it('does not re-claim a leased row before its lease lapses', async () => {
    await insert_test_subscription({
      destinations: [{ delivery_channel: 'webhook' }]
    })
    await insert_events([offline_began({ began_at: seconds_at(0) })])
    await enqueue_network_event_deliveries({ db: knex, now: at(0) })

    // A sender that never returns stands in for a crash mid-send.
    let crashed_calls = 0
    const crashed = {
      send_webhook: () => {
        crashed_calls += 1
        return new Promise(() => {})
      },
      send_email_batch: async () => ({ outcome: SEND_OUTCOMES.delivered }),
      send_account_email: async () => ({ outcome: SEND_OUTCOMES.delivered })
    }
    process_network_event_deliveries({ db: knex, now: at(0), senders: crashed })
    await new Promise((resolve) => setTimeout(resolve, 200))
    expect(crashed_calls).to.equal(1)

    const { calls, senders } = create_senders()
    await process_network_event_deliveries({ db: knex, now: at(1.9), senders })
    expect(calls.webhooks).to.have.length(0)
    await process_network_event_deliveries({ db: knex, now: at(2), senders })
    expect(calls.webhooks).to.have.length(1)
    const [delivery] = await load_deliveries()
    expect(delivery.delivery_status).to.equal('delivered')
    expect(delivery.attempt_count).to.equal(2)
  })

  describe('send pass budget', () => {
    const two_email_subscriptions_with_a_due_batch = async () => {
      for (let index = 0; index < 2; index++) {
        await insert_test_subscription({
          destinations: [
            { delivery_channel: 'email', email_cadence: 'each_event' }
          ]
        })
      }
      await insert_events([
        {
          network_event_type: 'block_fork_detected',
          network_event_phase: 'occurred',
          evidence: { root: 'root-0', block_hash: 'hash-0' },
          observed_at: seconds_at(0)
        }
      ])
      await enqueue_network_event_deliveries({ db: knex, now: at(0) })
    }
    const load_batches = () =>
      knex('network_event_email_batches')
        .select('batch_status', 'attempt_count')
        .orderBy('network_event_email_batch_id')

    it('claims no email past the deadline and leaves it for the next pass', async () => {
      await two_email_subscriptions_with_a_due_batch()
      const { calls, senders } = create_senders()
      await process_network_event_deliveries({
        db: knex,
        now: at(0),
        senders,
        send_pass_budget_ms: 0
      })
      expect(calls.email_batches).to.have.length(0)
      expect(await load_batches()).to.deep.equal([
        { batch_status: 'pending', attempt_count: 0 },
        { batch_status: 'pending', attempt_count: 0 }
      ])
      await process_network_event_deliveries({ db: knex, now: at(0), senders })
      expect(calls.email_batches).to.have.length(2)
    })

    it('sends account emails before alert batches, and records where a batch went', async () => {
      await two_email_subscriptions_with_a_due_batch()
      const { subscription } = await insert_test_subscription({
        destinations: [{ delivery_channel: 'webhook' }]
      })
      await knex('network_event_account_emails').insert({
        account_email_kind: 'subscription_confirmation',
        email_address_hash: hash_email_address('subscriber@example.com'),
        network_event_subscription_id:
          subscription.network_event_subscription_id,
        next_attempt_at: at(0)
      })
      // A slow Resend spends the whole budget on the first send.
      const { calls, senders } = create_senders()
      const slow = (send) => async (input) => {
        await new Promise((resolve) => setTimeout(resolve, 400))
        return send(input)
      }
      await process_network_event_deliveries({
        db: knex,
        now: at(0),
        senders: {
          ...senders,
          send_email_batch: slow(senders.send_email_batch),
          send_account_email: slow(senders.send_account_email)
        },
        send_pass_budget_ms: 200
      })
      expect(calls.account_emails).to.have.length(1)
      expect(calls.email_batches).to.have.length(0)

      // The address hash is on the batch before the send starts.
      const hashes_at_send = []
      await process_network_event_deliveries({
        db: knex,
        now: at(0),
        senders: {
          ...senders,
          send_email_batch: async (input) => {
            const stored = await knex('network_event_email_batches')
              .where({
                network_event_email_batch_id:
                  input.network_event_email_batch.network_event_email_batch_id
              })
              .first()
            hashes_at_send.push(stored.email_address_hash)
            return senders.send_email_batch(input)
          }
        }
      })
      const subscriber_hash = hash_email_address('subscriber@example.com')
      expect(hashes_at_send).to.deep.equal([subscriber_hash, subscriber_hash])
      const sent = await knex('network_event_email_batches').pluck(
        'email_address_hash'
      )
      expect(sent).to.deep.equal([subscriber_hash, subscriber_hash])
    })

    it('skips a batch whose subscription is deleted between claim and send', async () => {
      await two_email_subscriptions_with_a_due_batch()
      // Deletes the claimed batch's subscription right after each claim.
      const db = new Proxy(knex, {
        get(target, property) {
          if (property !== 'raw') return Reflect.get(target, property)
          return (sql, ...rest) => {
            const query = target.raw(sql, ...rest)
            if (!/UPDATE network_event_email_batches AS claimed/.test(sql)) {
              return query
            }
            return query.then(async (result) => {
              for (const row of result.rows) {
                const destination = await target(
                  'network_event_subscription_destinations'
                )
                  .where({
                    network_event_subscription_destination_id:
                      row.network_event_subscription_destination_id
                  })
                  .first()
                await target('network_event_subscriptions')
                  .where({
                    network_event_subscription_id:
                      destination.network_event_subscription_id
                  })
                  .del()
              }
              return result
            })
          }
        }
      })
      const { calls, senders } = create_senders()
      const result = await process_network_event_deliveries({
        db,
        now: at(0),
        senders
      })
      expect(calls.email_batches).to.have.length(0)
      expect(result.attempted_batch_count).to.equal(0)
      expect(await knex('network_event_subscriptions')).to.have.length(0)
    })

    it('stores a thrown error by class and code, keeping only a send failure message', async () => {
      await two_email_subscriptions_with_a_due_batch()
      let call_count = 0
      const { senders } = create_senders()
      await process_network_event_deliveries({
        db: knex,
        now: at(0),
        senders: {
          ...senders,
          send_email_batch: async () => {
            call_count += 1
            if (call_count === 1) {
              throw Object.assign(
                new Error(
                  "select * where contact_email_address = 'subscriber@example.com'"
                ),
                { code: '57P01' }
              )
            }
            throw new SendFailure('the mail provider refused the message')
          }
        }
      })
      const errors = await knex('network_event_email_batches')
        .orderBy('network_event_email_batch_id')
        .pluck('last_attempt_error')
      expect([...errors].sort()).to.deep.equal([
        'internal error: Error 57P01',
        'the mail provider refused the message'
      ])
    })

    it('stops at the first not_configured send without re-claiming it', async () => {
      await two_email_subscriptions_with_a_due_batch()
      const { calls, senders } = create_senders({
        email_outcome: SEND_OUTCOMES.not_configured
      })
      await process_network_event_deliveries({ db: knex, now: at(0), senders })
      expect(calls.email_batches).to.have.length(1)
      expect(await load_batches()).to.deep.equal([
        { batch_status: 'pending', attempt_count: 0 },
        { batch_status: 'pending', attempt_count: 0 }
      ])
    })
  })

  it('retries on the schedule in the constants, then abandons', async () => {
    await insert_test_subscription({
      destinations: [{ delivery_channel: 'webhook' }]
    })
    await insert_events([offline_began({ began_at: seconds_at(0) })])
    await enqueue_network_event_deliveries({ db: knex, now: at(0) })
    const { calls, senders } = create_senders({
      webhook_outcome: SEND_OUTCOMES.failed
    })

    let now = at(0)
    for (const delay_minutes of DELIVERY_RETRY_DELAYS_MINUTES) {
      await process_network_event_deliveries({ db: knex, now, senders })
      const [delivery] = await load_deliveries()
      expect(delivery.delivery_status).to.equal('pending')
      expect(delivery.next_attempt_at.getTime() - now.getTime()).to.equal(
        delay_minutes * MINUTE_MS
      )
      now = delivery.next_attempt_at
    }
    await process_network_event_deliveries({ db: knex, now, senders })
    const [delivery] = await load_deliveries()
    expect(delivery.delivery_status).to.equal('abandoned')
    expect(calls.webhooks).to.have.length(
      DELIVERY_RETRY_DELAYS_MINUTES.length + 1
    )
    expect(
      get_retry_at({
        now,
        attempt_count: DELIVERY_RETRY_DELAYS_MINUTES.length + 1
      })
    ).to.equal(null)
  })

  it('disables a webhook failing for 3 days and queues the notice', async () => {
    const { destinations } = await insert_test_subscription({
      destinations: [{ delivery_channel: 'webhook' }]
    })
    const destination_id =
      destinations[0].network_event_subscription_destination_id
    await knex('network_event_subscription_destinations')
      .where({ network_event_subscription_destination_id: destination_id })
      .update({ consecutive_failure_began_at: at(0) })
    const { senders } = create_senders()

    await process_network_event_deliveries({
      db: knex,
      now: new Date(START_MS + 3 * DAY_MS - MINUTE_MS),
      senders: {
        ...senders,
        send_account_email: async () => ({
          outcome: SEND_OUTCOMES.not_configured
        })
      }
    })
    let destination = await knex(
      'network_event_subscription_destinations'
    ).first()
    expect(destination.destination_status).to.equal('active')

    await process_network_event_deliveries({
      db: knex,
      now: new Date(START_MS + 3 * DAY_MS),
      senders: {
        ...senders,
        send_account_email: async () => ({
          outcome: SEND_OUTCOMES.not_configured
        })
      }
    })
    destination = await knex('network_event_subscription_destinations').first()
    expect(destination.destination_status).to.equal('disabled_after_failures')
    const notices = await knex('network_event_account_emails')
    expect(
      notices.map((notice) => [notice.account_email_kind, notice.email_status])
    ).to.deep.equal([['webhook_disabled_notice', 'pending']])
  })

  it('never disables a webhook for failures that ran on into a pause', async () => {
    const { subscription, destinations } = await insert_test_subscription({
      subscription_status: 'paused',
      destinations: [{ delivery_channel: 'webhook' }]
    })
    await knex('network_event_subscription_destinations')
      .where({
        network_event_subscription_destination_id:
          destinations[0].network_event_subscription_destination_id
      })
      .update({ consecutive_failure_began_at: at(0) })
    const { senders } = create_senders()

    await process_network_event_deliveries({
      db: knex,
      now: new Date(START_MS + 3 * DAY_MS + MINUTE_MS),
      senders
    })
    let destination = await knex(
      'network_event_subscription_destinations'
    ).first()
    expect(destination.destination_status).to.equal('active')
    expect(destination.consecutive_failure_began_at).to.equal(null)

    // Resumed after the pause, it is tried again before any disable.
    await knex('network_event_subscriptions')
      .where({
        network_event_subscription_id:
          subscription.network_event_subscription_id
      })
      .update({ subscription_status: 'active' })
    await process_network_event_deliveries({
      db: knex,
      now: new Date(START_MS + 3 * DAY_MS + 2 * MINUTE_MS),
      senders
    })
    destination = await knex('network_event_subscription_destinations').first()
    expect(destination.destination_status).to.equal('active')
    expect(await knex('network_event_account_emails')).to.have.length(0)
  })

  it('deletes an unconfirmed subscription at 24 hours', async () => {
    await insert_test_subscription({
      subscription_status: 'pending_confirmation',
      confirmed_at: null,
      confirmation_token_hash: 'confirmation-hash',
      confirmation_token_encrypted: 'test_key_1:x',
      confirmation_expires_at: at(24 * 60),
      destinations: [{ delivery_channel: 'email', email_cadence: 'each_event' }]
    })
    const { senders } = create_senders()
    await process_network_event_deliveries({
      db: knex,
      now: at(24 * 60 - 1),
      senders
    })
    expect(await knex('network_event_subscriptions')).to.have.length(1)
    await process_network_event_deliveries({
      db: knex,
      now: at(24 * 60),
      senders
    })
    expect(await knex('network_event_subscriptions')).to.have.length(0)
    expect(
      await knex('network_event_subscription_destinations')
    ).to.have.length(0)
  })
})
