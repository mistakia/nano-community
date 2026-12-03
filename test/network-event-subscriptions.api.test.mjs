/* global describe before beforeEach after it */
import chai from 'chai'
import chaiHTTP from 'chai-http'
import morgan from 'morgan'

import server from '#api/server.mjs'
import cache from '#api/cache.mjs'
import knex from '#db'
import { network_event_subscription_services } from '#api/routes/network/network-event-subscriptions.mjs'
import {
  decrypt_with_keyring,
  hash_email_address,
  hash_visitor_address
} from '#libs-server/network-event-subscriptions/network-event-subscription-secrets.mjs'
import { mochaGlobalSetup } from './global.mjs'
import {
  OTHER_ACCOUNT,
  WATCHED_ACCOUNT,
  insert_events,
  insert_test_subscription,
  offline_began,
  reset_network_event_subscriptions
} from './utils/network-event-subscription-fixtures.mjs'

chai.use(chaiHTTP)
const expect = chai.expect

const BASE = '/api/network/subscriptions'
const TOKEN_HEADER = 'Network-Event-Subscription-Token'
const CONTACT = 'subscriber@example.com'

let visitor_counter = 0
const next_visitor = () => `198.51.100.${(visitor_counter += 1) % 250}`

const create_body = (overrides = {}) => ({
  turnstile_token: 'pass',
  contact_email_address: CONTACT,
  representative_accounts: [WATCHED_ACCOUNT],
  network_event_types: ['representative_offline'],
  destinations: [
    { delivery_channel: 'email', email_cadence: 'each_event' },
    { delivery_channel: 'webhook', webhook_url: 'https://hooks.example.com/a' }
  ],
  ...overrides
})

const create = (overrides, visitor = next_visitor()) =>
  chai
    .request(server)
    .post(BASE)
    .set('cf-connecting-ip', visitor)
    .send(create_body(overrides))

const as_owner = (request, token) => request.set(TOKEN_HEADER, token)

const get_subscription_row = (network_event_subscription_id) =>
  knex('network_event_subscriptions')
    .where({ network_event_subscription_id })
    .first()

const confirmation_token_of = async (network_event_subscription_id) =>
  decrypt_with_keyring(
    (await get_subscription_row(network_event_subscription_id))
      .confirmation_token_encrypted
  )

// Ages every account email so the once-a-minute re-send rule is not in play.
const age_account_emails = (minutes) =>
  knex('network_event_account_emails').update({
    created_at: knex.raw(`created_at - interval '${minutes} minutes'`)
  })

describe('API /network/subscriptions', () => {
  const original_services = { ...network_event_subscription_services }

  before(async () => {
    await mochaGlobalSetup()
    network_event_subscription_services.verify_turnstile_token = async ({
      turnstile_token
    }) => ({ success: turnstile_token === 'pass' })
  })
  beforeEach(async () => {
    cache.flushAll()
    await reset_network_event_subscriptions()
  })
  after(async () => {
    Object.assign(network_event_subscription_services, original_services)
    await reset_network_event_subscriptions()
  })

  describe('create', () => {
    it('creates a pending subscription, returns its token and secrets once, and queues the confirmation', async () => {
      const res = await create()
      expect(res).to.have.status(201)
      expect(res.body.management_token).to.match(/^[A-Za-z0-9_-]{43}$/)
      expect(res.body.webhook_signing_secrets).to.have.length(1)
      expect(
        res.body.webhook_signing_secrets[0].webhook_signing_secret
      ).to.match(/^whsec_/)
      const subscription = res.body.network_event_subscription
      expect(subscription.subscription_status).to.equal('pending_confirmation')
      expect(subscription.destinations).to.have.length(2)
      expect(JSON.stringify(subscription)).to.not.match(
        /whsec_|_encrypted|_hash/
      )
      const emails = await knex('network_event_account_emails')
      expect(emails.map((email) => email.account_email_kind)).to.deep.equal([
        'subscription_confirmation'
      ])
    })

    it('refuses a create without a Turnstile token, and with a failed one', async () => {
      const missing = await create({ turnstile_token: undefined })
      expect(missing).to.have.status(400)
      const failed = await create({ turnstile_token: 'fail' })
      expect(failed).to.have.status(403)
      expect(await knex('network_event_subscriptions')).to.have.length(0)
    })

    it('holds the representative and webhook caps', async () => {
      const too_many_accounts = await create({
        representative_accounts: Array.from(
          { length: 26 },
          (_, index) =>
            `nano_3${'13456789abcdefghijkmnopqrstuwxyz'[index]}${'1'.repeat(58)}`
        )
      })
      expect(too_many_accounts).to.have.status(400)

      const too_many_webhooks = await create({
        destinations: Array.from({ length: 4 }, (_, index) => ({
          delivery_channel: 'webhook',
          webhook_url: `https://hooks.example.com/${index}`
        }))
      })
      expect(too_many_webhooks).to.have.status(400)
      expect(too_many_webhooks.body.error).to.match(/at most 3 webhook/)
    })

    it('holds 5 subscriptions per contact email', async () => {
      for (let index = 0; index < 5; index += 1) {
        await insert_test_subscription({ contact_email_address: CONTACT })
      }
      const res = await create()
      expect(res).to.have.status(409)
    })

    it('holds 20 subscriptions per visitor a day', async () => {
      const visitor = '203.0.113.77'
      for (let index = 0; index < 20; index += 1) {
        const res = await create(
          { contact_email_address: `visitor-${index}@example.com` },
          visitor
        )
        expect(res).to.have.status(201)
      }
      const refused = await create(
        { contact_email_address: 'visitor-20@example.com' },
        visitor
      )
      expect(refused).to.have.status(429)
    })

    it('refuses webhook URLs that are not public https on 443', async () => {
      for (const webhook_url of [
        'http://hooks.example.com/a',
        'https://hooks.example.com:8443/a',
        'https://nano.community/x'
      ]) {
        const res = await create({
          destinations: [{ delivery_channel: 'webhook', webhook_url }]
        })
        expect(res, webhook_url).to.have.status(400)
      }
    })
  })

  describe('token authentication', () => {
    it('answers 404 for a wrong token and an unknown id alike', async () => {
      const { body } = await create()
      const id = body.network_event_subscription.network_event_subscription_id
      const wrong_token = await as_owner(
        chai.request(server).get(`${BASE}/${id}`),
        'not-the-token'
      )
      const unknown_id = await as_owner(
        chai
          .request(server)
          .get(`${BASE}/00000000-0000-4000-8000-000000000000`),
        body.management_token
      )
      const no_token = await chai.request(server).get(`${BASE}/${id}`)
      for (const res of [wrong_token, unknown_id, no_token]) {
        expect(res).to.have.status(404)
        expect(res.body).to.deep.equal({ error: 'subscription not found' })
      }
      const right = await as_owner(
        chai.request(server).get(`${BASE}/${id}`),
        body.management_token
      )
      expect(right).to.have.status(200)
    })
  })

  describe('confirmation', () => {
    it('activates the subscription from the emailed token', async () => {
      const { body } = await create()
      const id = body.network_event_subscription.network_event_subscription_id
      const confirmation_token = await confirmation_token_of(id)
      const res = await chai
        .request(server)
        .post(`${BASE}/email-confirmation`)
        .send({ confirmation_token })
      expect(res).to.have.status(200)
      const row = await get_subscription_row(id)
      expect(row.subscription_status).to.equal('active')
      expect(row.confirmation_token_hash).to.equal(null)
      const again = await chai
        .request(server)
        .post(`${BASE}/email-confirmation`)
        .send({ confirmation_token })
      expect(again).to.have.status(404)
    })

    it('refuses a re-send within a minute', async () => {
      const { body } = await create()
      const id = body.network_event_subscription.network_event_subscription_id
      const resend = () =>
        as_owner(
          chai.request(server).post(`${BASE}/${id}/confirmation-resend`),
          body.management_token
        ).send({ turnstile_token: 'pass' })
      expect(await resend()).to.have.status(429)
      await age_account_emails(2)
      expect(await resend()).to.have.status(202)
    })

    it('holds the daily email cap when creates for one address race', async () => {
      const responses = await Promise.all(
        Array.from({ length: 6 }, () =>
          create({ contact_email_address: 'racing@example.com' })
        )
      )
      const created = responses.filter((response) => response.status === 201)
      expect(created).to.have.length(3)
      const { email_count } = await knex('network_event_account_emails')
        .count('* as email_count')
        .first()
      expect(Number(email_count)).to.equal(3)
    })

    it('holds 3 account emails per address a day across create, re-send and recovery', async () => {
      const { body } = await create()
      const id = body.network_event_subscription.network_event_subscription_id
      await age_account_emails(2)
      const resend = await as_owner(
        chai.request(server).post(`${BASE}/${id}/confirmation-resend`),
        body.management_token
      ).send({ turnstile_token: 'pass' })
      expect(resend).to.have.status(202)
      await age_account_emails(2)

      const recovery = await chai
        .request(server)
        .post(`${BASE}/manage-link-recovery`)
        .send({ turnstile_token: 'pass', email_address: CONTACT })
      expect(recovery).to.have.status(202)
      await age_account_emails(2)

      const fourth = await create()
      expect(fourth).to.have.status(429)
      expect(
        await knex('network_event_account_emails').where({
          email_address_hash: hash_email_address(CONTACT)
        })
      ).to.have.length(3)
    })

    it('keeps the daily email cap after the subscriptions are deleted', async () => {
      for (let index = 0; index < 3; index += 1) {
        const { body } = await create()
        expect(body.management_token).to.be.a('string')
        const id = body.network_event_subscription.network_event_subscription_id
        const deleted = await as_owner(
          chai.request(server).delete(`${BASE}/${id}`),
          body.management_token
        )
        expect(deleted).to.have.status(204)
      }
      const fourth = await create()
      expect(fourth).to.have.status(429)
    })

    it('holds 20 account emails a day per requesting visitor, across addresses', async () => {
      const visitor = '203.0.113.90'
      await knex('network_event_account_emails').insert(
        Array.from({ length: 20 }, (_, index) => ({
          account_email_kind: 'manage_link_recovery',
          email_address_hash: hash_email_address(`other-${index}@example.com`),
          requested_by_visitor_hash: hash_visitor_address(visitor),
          email_status: 'sent',
          sent_at: new Date()
        }))
      )
      const refused = await create(
        { contact_email_address: 'fresh@example.com' },
        visitor
      )
      expect(refused).to.have.status(429)
      const other_visitor = await create({
        contact_email_address: 'fresh@example.com'
      })
      expect(other_visitor).to.have.status(201)
    })

    it('applies a contact email change only after its confirmation', async () => {
      const { body } = await create()
      const id = body.network_event_subscription.network_event_subscription_id
      await chai
        .request(server)
        .post(`${BASE}/email-confirmation`)
        .send({ confirmation_token: await confirmation_token_of(id) })

      const without_turnstile = await as_owner(
        chai.request(server).patch(`${BASE}/${id}`),
        body.management_token
      ).send({ contact_email_address: 'new-address@example.com' })
      expect(without_turnstile).to.have.status(400)

      const patch = await as_owner(
        chai.request(server).patch(`${BASE}/${id}`),
        body.management_token
      ).send({
        contact_email_address: 'new-address@example.com',
        turnstile_token: 'pass'
      })
      expect(patch).to.have.status(200)
      expect(patch.body.contact_email_address).to.equal(CONTACT)
      expect(patch.body.pending_contact_email_address).to.equal(
        'new-address@example.com'
      )

      await chai
        .request(server)
        .post(`${BASE}/email-confirmation`)
        .send({ confirmation_token: await confirmation_token_of(id) })
      const row = await get_subscription_row(id)
      expect(row.contact_email_address).to.equal('new-address@example.com')
      expect(row.pending_contact_email_address).to.equal(null)
      expect(row.subscription_status).to.equal('active')
    })
  })

  describe('rejected addresses', () => {
    it('clears the record when the address confirms', async () => {
      await knex('network_event_rejected_email_addresses').insert({
        email_address_hash: hash_email_address(CONTACT),
        rejection_event_type: 'email.bounced'
      })
      const { body } = await create()
      const id = body.network_event_subscription.network_event_subscription_id
      await chai
        .request(server)
        .post(`${BASE}/email-confirmation`)
        .send({ confirmation_token: await confirmation_token_of(id) })
      const row = await knex('network_event_rejected_email_addresses')
        .where({ email_address_hash: hash_email_address(CONTACT) })
        .first()
      expect(row).to.equal(undefined)
    })
  })

  describe('manage-link recovery', () => {
    it('answers the same for a known and an unknown address', async () => {
      await create()
      const known = await chai
        .request(server)
        .post(`${BASE}/manage-link-recovery`)
        .send({ turnstile_token: 'pass', email_address: CONTACT })
      const unknown = await chai
        .request(server)
        .post(`${BASE}/manage-link-recovery`)
        .send({ turnstile_token: 'pass', email_address: 'nobody@example.com' })
      expect(known.status).to.equal(unknown.status)
      expect(known.body).to.deep.equal(unknown.body)
      const recovery_emails = await knex('network_event_account_emails').where({
        account_email_kind: 'manage_link_recovery'
      })
      expect(recovery_emails).to.have.length(1)
      expect(
        decrypt_with_keyring(
          recovery_emails[0].recovery_email_address_encrypted
        )
      ).to.equal(CONTACT)
    })

    it('invalidates old management tokens but not unsubscribe tokens', async () => {
      const { body } = await create()
      const id = body.network_event_subscription.network_event_subscription_id
      const before_row = await get_subscription_row(id)
      await chai
        .request(server)
        .post(`${BASE}/manage-link-recovery`)
        .send({ turnstile_token: 'pass', email_address: CONTACT })
      const old_token = await as_owner(
        chai.request(server).get(`${BASE}/${id}`),
        body.management_token
      )
      expect(old_token).to.have.status(404)
      const after_row = await get_subscription_row(id)
      expect(after_row.unsubscribe_token_hash).to.equal(
        before_row.unsubscribe_token_hash
      )
      const new_token = decrypt_with_keyring(
        after_row.management_token_encrypted
      )
      const fresh = await as_owner(
        chai.request(server).get(`${BASE}/${id}`),
        new_token
      )
      expect(fresh).to.have.status(200)
    })
  })

  describe('destinations', () => {
    it('deletes the subscription when its last destination is removed', async () => {
      const { body } = await create()
      const id = body.network_event_subscription.network_event_subscription_id
      const [first, second] = body.network_event_subscription.destinations
      const remove = (destination) =>
        as_owner(
          chai
            .request(server)
            .delete(
              `${BASE}/${id}/destinations/${destination.network_event_subscription_destination_id}`
            ),
          body.management_token
        )
      expect((await remove(first)).body.is_subscription_deleted).to.equal(false)
      expect((await remove(second)).body.is_subscription_deleted).to.equal(true)
      expect(await get_subscription_row(id)).to.equal(undefined)
    })

    it('adds webhooks up to 3', async () => {
      const { body } = await create()
      const id = body.network_event_subscription.network_event_subscription_id
      const add = (index) =>
        as_owner(
          chai.request(server).post(`${BASE}/${id}/destinations`),
          body.management_token
        ).send({
          delivery_channel: 'webhook',
          webhook_url: `https://hooks.example.com/added-${index}`
        })
      expect(await add(1)).to.have.status(201)
      expect(await add(2)).to.have.status(201)
      const refused = await add(3)
      expect(refused).to.have.status(409)
    })

    it('rotates a webhook secret and signs with both for 24 hours', async () => {
      const { body } = await create()
      const id = body.network_event_subscription.network_event_subscription_id
      const webhook = body.network_event_subscription.destinations.find(
        (destination) => destination.delivery_channel === 'webhook'
      )
      const old_secret = body.webhook_signing_secrets[0].webhook_signing_secret
      const res = await as_owner(
        chai
          .request(server)
          .post(
            `${BASE}/${id}/destinations/${webhook.network_event_subscription_destination_id}/secret-rotation`
          ),
        body.management_token
      )
      expect(res).to.have.status(200)
      expect(res.body.webhook_signing_secret).to.match(/^whsec_/)
      expect(res.body.webhook_signing_secret).to.not.equal(old_secret)
      const row = await knex('network_event_subscription_destinations')
        .where({
          network_event_subscription_destination_id:
            webhook.network_event_subscription_destination_id
        })
        .first()
      expect(
        decrypt_with_keyring(row.webhook_signing_secret_encrypted)
      ).to.equal(res.body.webhook_signing_secret)
      expect(
        decrypt_with_keyring(row.previous_webhook_signing_secret_encrypted)
      ).to.equal(old_secret)
      const overlap_hours =
        (row.previous_webhook_signing_secret_expires_at - Date.now()) / 3600000
      expect(overlap_hours).to.be.within(23.9, 24)

      const again = await as_owner(
        chai
          .request(server)
          .post(
            `${BASE}/${id}/destinations/${webhook.network_event_subscription_destination_id}/secret-rotation`
          ),
        body.management_token
      )
      expect(again).to.have.status(409)
    })

    it('refuses an address with a display name or a list', async () => {
      for (const contact_email_address of [
        'Name <someone@example.com>',
        'a@example.com,b@example.com'
      ]) {
        const res = await create({ contact_email_address })
        expect(res).to.have.status(400)
      }
    })

    it('sends a test and refuses another within 10 seconds', async () => {
      const tested = []
      network_event_subscription_services.send_network_event_webhook_test =
        async (input) => {
          tested.push(input)
          return { response_status_code: 204, duration_ms: 12, error: null }
        }
      const { body } = await create()
      const id = body.network_event_subscription.network_event_subscription_id
      const webhook = body.network_event_subscription.destinations.find(
        (destination) => destination.delivery_channel === 'webhook'
      )
      await knex('network_event_subscriptions')
        .where({ network_event_subscription_id: id })
        .update({ subscription_status: 'active' })
      const test = () =>
        as_owner(
          chai
            .request(server)
            .post(
              `${BASE}/${id}/destinations/${webhook.network_event_subscription_destination_id}/test`
            ),
          body.management_token
        )
      const first = await test()
      expect(first).to.have.status(200)
      expect(first.body).to.deep.equal({
        response_status_code: 204,
        duration_ms: 12,
        error: null
      })
      expect(await test()).to.have.status(429)
      expect(tested).to.have.length(1)
      expect(await knex('network_event_deliveries')).to.have.length(0)
    })

    it('refuses a test on an unconfirmed subscription', async () => {
      const tested = []
      network_event_subscription_services.send_network_event_webhook_test =
        async (input) => {
          tested.push(input)
          return { response_status_code: 204, duration_ms: 12, error: null }
        }
      const { body } = await create()
      const id = body.network_event_subscription.network_event_subscription_id
      const webhook = body.network_event_subscription.destinations.find(
        (destination) => destination.delivery_channel === 'webhook'
      )
      await knex('network_event_subscriptions')
        .where({ network_event_subscription_id: id })
        .update({ subscription_status: 'pending_confirmation' })
      const res = await as_owner(
        chai
          .request(server)
          .post(
            `${BASE}/${id}/destinations/${webhook.network_event_subscription_destination_id}/test`
          ),
        body.management_token
      )
      expect(res).to.have.status(409)
      expect(tested).to.have.length(0)
    })

    it('returns the last 20 deliveries per destination', async () => {
      const { subscription, destinations } = await insert_test_subscription({
        destinations: [{ delivery_channel: 'webhook' }]
      })
      const base_seconds = 1_800_000_000
      await insert_events(
        Array.from({ length: 25 }, (_, index) =>
          offline_began({ began_at: base_seconds + index * 600 })
        )
      )
      const events = await knex('network_events').orderBy(
        'network_event_sequence'
      )
      await knex('network_event_deliveries').insert(
        events.map((event, index) => ({
          network_event_subscription_destination_id:
            destinations[0].network_event_subscription_destination_id,
          network_event_id: event.network_event_id,
          next_attempt_at: new Date(),
          created_at: new Date(Date.now() + index * 1000)
        }))
      )
      const token = decrypt_with_keyring(
        subscription.management_token_encrypted
      )
      const res = await as_owner(
        chai
          .request(server)
          .get(`${BASE}/${subscription.network_event_subscription_id}`),
        token
      )
      expect(res).to.have.status(200)
      expect(res.body.recent_deliveries).to.have.length(20)
      expect(res.body.recent_deliveries[0].network_event_id).to.equal(
        events[24].network_event_id
      )
    })
  })

  describe('pause', () => {
    it('pauses for 24 hours and cancels pending deliveries', async () => {
      const { subscription, destinations } = await insert_test_subscription({
        destinations: [{ delivery_channel: 'webhook' }]
      })
      await insert_events([offline_began({ began_at: 1_800_000_000 })])
      const [event] = await knex('network_events')
      await knex('network_event_deliveries').insert({
        network_event_subscription_destination_id:
          destinations[0].network_event_subscription_destination_id,
        network_event_id: event.network_event_id,
        next_attempt_at: new Date()
      })
      const token = decrypt_with_keyring(
        subscription.management_token_encrypted
      )
      const res = await as_owner(
        chai
          .request(server)
          .patch(`${BASE}/${subscription.network_event_subscription_id}`),
        token
      ).send({ subscription_status: 'paused', pause_hours: 24 })
      expect(res).to.have.status(200)
      expect(res.body.subscription_status).to.equal('paused')
      const [delivery] = await knex('network_event_deliveries')
      expect(delivery.delivery_status).to.equal('cancelled_by_pause')
    })

    it('sets the pause end from the server clock, whatever the client clock', async () => {
      const { subscription } = await insert_test_subscription({
        destinations: [{ delivery_channel: 'webhook' }]
      })
      const token = decrypt_with_keyring(
        subscription.management_token_encrypted
      )
      const patch = (body) =>
        as_owner(
          chai
            .request(server)
            .patch(`${BASE}/${subscription.network_event_subscription_id}`),
          token
        ).send(body)

      const before = Date.now()
      const res = await patch({
        subscription_status: 'paused',
        pause_hours: 24
      })
      const after = Date.now()
      expect(res).to.have.status(200)
      const ends_at = new Date(res.body.pause_ends_at).getTime()
      expect(ends_at).to.be.within(
        before + 24 * 3600 * 1000,
        after + 24 * 3600 * 1000
      )

      // A browser-computed end, as an older page sent it, is refused rather
      // than ignored into an indefinite pause.
      const stale = await patch({
        subscription_status: 'paused',
        pause_ends_at: new Date(Date.now() + 26 * 3600 * 1000).toISOString()
      })
      expect(stale).to.have.status(400)

      for (const pause_hours of [0, 25, 1.5, '24']) {
        const bad = await patch({ subscription_status: 'paused', pause_hours })
        expect(bad, `pause_hours ${pause_hours}`).to.have.status(400)
      }
      const without_status = await patch({ pause_hours: 24 })
      expect(without_status).to.have.status(400)

      // An older page's plain pause still works.
      const plain = await patch({
        subscription_status: 'paused',
        pause_ends_at: null
      })
      expect(plain).to.have.status(200)
      expect(plain.body.pause_ends_at).to.equal(null)
    })

    it('ends a failure streak on resume, but keeps a disabled webhook clock', async () => {
      const failing_since = new Date(Date.now() - 2 * 24 * 3600 * 1000)
      const { subscription, destinations } = await insert_test_subscription({
        destinations: [
          {
            delivery_channel: 'webhook',
            consecutive_failure_began_at: failing_since
          },
          {
            delivery_channel: 'webhook',
            destination_status: 'disabled_after_failures',
            consecutive_failure_began_at: failing_since
          }
        ]
      })
      const token = decrypt_with_keyring(
        subscription.management_token_encrypted
      )
      const patch = (body) =>
        as_owner(
          chai
            .request(server)
            .patch(`${BASE}/${subscription.network_event_subscription_id}`),
          token
        ).send(body)

      // Paused and resumed with no housekeeping pass in between.
      expect(await patch({ subscription_status: 'paused' })).to.have.status(200)
      expect(await patch({ subscription_status: 'active' })).to.have.status(200)

      const clock_of = async ({ network_event_subscription_destination_id }) =>
        (
          await knex('network_event_subscription_destinations')
            .where({ network_event_subscription_destination_id })
            .first()
        ).consecutive_failure_began_at
      expect(await clock_of(destinations[0])).to.equal(null)
      expect((await clock_of(destinations[1])).getTime()).to.equal(
        failing_since.getTime()
      )
    })
  })

  describe('one-click unsubscribe', () => {
    it('removes the email destination from a form-encoded POST and logs no token', async () => {
      const { subscription } = await insert_test_subscription({
        destinations: [
          { delivery_channel: 'email', email_cadence: 'each_event' },
          { delivery_channel: 'webhook' }
        ]
      })
      const token = decrypt_with_keyring(
        subscription.unsubscribe_token_encrypted
      )
      const url = `${BASE}/email-unsubscribe?token=${encodeURIComponent(token)}`
      const res = await chai
        .request(server)
        .post(url)
        .type('form')
        .send('List-Unsubscribe=One-Click')
      expect(res).to.have.status(200)
      const destinations = await knex('network_event_subscription_destinations')
      expect(destinations.map((row) => row.delivery_channel)).to.deep.equal([
        'webhook'
      ])

      const logged_url = morgan.url({ originalUrl: url, url })
      expect(logged_url).to.not.include(token)
      expect(logged_url).to.include('token=[redacted]')
    })
  })

  describe('estimate', () => {
    it('counts the matching public events of the last 30 days', async () => {
      const now_seconds = Math.floor(Date.now() / 1000)
      await insert_events([
        offline_began({ began_at: now_seconds - 3600 }),
        offline_began({ began_at: now_seconds - 7200 }),
        offline_began({
          began_at: now_seconds - 3600,
          representative_account: OTHER_ACCOUNT
        }),
        offline_began({ began_at: now_seconds - 40 * 24 * 3600 }),
        offline_began({
          began_at: now_seconds - 1800,
          evidence: { first_observation: true }
        })
      ])
      const res = await chai.request(server).get(`${BASE}/estimate`).query({
        representative_accounts: WATCHED_ACCOUNT,
        network_event_types: 'representative_offline'
      })
      expect(res).to.have.status(200)
      expect(res.body).to.deep.equal({ alert_count: 2, alerts_per_week: 0.5 })

      const invalid = await chai
        .request(server)
        .get(`${BASE}/estimate`)
        .query({ network_event_types: 'not_a_type' })
      expect(invalid).to.have.status(400)
    })
  })
})
