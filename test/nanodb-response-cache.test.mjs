/* global describe before after beforeEach afterEach it */
import http from 'http'
import zlib from 'zlib'
import chai from 'chai'
import chaiHTTP from 'chai-http'
import express from 'express'

import {
  create_nanodb_response_cache,
  send_nanodb_response
} from '#api/nanodb-response-cache.mjs'
import {
  sleep,
  start_stub_nanodb_upstream
} from './utils/stub-nanodb-upstream.mjs'

chai.use(chaiHTTP)
const expect = chai.expect

const ACCOUNT = `nano_1${'3'.repeat(59)}`
describe('nanodb response cache', function () {
  this.timeout(10000)
  let upstream
  let clock
  let nanodb_cache

  const create_cache = (options = {}) =>
    create_nanodb_response_cache({
      base_url: upstream.base_url,
      now: () => clock,
      ...options
    })

  const advance_seconds = (seconds) => {
    clock += seconds * 1000
  }

  const read_body = async (result) => {
    const body_buffer =
      result.content_encoding === 'gzip'
        ? zlib.gunzipSync(result.body_buffer)
        : result.body_buffer
    return JSON.parse(body_buffer.toString())
  }

  before(async () => {
    upstream = await start_stub_nanodb_upstream()
  })

  after(() => upstream.close())

  beforeEach(() => {
    upstream.reset()
    clock = 1_000_000_000
    nanodb_cache = create_cache()
  })

  it('serves fresh after a miss with one upstream read', async () => {
    upstream.set('/ledger/daily', { status: 200, body: { day: 1 } })
    const first = await nanodb_cache.fetch_nanodb_response({
      path: '/ledger/daily'
    })
    const second = await nanodb_cache.fetch_nanodb_response({
      path: '/ledger/daily'
    })
    expect(first.cache_state).to.equal('miss')
    expect(second.cache_state).to.equal('fresh')
    expect(second.upstream_milliseconds).to.equal(0)
    expect(await read_body(second)).to.deep.equal({ day: 1 })
    expect(upstream.calls('/ledger/daily')).to.equal(1)
  })

  it('makes one upstream read for three concurrent misses', async () => {
    upstream.set('/ledger/daily', {
      status: 200,
      body: { day: 1 },
      delay_milliseconds: 100
    })
    const results = await Promise.all(
      [1, 2, 3].map(() =>
        nanodb_cache.fetch_nanodb_response({ path: '/ledger/daily' })
      )
    )
    expect(results.map((result) => result.cache_state)).to.deep.equal([
      'miss',
      'miss',
      'miss'
    ])
    expect(upstream.calls('/ledger/daily')).to.equal(1)
  })

  it('completes and caches a fill when the waiting client leaves', async () => {
    upstream.set('/ledger/daily', {
      status: 200,
      body: { day: 1 },
      delay_milliseconds: 300
    })
    const app = express()
    app.get('/ledger/daily', async (req, res) =>
      send_nanodb_response(
        req,
        res,
        await nanodb_cache.fetch_nanodb_response({ path: '/ledger/daily' })
      )
    )
    const server = app.listen(0, '127.0.0.1')
    await new Promise((resolve) => server.once('listening', resolve))
    const client_request = http.get(
      `http://127.0.0.1:${server.address().port}/ledger/daily`
    )
    client_request.on('error', () => {})
    await sleep(50)
    client_request.destroy()
    await sleep(400)
    server.close()

    const result = await nanodb_cache.fetch_nanodb_response({
      path: '/ledger/daily'
    })
    expect(result.cache_state).to.equal('fresh')
    expect(upstream.calls('/ledger/daily')).to.equal(1)
  })

  it('serves stale at once past fresh and refreshes once in the background', async () => {
    upstream.set('/ledger/daily', { status: 200, body: { day: 1 } })
    await nanodb_cache.fetch_nanodb_response({ path: '/ledger/daily' })
    upstream.set('/ledger/daily', {
      status: 200,
      body: { day: 2 },
      delay_milliseconds: 100
    })
    advance_seconds(3601)

    const stale_results = await Promise.all(
      [1, 2].map(() =>
        nanodb_cache.fetch_nanodb_response({ path: '/ledger/daily' })
      )
    )
    expect(stale_results.map((result) => result.cache_state)).to.deep.equal([
      'stale',
      'stale'
    ])
    expect(stale_results[0].age_seconds).to.equal(3601)
    expect(await read_body(stale_results[0])).to.deep.equal({ day: 1 })

    await sleep(200)
    const refreshed = await nanodb_cache.fetch_nanodb_response({
      path: '/ledger/daily'
    })
    expect(refreshed.cache_state).to.equal('fresh')
    expect(await read_body(refreshed)).to.deep.equal({ day: 2 })
    expect(upstream.calls('/ledger/daily')).to.equal(2)
  })

  it('makes the caller wait past stale', async () => {
    upstream.set('/blocks/unconfirmed/summary', { status: 200, body: { n: 1 } })
    await nanodb_cache.fetch_nanodb_response({
      path: '/blocks/unconfirmed/summary'
    })
    upstream.set('/blocks/unconfirmed/summary', { status: 200, body: { n: 2 } })
    advance_seconds(601)

    const result = await nanodb_cache.fetch_nanodb_response({
      path: '/blocks/unconfirmed/summary'
    })
    expect(result.cache_state).to.equal('miss')
    expect(await read_body(result)).to.deep.equal({ n: 2 })
  })

  it('serves the copy as stale_after_error when a refresh gets a 5xx', async () => {
    upstream.set('/ledger/daily', { status: 200, body: { day: 1 } })
    await nanodb_cache.fetch_nanodb_response({ path: '/ledger/daily' })
    upstream.set('/ledger/daily', { status: 503, body: { error: 'down' } })
    advance_seconds(3601)

    const first = await nanodb_cache.fetch_nanodb_response({
      path: '/ledger/daily'
    })
    expect(first.cache_state).to.equal('stale')
    await sleep(50)
    const after_failure = await nanodb_cache.fetch_nanodb_response({
      path: '/ledger/daily'
    })
    expect(after_failure.cache_state).to.equal('stale_after_error')
    expect(after_failure.status).to.equal(200)
    expect(await read_body(after_failure)).to.deep.equal({ day: 1 })

    // Past stale, the caller waits for the read and still gets the copy.
    advance_seconds(259200)
    const past_stale = await nanodb_cache.fetch_nanodb_response({
      path: '/ledger/daily'
    })
    expect(past_stale.cache_state).to.equal('stale_after_error')
    expect(await read_body(past_stale)).to.deep.equal({ day: 1 })
  })

  it('serves the copy as stale_after_error when a refresh times out', async () => {
    nanodb_cache = create_cache({ timeout_milliseconds: 100 })
    upstream.set('/blocks/unconfirmed/summary', { status: 200, body: { n: 1 } })
    await nanodb_cache.fetch_nanodb_response({
      path: '/blocks/unconfirmed/summary'
    })
    upstream.set('/blocks/unconfirmed/summary', {
      status: 200,
      body: { n: 2 },
      delay_milliseconds: 500
    })
    advance_seconds(601)

    const result = await nanodb_cache.fetch_nanodb_response({
      path: '/blocks/unconfirmed/summary'
    })
    expect(result.cache_state).to.equal('stale_after_error')
    expect(await read_body(result)).to.deep.equal({ n: 1 })
  })

  it('returns 502 for a 5xx or a timeout without a copy', async () => {
    nanodb_cache = create_cache({ timeout_milliseconds: 100 })
    upstream.set('/ledger/daily', { status: 500, body: { error: 'down' } })
    upstream.set('/price_history', {
      status: 200,
      body: {},
      delay_milliseconds: 500
    })
    for (const path of ['/ledger/daily', '/price_history']) {
      const result = await nanodb_cache.fetch_nanodb_response({ path })
      expect(result.status).to.equal(502)
      expect(await read_body(result)).to.deep.equal({
        error: 'Nanodb API unavailable'
      })
    }
    expect(nanodb_cache.key_count()).to.equal(0)
  })

  it('treats a non-JSON 2xx as a failure', async () => {
    upstream.set('/ledger/daily', {
      status: 200,
      body: 'interstitial',
      content_type: 'text/html'
    })
    const result = await nanodb_cache.fetch_nanodb_response({
      path: '/ledger/daily'
    })
    expect(result.status).to.equal(502)
    expect(nanodb_cache.key_count()).to.equal(0)
  })

  it('passes a 4xx through and does not cache it', async () => {
    upstream.set('/blocks/confirmed/summary', {
      status: 400,
      body: { error: 'invalid period' }
    })
    for (let index = 0; index < 2; index++) {
      const result = await nanodb_cache.fetch_nanodb_response({
        path: '/blocks/confirmed/summary',
        query: { period: '10' }
      })
      expect(result.status).to.equal(400)
      expect(await read_body(result)).to.deep.equal({
        error: 'invalid period'
      })
    }
    expect(upstream.calls('/blocks/confirmed/summary?period=10')).to.equal(2)
    expect(nanodb_cache.key_count()).to.equal(0)
  })

  it('passes an unlisted query parameter or unmatched path through uncached', async () => {
    upstream.set('/ledger/daily', { status: 200, body: { day: 1 } })
    upstream.set('/elsewhere', { status: 200, body: { x: 1 } })
    const with_junk = await nanodb_cache.fetch_nanodb_response({
      path: '/ledger/daily',
      query: { junk: '1' }
    })
    const unmatched = await nanodb_cache.fetch_nanodb_response({
      path: '/elsewhere'
    })
    const bad_account = await nanodb_cache.fetch_nanodb_response({
      path: '/accounts/nano_bad/stats'
    })
    expect(with_junk.cache_state).to.equal('uncached')
    expect(await read_body(with_junk)).to.deep.equal({ day: 1 })
    expect(unmatched.cache_state).to.equal('uncached')
    expect(bad_account.cache_state).to.equal('uncached')
    expect(nanodb_cache.key_count()).to.equal(0)
  })

  it('keys account reads by their allowed query', async () => {
    const path = `/accounts/${ACCOUNT}/blocks/send/summary`
    upstream.set(path, { status: 200, body: [] })
    await nanodb_cache.fetch_nanodb_response({
      path,
      query: { offset: '0', limit: '100' }
    })
    const same = await nanodb_cache.fetch_nanodb_response({
      path,
      query: { limit: '100', offset: '0' }
    })
    const other = await nanodb_cache.fetch_nanodb_response({
      path,
      query: { limit: '100', offset: '100' }
    })
    expect(same.cache_state).to.equal('fresh')
    expect(other.cache_state).to.equal('miss')
    expect(nanodb_cache.key_count()).to.equal(2)
  })

  it('serves past max_keys without throwing', async () => {
    nanodb_cache = create_cache({ max_keys: 1 })
    upstream.set('/ledger/daily', { status: 200, body: { day: 1 } })
    upstream.set('/price_history', { status: 200, body: { price: 1 } })
    await nanodb_cache.fetch_nanodb_response({ path: '/ledger/daily' })
    const overflow = await nanodb_cache.fetch_nanodb_response({
      path: '/price_history'
    })
    expect(overflow.status).to.equal(200)
    expect(await read_body(overflow)).to.deep.equal({ price: 1 })
    expect(nanodb_cache.key_count()).to.equal(1)
  })

  it('serves past max_bytes without keeping the new entry', async () => {
    upstream.set('/ledger/daily', { status: 200, body: { day: 1 } })
    upstream.set('/price_history', { status: 200, body: { price: 1 } })
    nanodb_cache = create_cache({ max_bytes: 1 })
    const first = await nanodb_cache.fetch_nanodb_response({
      path: '/ledger/daily'
    })
    expect(await read_body(first)).to.deep.equal({ day: 1 })
    expect(nanodb_cache.key_count()).to.equal(0)

    const held_size = first.body_buffer.length
    nanodb_cache = create_cache({ max_bytes: held_size + 1 })
    await nanodb_cache.fetch_nanodb_response({ path: '/ledger/daily' })
    const overflow = await nanodb_cache.fetch_nanodb_response({
      path: '/price_history'
    })
    expect(overflow.status).to.equal(200)
    expect(await read_body(overflow)).to.deep.equal({ price: 1 })
    expect(nanodb_cache.key_count()).to.equal(1)
  })

  it('refreshes a held entry while the cache is full', async () => {
    nanodb_cache = create_cache({ max_keys: 1 })
    upstream.set('/ledger/daily', { status: 200, body: { day: 1 } })
    await nanodb_cache.fetch_nanodb_response({ path: '/ledger/daily' })
    upstream.set('/ledger/daily', { status: 200, body: { day: 2 } })
    advance_seconds(3601)
    await nanodb_cache.fetch_nanodb_response({ path: '/ledger/daily' })
    await sleep(50)
    const refreshed = await nanodb_cache.fetch_nanodb_response({
      path: '/ledger/daily'
    })
    expect(refreshed.cache_state).to.equal('fresh')
    expect(await read_body(refreshed)).to.deep.equal({ day: 2 })
  })

  it('refreshes at most once per retry interval after a 4xx', async () => {
    const path = `/accounts/${ACCOUNT}/stats`
    upstream.set(path, { status: 200, body: { blocks: 1 } })
    await nanodb_cache.fetch_nanodb_response({ path })
    upstream.set(path, { status: 404, body: { error: 'gone' } })
    advance_seconds(61)
    for (let index = 0; index < 5; index++) {
      const result = await nanodb_cache.fetch_nanodb_response({ path })
      expect(result.cache_state).to.equal('stale')
      await sleep(20)
    }
    expect(upstream.calls(path)).to.equal(2)
    advance_seconds(30)
    await nanodb_cache.fetch_nanodb_response({ path })
    await sleep(20)
    expect(upstream.calls(path)).to.equal(3)
  })

  it('holds one deadline across headers and a slow body', async () => {
    nanodb_cache = create_cache({ timeout_milliseconds: 200 })
    upstream.set('/ledger/daily', {
      status: 200,
      body: { day: 1 },
      delay_milliseconds: 120,
      body_delay_milliseconds: 150
    })
    const started_at = Date.now()
    const result = await nanodb_cache.fetch_nanodb_response({
      path: '/ledger/daily'
    })
    expect(result.status).to.equal(502)
    expect(Date.now() - started_at).to.be.below(260)
  })

  // Node's global agent drops an idle socket after 5 s; the nanodb agent keeps
  // it for 60 s, so a read 5.5 s later still skips the connect round trip.
  it('reuses the kept-alive connection after more than 5 s idle', async function () {
    this.timeout(15000)
    upstream.set('/ledger/daily', { status: 200, body: { day: 1 } })
    upstream.set('/ledger/weekly', { status: 200, body: { week: 1 } })
    await nanodb_cache.fetch_nanodb_response({ path: '/ledger/daily' })
    const connections_after_first = upstream.connections()
    await sleep(5500)
    await nanodb_cache.fetch_nanodb_response({ path: '/ledger/weekly' })
    expect(upstream.calls('/ledger/weekly')).to.equal(1)
    expect(upstream.connections()).to.equal(connections_after_first)
  })

  it('stores the upstream gzip bytes as they arrived', async () => {
    upstream.set('/ledger/daily', { status: 200, body: { day: 1 } })
    const result = await nanodb_cache.fetch_nanodb_response({
      path: '/ledger/daily'
    })
    expect(result.content_encoding).to.equal('gzip')
    expect(result.body_buffer.subarray(0, 2)).to.deep.equal(
      Buffer.from([0x1f, 0x8b])
    )
  })

  describe('keep_warm', () => {
    const LIVE_URLS = [
      '/blocks/confirmed/summary?period=10m',
      '/blocks/confirmed/summary?period=24h',
      '/blocks/unconfirmed/summary',
      '/accounts/unconfirmed/summary'
    ]
    let ticks
    let warm

    beforeEach(() => {
      for (const path of [
        '/ledger/daily',
        '/price_history',
        '/blocks/confirmed/summary',
        '/blocks/unconfirmed/summary',
        '/accounts/unconfirmed/summary'
      ]) {
        upstream.set(path, { status: 200, body: { n: 1 } })
      }
      ticks = []
      nanodb_cache = create_cache({
        set_interval: (callback, milliseconds) => {
          ticks.push({ callback, milliseconds })
          return { id: ticks.length }
        }
      })
      warm = nanodb_cache.keep_warm()
    })

    afterEach(() => warm.stop())

    it('fills every warm read at boot', async () => {
      const results = await warm.booted
      expect(results.map(({ kind }) => kind)).to.deep.equal(Array(6).fill('ok'))
      for (const url of ['/ledger/daily', '/price_history', ...LIVE_URLS]) {
        expect(upstream.calls(url)).to.equal(1)
      }
      const result = await nanodb_cache.fetch_nanodb_response({
        path: '/blocks/confirmed/summary',
        query: { period: '10m' }
      })
      expect(result.cache_state).to.equal('fresh')
    })

    it('refreshes only the live summaries ahead, so a visitor past stale is not kept waiting', async () => {
      await warm.booted
      expect(ticks.map(({ milliseconds }) => milliseconds)).to.deep.equal([
        300000
      ])

      upstream.set('/blocks/unconfirmed/summary', {
        status: 200,
        body: { n: 2 }
      })
      for (let tick = 0; tick < 3; tick += 1) {
        advance_seconds(300)
        await ticks[0].callback()
      }
      for (const url of LIVE_URLS) expect(upstream.calls(url)).to.equal(4)
      expect(upstream.calls('/ledger/daily')).to.equal(1)

      advance_seconds(120)
      const result = await nanodb_cache.fetch_nanodb_response({
        path: '/blocks/unconfirmed/summary'
      })
      expect(result.cache_state).to.equal('stale')
      expect(result.upstream_milliseconds).to.equal(0)
      expect(await read_body(result)).to.deep.equal({ n: 2 })
    })

    it('skips a read a visitor filled within its fresh window', async () => {
      await warm.booted
      advance_seconds(300)
      await nanodb_cache.fetch_nanodb_response({
        path: '/accounts/unconfirmed/summary'
      })
      await sleep(50)
      const results = await ticks[0].callback()
      expect(
        results.find(({ key }) => key === '/accounts/unconfirmed/summary').kind
      ).to.equal('fresh')
      expect(upstream.calls('/accounts/unconfirmed/summary')).to.equal(2)
    })

    it('keeps the last copy when a refresh fails', async () => {
      await warm.booted
      upstream.set('/blocks/unconfirmed/summary', { status: 503, body: {} })
      advance_seconds(300)
      await ticks[0].callback()
      const result = await nanodb_cache.fetch_nanodb_response({
        path: '/blocks/unconfirmed/summary'
      })
      expect(result.cache_state).to.equal('stale_after_error')
      expect(await read_body(result)).to.deep.equal({ n: 1 })
    })
  })

  describe('send_nanodb_response', () => {
    let requester

    before(() => {
      const app = express()
      app.get('/ledger/daily', async (req, res) =>
        send_nanodb_response(
          req,
          res,
          await nanodb_cache.fetch_nanodb_response({ path: '/ledger/daily' })
        )
      )
      requester = chai.request(app).keepOpen()
    })

    after(() => requester.close())

    const raw_body = (res, callback) => {
      const chunks = []
      res.on('data', (chunk) => chunks.push(chunk))
      res.on('end', () => callback(null, Buffer.concat(chunks)))
    }

    it('sends gzip bytes to a gzip client and plain JSON to any other', async () => {
      upstream.set('/ledger/daily', { status: 200, body: { day: 1 } })
      const gzip_response = await requester
        .get('/ledger/daily')
        .set('Accept-Encoding', 'gzip')
        .buffer(true)
        .parse(raw_body)
      expect(gzip_response.headers['content-encoding']).to.equal('gzip')
      expect(gzip_response.headers['server-timing']).to.match(
        /^nanodb;dur=\d+;desc=miss$/
      )
      // superagent gunzips before the parser runs
      expect(JSON.parse(gzip_response.body.toString())).to.deep.equal({
        day: 1
      })

      const identity_response = await requester
        .get('/ledger/daily')
        .set('Accept-Encoding', 'identity')
        .buffer(true)
        .parse(raw_body)
      expect(identity_response.headers).to.not.have.property('content-encoding')
      expect(identity_response.headers['server-timing']).to.equal(
        'nanodb;dur=0;desc=fresh'
      )
      expect(identity_response.headers.age).to.equal('0')
      expect(JSON.parse(identity_response.body.toString())).to.deep.equal({
        day: 1
      })
    })

    it('answers 304 to a matching If-None-Match', async () => {
      upstream.set('/ledger/daily', { status: 200, body: { day: 1 } })
      const first = await requester.get('/ledger/daily')
      const second = await requester
        .get('/ledger/daily')
        .set('If-None-Match', first.headers.etag)
      expect(second.status).to.equal(304)
    })
  })
})
