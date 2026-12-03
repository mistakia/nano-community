/* global describe before beforeEach after it */
import chai from 'chai'
import chaiHTTP from 'chai-http'

import server from '#api/server.mjs'
import config from '#config'
import knex from '#db'
import {
  generate_webhook_signing_secret,
  sign_standard_webhook
} from '#libs-server/network-event-subscriptions/sign-standard-webhook.mjs'
import { hash_email_address } from '#libs-server/network-event-subscriptions/network-event-subscription-secrets.mjs'
import { mochaGlobalSetup } from './global.mjs'
import {
  insert_test_subscription,
  reset_network_event_subscriptions
} from './utils/network-event-subscription-fixtures.mjs'

chai.use(chaiHTTP)
const expect = chai.expect

const PATH = '/api/network/subscriptions/email-events'

describe('API /network/subscriptions/email-events', () => {
  const delivery_config = config.network_event_delivery
  const original_secret = delivery_config.resend_webhook_signing_secret
  const secret = generate_webhook_signing_secret()

  const post_event = (event, { signing_secret = secret } = {}) => {
    const payload = JSON.stringify(event)
    const signed = sign_standard_webhook({
      secrets: [signing_secret],
      message_id: 'msg_1',
      timestamp_seconds: Math.floor(Date.now() / 1000),
      payload
    })
    return chai
      .request(server)
      .post(PATH)
      .set('content-type', 'application/json')
      .set('svix-id', signed['webhook-id'])
      .set('svix-timestamp', signed['webhook-timestamp'])
      .set('svix-signature', signed['webhook-signature'])
      .send(payload)
  }

  let destination_id
  const insert_sent_batch = async () => {
    const { destinations } = await insert_test_subscription({
      destinations: [{ delivery_channel: 'email', email_cadence: 'each_event' }]
    })
    destination_id = destinations[0].network_event_subscription_destination_id
    await knex('network_event_email_batches').insert({
      network_event_subscription_destination_id: destination_id,
      batch_status: 'sent',
      sent_at: new Date(),
      next_attempt_at: new Date(),
      resend_email_id: 'email-known',
      email_address_hash: hash_email_address('subscriber@example.com')
    })
  }
  const destination_status = async () =>
    (
      await knex('network_event_subscription_destinations')
        .where({ network_event_subscription_destination_id: destination_id })
        .first()
    ).destination_status

  before(async () => {
    await mochaGlobalSetup()
    delivery_config.resend_webhook_signing_secret = secret
  })
  beforeEach(async () => {
    await reset_network_event_subscriptions()
    await insert_sent_batch()
  })
  after(async () => {
    delivery_config.resend_webhook_signing_secret = original_secret
    await reset_network_event_subscriptions()
  })

  it('disables the email destination on a permanent bounce', async () => {
    const res = await post_event({
      type: 'email.bounced',
      data: { email_id: 'email-known', bounce: { type: 'Permanent' } }
    })
    expect(res).to.have.status(200)
    expect(res.body.is_applied).to.equal(true)
    expect(await destination_status()).to.equal(
      'disabled_after_email_rejection'
    )
  })

  it('disables it on a complaint and ignores a temporary bounce', async () => {
    const temporary = await post_event({
      type: 'email.bounced',
      data: { email_id: 'email-known', bounce: { type: 'Temporary' } }
    })
    expect(temporary.body.is_applied).to.equal(false)
    expect(await destination_status()).to.equal('active')
    await post_event({
      type: 'email.complained',
      data: { email_id: 'email-known' }
    })
    expect(await destination_status()).to.equal(
      'disabled_after_email_rejection'
    )
  })

  it('records the rejected address so other mail to it stops', async () => {
    await post_event({
      type: 'email.bounced',
      data: { email_id: 'email-known', bounce: { type: 'Permanent' } }
    })
    const row = await knex('network_event_rejected_email_addresses')
      .where({
        email_address_hash: hash_email_address('subscriber@example.com')
      })
      .first()
    expect(row.rejection_event_type).to.equal('email.bounced')
  })

  it('drops a contact change whose new address bounces, keeping the current one', async () => {
    const { subscription, destinations } = await insert_test_subscription({
      contact_email_address: 'current@example.com',
      pending_contact_email_address: 'typo@example.con',
      destinations: [{ delivery_channel: 'email', email_cadence: 'each_event' }]
    })
    await knex('network_event_account_emails').insert({
      account_email_kind: 'contact_email_change_confirmation',
      email_address_hash: hash_email_address('typo@example.con'),
      network_event_subscription_id: subscription.network_event_subscription_id,
      email_status: 'sent',
      sent_at: new Date(),
      resend_email_id: 'email-change'
    })
    const res = await post_event({
      type: 'email.bounced',
      data: { email_id: 'email-change', bounce: { type: 'Permanent' } }
    })
    expect(res.body.is_applied).to.equal(true)
    const destination = await knex('network_event_subscription_destinations')
      .where({
        network_event_subscription_destination_id:
          destinations[0].network_event_subscription_destination_id
      })
      .first()
    expect(destination.destination_status).to.equal('active')
    const row = await knex('network_event_subscriptions')
      .where({
        network_event_subscription_id:
          subscription.network_event_subscription_id
      })
      .first()
    expect(row.contact_email_address).to.equal('current@example.com')
    expect(row.pending_contact_email_address).to.equal(null)
  })

  it('rejects the address a batch went to, not a contact address changed since', async () => {
    await knex('network_event_subscriptions').update({
      contact_email_address: 'new@example.com'
    })
    const res = await post_event({
      type: 'email.bounced',
      data: { email_id: 'email-known', bounce: { type: 'Permanent' } }
    })
    expect(res.body.is_applied).to.equal(true)
    const rejected = await knex('network_event_rejected_email_addresses').pluck(
      'email_address_hash'
    )
    expect(rejected).to.deep.equal([
      hash_email_address('subscriber@example.com')
    ])
    expect(await destination_status()).to.equal('active')
  })

  it('records a bounce of a webhook-only subscription notice', async () => {
    const { subscription } = await insert_test_subscription({
      contact_email_address: 'bot@example.com',
      destinations: [
        { delivery_channel: 'webhook', webhook_url: 'https://example.org/h' }
      ]
    })
    await knex('network_event_account_emails').insert({
      account_email_kind: 'webhook_disabled_notice',
      email_address_hash: hash_email_address('bot@example.com'),
      network_event_subscription_id: subscription.network_event_subscription_id,
      email_status: 'sent',
      sent_at: new Date(),
      resend_email_id: 'email-notice'
    })
    const res = await post_event({
      type: 'email.complained',
      data: { email_id: 'email-notice' }
    })
    expect(res.body.is_applied).to.equal(true)
    expect(
      await knex('network_event_rejected_email_addresses')
        .where({ email_address_hash: hash_email_address('bot@example.com') })
        .first()
    ).to.not.equal(undefined)
  })

  it('refuses a bad signature with 401', async () => {
    const res = await post_event(
      {
        type: 'email.bounced',
        data: { email_id: 'email-known', bounce: { type: 'Permanent' } }
      },
      { signing_secret: generate_webhook_signing_secret() }
    )
    expect(res).to.have.status(401)
    expect(await destination_status()).to.equal('active')
  })

  it('finds a batch with no email id by its row id tag', async () => {
    await knex('network_event_email_batches').update({ resend_email_id: null })
    const batch = await knex('network_event_email_batches').first(
      'network_event_email_batch_id'
    )
    const res = await post_event({
      type: 'email.bounced',
      data: {
        email_id: 'email-from-an-earlier-attempt',
        tags: {
          network_event_email_batch_id: batch.network_event_email_batch_id
        },
        bounce: { type: 'Permanent' }
      }
    })
    expect(res).to.have.status(200)
    expect(res.body.is_applied).to.equal(true)
    expect(await destination_status()).to.equal(
      'disabled_after_email_rejection'
    )
  })

  it('answers an unknown email id with a no-op 200', async () => {
    const res = await post_event({
      type: 'email.bounced',
      data: { email_id: 'email-unknown', bounce: { type: 'Permanent' } }
    })
    expect(res).to.have.status(200)
    expect(res.body.is_applied).to.equal(false)
  })
})
