/* global describe before beforeEach after afterEach it */
import chai from 'chai'

import config from '#config'
import knex from '#db'
import send_network_event_email, {
  RESEND_EMAILS_URL,
  ResendRefusal,
  create_network_event_email_senders
} from '#libs-server/network-event-subscriptions/send-network-event-email.mjs'
import enqueue_network_event_deliveries from '#libs-server/network-event-subscriptions/enqueue-network-event-deliveries.mjs'
import process_network_event_deliveries from '#libs-server/network-event-subscriptions/process-network-event-deliveries.mjs'
import { hash_email_address } from '#libs-server/network-event-subscriptions/network-event-subscription-secrets.mjs'
import { mochaGlobalSetup } from './global.mjs'
import {
  insert_events,
  insert_test_subscription,
  reset_network_event_subscriptions
} from './utils/network-event-subscription-fixtures.mjs'

const expect = chai.expect

const delivery_config = config.network_event_delivery
const ORIGINAL_KEY = delivery_config.resend_api_key

const json_response = (status, body) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' }
  })

const message = {
  idempotency_key: 'batch-1',
  to: 'subscriber@example.com',
  subject: '[warning] Rep — Offline',
  html: '<p>Offline</p>',
  text: 'Offline',
  headers: { 'List-Unsubscribe': '<https://nano.community/x>' }
}

describe('network event email sending', () => {
  afterEach(() => {
    delivery_config.resend_api_key = ORIGINAL_KEY
  })

  it('sends with the idempotency key and returns the Resend id', async () => {
    delivery_config.resend_api_key = 'resend-test-key'
    const requests = []
    const result = await send_network_event_email({
      ...message,
      tags: { network_event_email_batch_id: 'batch-1' },
      fetch_function: async (url, options) => {
        requests.push({ url, options })
        return json_response(200, { id: 'email-123' })
      }
    })
    expect(result).to.deep.equal({
      outcome: 'delivered',
      resend_email_id: 'email-123'
    })
    expect(requests[0].url).to.equal(RESEND_EMAILS_URL)
    expect(requests[0].options.headers['idempotency-key']).to.equal('batch-1')
    const body = JSON.parse(requests[0].options.body)
    expect(body.to).to.deep.equal(['subscriber@example.com'])
    expect(body.headers).to.deep.equal(message.headers)
    expect(body.tags).to.deep.equal([
      { name: 'network_event_email_batch_id', value: 'batch-1' }
    ])
  })

  it('throws with the provider message on a 422', async () => {
    delivery_config.resend_api_key = 'resend-test-key'
    let error = null
    try {
      await send_network_event_email({
        ...message,
        fetch_function: async () =>
          json_response(422, {
            statusCode: 422,
            name: 'validation_error',
            message: 'Invalid `to` field.'
          })
      })
    } catch (caught) {
      error = caught
    }
    expect(error).to.be.instanceOf(ResendRefusal)
    expect(error.message).to.include('validation_error')
    expect(error.message).to.include('Invalid `to` field.')
  })

  it('reports not configured, sending nothing, without a key', async () => {
    delivery_config.resend_api_key = ''
    let called = false
    const result = await send_network_event_email({
      ...message,
      fetch_function: async () => {
        called = true
      }
    })
    expect(result).to.deep.equal({ outcome: 'not_configured' })
    expect(called).to.equal(false)
  })

  it('treats a reused idempotency key with another body as already sent', async () => {
    delivery_config.resend_api_key = 'resend-test-key'
    const result = await send_network_event_email({
      ...message,
      fetch_function: async () =>
        json_response(409, {
          statusCode: 409,
          name: 'invalid_idempotent_request',
          message: 'Same idempotency key used with a different request payload.'
        })
    })
    expect(result).to.deep.equal({
      outcome: 'delivered',
      resend_email_id: null
    })
  })

  describe('worker senders', () => {
    before(mochaGlobalSetup)
    beforeEach(reset_network_event_subscriptions)
    after(reset_network_event_subscriptions)

    const fork = {
      network_event_type: 'block_fork_detected',
      network_event_phase: 'occurred',
      evidence: { root: 'r', block_hash: 'h' },
      observed_at: 1_800_000_000
    }

    it('resends a retried batch with identical content and key, and stores the Resend id', async () => {
      await insert_test_subscription({
        destinations: [
          { delivery_channel: 'email', email_cadence: 'each_event' }
        ]
      })
      await insert_events([fork])
      const sent = []
      let should_fail = true
      const email_senders = create_network_event_email_senders({
        db: knex,
        send: async (input) => {
          sent.push(input)
          if (should_fail)
            throw new Error('the mail provider refused the message: 500')
          return { outcome: 'delivered', resend_email_id: 'email-456' }
        }
      })
      const senders = {
        send_webhook: async () => ({ outcome: 'delivered' }),
        ...email_senders
      }
      const now = new Date()
      await enqueue_network_event_deliveries({ db: knex, now })
      await process_network_event_deliveries({ db: knex, now, senders })
      should_fail = false
      await process_network_event_deliveries({
        db: knex,
        now: new Date(now.getTime() + 61 * 1000),
        senders
      })
      expect(sent).to.have.length(2)
      expect(sent[1]).to.deep.equal(sent[0])
      const [batch] = await knex('network_event_email_batches')
      expect(sent[0].idempotency_key).to.equal(
        batch.network_event_email_batch_id
      )
      expect(batch.batch_status).to.equal('sent')
      expect(batch.resend_email_id).to.equal('email-456')
      expect(sent[0].tags).to.deep.equal({
        network_event_email_batch_id: batch.network_event_email_batch_id
      })
      expect(sent[0].to).to.equal('subscriber@example.com')
      expect(sent[0].headers['List-Unsubscribe-Post']).to.equal(
        'List-Unsubscribe=One-Click'
      )
    })

    it('skips a rejected address for a batch and a webhook notice, but not a confirmation', async () => {
      const { subscription, destinations } = await insert_test_subscription({
        destinations: [
          { delivery_channel: 'email', email_cadence: 'each_event' }
        ]
      })
      await knex('network_event_rejected_email_addresses').insert({
        email_address_hash: hash_email_address('subscriber@example.com'),
        rejection_event_type: 'email.bounced'
      })
      await insert_events([fork])
      const sent = []
      const senders = {
        send_webhook: async () => ({ outcome: 'delivered' }),
        ...create_network_event_email_senders({
          db: knex,
          send: async (input) => {
            sent.push(input)
            return { outcome: 'delivered', resend_email_id: 'email-789' }
          }
        })
      }
      const now = new Date()
      await enqueue_network_event_deliveries({ db: knex, now })
      await process_network_event_deliveries({ db: knex, now, senders })
      expect(sent).to.have.length(0)
      const destination = await knex('network_event_subscription_destinations')
        .where({
          network_event_subscription_destination_id:
            destinations[0].network_event_subscription_destination_id
        })
        .first()
      expect(destination.destination_status).to.equal(
        'disabled_after_email_rejection'
      )

      const notice = await senders.send_account_email({
        network_event_account_email: {
          network_event_account_email_id: 'notice-1',
          account_email_kind: 'webhook_disabled_notice'
        },
        network_event_subscription: subscription
      })
      expect(notice.outcome).to.equal('permanent_failure')
      expect(sent).to.have.length(0)
    })

    it('leaves the batch pending when no key is configured', async () => {
      delivery_config.resend_api_key = ''
      await insert_test_subscription({
        destinations: [
          { delivery_channel: 'email', email_cadence: 'each_event' }
        ]
      })
      await insert_events([fork])
      const senders = {
        send_webhook: async () => ({ outcome: 'delivered' }),
        ...create_network_event_email_senders({ db: knex })
      }
      const now = new Date()
      await enqueue_network_event_deliveries({ db: knex, now })
      await process_network_event_deliveries({ db: knex, now, senders })
      const [batch] = await knex('network_event_email_batches')
      expect(batch.batch_status).to.equal('pending')
      expect(batch.attempt_count).to.equal(0)
      expect(batch.next_attempt_at.getTime()).to.equal(now.getTime())
    })
  })
})
