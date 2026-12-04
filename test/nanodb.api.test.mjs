/* global describe before after it */
import chai from 'chai'
import chaiHTTP from 'chai-http'

import server from '#api/server.mjs'
import config from '#config'
import knex from '#db'
import { mochaGlobalSetup } from './global.mjs'
import { start_stub_nanodb_upstream } from './utils/stub-nanodb-upstream.mjs'

chai.use(chaiHTTP)
const expect = chai.expect

const OPENED = `nano_1${'4'.repeat(59)}`
const FUNDER = `nano_1${'5'.repeat(59)}`
const DESTINATION = `nano_1${'6'.repeat(59)}`
const SENDER = `nano_1${'7'.repeat(59)}`
const MISSING = `nano_1${'8'.repeat(59)}`

describe('API nanodb-backed routes', () => {
  let upstream
  let original_nanodb_api

  before(async () => {
    await mochaGlobalSetup()
    upstream = await start_stub_nanodb_upstream()
    original_nanodb_api = config.nanodbAPI
    config.nanodbAPI = upstream.base_url
    await knex('accounts').whereIn('account', [FUNDER, DESTINATION]).del()
    await knex('accounts').insert([
      { account: FUNDER, alias: 'Funder' },
      { account: DESTINATION, alias: 'Destination' }
    ])
    upstream.set(`/accounts/${OPENED}/open`, {
      status: 200,
      body: { account: OPENED, funding_account: FUNDER }
    })
    upstream.set(`/accounts/${SENDER}/blocks/send/summary`, {
      status: 200,
      body: [{ destination_account: DESTINATION, block_count: 3 }]
    })
    upstream.set('/ledger/daily', { status: 200, body: [{ day: 1 }] })
    upstream.set(`/accounts/${MISSING}/open`, {
      status: 404,
      body: { error: 'account not found' }
    })
  })

  after(async () => {
    config.nanodbAPI = original_nanodb_api
    await knex('accounts').whereIn('account', [FUNDER, DESTINATION]).del()
    await upstream.close()
  })

  it('proxies gzip bytes through the full /api stack with both timings', async () => {
    const gzip_response = await chai
      .request(server)
      .get('/api/nanodb/ledger/daily')
      .set('Accept-Encoding', 'gzip')
    expect(gzip_response).to.have.status(200)
    expect(gzip_response.headers['content-encoding']).to.equal('gzip')
    expect(gzip_response.headers['server-timing']).to.match(
      /^nanodb;dur=\d+;desc=miss, app;dur=\d+\.\d$/
    )
    expect(gzip_response.body).to.deep.equal([{ day: 1 }])

    const identity_response = await chai
      .request(server)
      .get('/api/nanodb/ledger/daily')
      .set('Accept-Encoding', 'identity')
    expect(identity_response).to.have.status(200)
    expect(identity_response.headers).to.not.have.property('content-encoding')
    expect(identity_response.headers['server-timing']).to.match(
      /^nanodb;dur=0;desc=fresh, app;dur=/
    )
    expect(identity_response.body).to.deep.equal([{ day: 1 }])
    expect(upstream.calls('/ledger/daily')).to.equal(1)
  })

  it('open keeps funding_alias', async () => {
    for (let index = 0; index < 2; index++) {
      const response = await chai
        .request(server)
        .get(`/api/accounts/${OPENED}/open`)
      expect(response).to.have.status(200)
      expect(response.body.funding_alias).to.equal('Funder')
      expect(response.headers['server-timing']).to.match(/desc=(miss|fresh)/)
    }
    expect(upstream.calls(`/accounts/${OPENED}/open`)).to.equal(1)
  })

  it('blocks keeps destination_alias', async () => {
    const response = await chai
      .request(server)
      .get(`/api/accounts/${SENDER}/blocks/send/summary`)
    expect(response).to.have.status(200)
    expect(response.body).to.deep.equal([
      {
        destination_account: DESTINATION,
        block_count: 3,
        destination_alias: 'Destination'
      }
    ])
    expect(
      upstream.calls(
        `/accounts/${SENDER}/blocks/send/summary?limit=100&offset=0`
      )
    ).to.equal(1)
  })

  it('passes an upstream 404 through as 404', async () => {
    const response = await chai
      .request(server)
      .get(`/api/accounts/${MISSING}/open`)
    expect(response).to.have.status(404)
    expect(response.body).to.deep.equal({ error: 'account not found' })
  })
})
