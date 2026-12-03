/* global describe before beforeEach after it */
import chai from 'chai'
import chaiHTTP from 'chai-http'

import server from '#api/server.mjs'
import knex from '#db'
import { mochaGlobalSetup } from './global.mjs'
import {
  create_test_key,
  sign_community_request
} from './utils/sign-community-request.mjs'
import {
  WATCHED_ACCOUNT,
  reset_network_event_subscriptions
} from './utils/network-event-subscription-fixtures.mjs'

chai.use(chaiHTTP)
const expect = chai.expect

const SIGNED = '/api/network/subscriptions/signed'

const webhook_only = {
  representative_accounts: [WATCHED_ACCOUNT],
  network_event_types: ['representative_offline'],
  destinations: [
    {
      delivery_channel: 'webhook',
      webhook_url: 'https://hooks.example.com/bot'
    }
  ]
}

const post_signed = ({ key, action, parameters, token, issued_at }) => {
  const request = chai.request(server).post(SIGNED)
  if (token) request.set('Network-Event-Subscription-Token', token)
  return request.send(
    sign_community_request({ key, action, parameters, issued_at })
  )
}

const signed_create = (key, parameters = webhook_only) =>
  post_signed({ key, action: 'create_network_event_subscription', parameters })

describe('API /network/subscriptions/signed', () => {
  const account_key = create_test_key()
  const linked_key = create_test_key()
  const other_key = create_test_key()

  before(async () => {
    await mochaGlobalSetup()
    await knex('account_keys')
      .where({ public_key: linked_key.public_key })
      .del()
    await knex('account_keys').insert({
      account: account_key.account,
      public_key: linked_key.public_key,
      link_signature: '0'.repeat(128),
      created_at: new Date(Date.now() - 3600 * 1000)
    })
  })
  beforeEach(reset_network_event_subscriptions)
  after(async () => {
    await reset_network_event_subscriptions()
    await knex('account_keys')
      .where({ public_key: linked_key.public_key })
      .del()
  })

  it('creates an active webhook-only subscription without Turnstile', async () => {
    const res = await signed_create(account_key)
    expect(res).to.have.status(201)
    const subscription = res.body.network_event_subscription
    expect(subscription.subscription_status).to.equal('active')
    expect(subscription.owner_account).to.equal(account_key.account)
    expect(res.body.management_token).to.be.a('string')
    expect(res.body.webhook_signing_secrets).to.have.length(1)
    expect(await knex('network_event_account_emails')).to.have.length(0)
  })

  it('refuses an email destination without a contact email', async () => {
    const res = await signed_create(account_key, {
      ...webhook_only,
      destinations: [
        { delivery_channel: 'email', email_cadence: 'daily_digest' }
      ]
    })
    expect(res).to.have.status(400)
  })

  it('keeps a signed create with a contact email pending until it is confirmed', async () => {
    const res = await signed_create(account_key, {
      ...webhook_only,
      contact_email_address: 'bot-owner@example.com'
    })
    expect(res).to.have.status(201)
    expect(res.body.network_event_subscription.subscription_status).to.equal(
      'pending_confirmation'
    )
    const emails = await knex('network_event_account_emails')
    expect(emails.map((email) => email.account_email_kind)).to.deep.equal([
      'subscription_confirmation'
    ])
  })

  it('lets a linked key manage its account subscriptions', async () => {
    const created = await signed_create(linked_key)
    expect(created.body.network_event_subscription.owner_account).to.equal(
      account_key.account
    )
    const id =
      created.body.network_event_subscription.network_event_subscription_id

    const listed = await post_signed({
      key: account_key,
      action: 'list_network_event_subscriptions',
      parameters: {}
    })
    expect(
      listed.body.network_event_subscriptions.map(
        (subscription) => subscription.network_event_subscription_id
      )
    ).to.deep.equal([id])

    const updated = await post_signed({
      key: linked_key,
      action: 'update_network_event_subscription',
      parameters: {
        network_event_subscription_id: id,
        include_condition_ended_events: false
      }
    })
    expect(updated).to.have.status(200)
    expect(updated.body.include_condition_ended_events).to.equal(false)
  })

  it('stops honouring a revoked link however the message is dated', async () => {
    await knex('account_keys')
      .where({ public_key: linked_key.public_key })
      .update({ revoked_at: new Date(Date.now() - 1000) })
    try {
      // Dated before the revocation, inside the signing window.
      const res = await post_signed({
        key: linked_key,
        action: 'create_network_event_subscription',
        parameters: webhook_only,
        issued_at: Math.floor(Date.now() / 1000) - 300
      })
      expect(res).to.have.status(201)
      expect(res.body.network_event_subscription.owner_account).to.equal(
        linked_key.account
      )
    } finally {
      await knex('account_keys')
        .where({ public_key: linked_key.public_key })
        .update({ revoked_at: null })
    }
  })

  it('refuses a replayed message', async () => {
    const wire_unit = sign_community_request({
      key: account_key,
      action: 'list_network_event_subscriptions',
      parameters: {}
    })
    const first = await chai.request(server).post(SIGNED).send(wire_unit)
    const replay = await chai.request(server).post(SIGNED).send(wire_unit)
    expect(first).to.have.status(200)
    expect(replay).to.have.status(409)
  })

  it('never lets another account read or alter a subscription', async () => {
    const created = await signed_create(account_key)
    const id =
      created.body.network_event_subscription.network_event_subscription_id
    const listed = await post_signed({
      key: other_key,
      action: 'list_network_event_subscriptions',
      parameters: {}
    })
    expect(listed.body.network_event_subscriptions).to.deep.equal([])
    for (const action of [
      'update_network_event_subscription',
      'delete_network_event_subscription'
    ]) {
      const res = await post_signed({
        key: other_key,
        action,
        parameters: { network_event_subscription_id: id }
      })
      expect(res, action).to.have.status(404)
    }
    expect(
      await knex('network_event_subscriptions').where({
        network_event_subscription_id: id
      })
    ).to.have.length(1)
  })

  it('claims a subscription only with both the signature and the header token', async () => {
    const created = await signed_create(account_key)
    const id =
      created.body.network_event_subscription.network_event_subscription_id
    const { management_token } = created.body

    const without_token = await post_signed({
      key: other_key,
      action: 'claim_network_event_subscription',
      parameters: { network_event_subscription_id: id }
    })
    expect(without_token).to.have.status(404)

    const unsigned = await chai
      .request(server)
      .post(SIGNED)
      .set('Network-Event-Subscription-Token', management_token)
      .send({ network_event_subscription_id: id })
    expect(unsigned).to.have.status(400)

    const claimed = await post_signed({
      key: other_key,
      action: 'claim_network_event_subscription',
      parameters: { network_event_subscription_id: id },
      token: management_token
    })
    expect(claimed).to.have.status(200)
    expect(claimed.body.owner_account).to.equal(other_key.account)
    const row = await knex('network_event_subscriptions')
      .where({ network_event_subscription_id: id })
      .first()
    expect(row.owner_account).to.equal(other_key.account)
  })
})
