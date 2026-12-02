/* global describe before beforeEach after it */
import chai from 'chai'
import chaiHTTP from 'chai-http'
import sax from 'sax'

import server from '#api/server.mjs'
import cache from '#api/cache.mjs'
import knex from '#db'
import insert_network_events from '#libs-server/network-events/insert-network-events.mjs'
import build_network_event_id from '#libs-server/network-events/build-network-event-id.mjs'
import { mochaGlobalSetup } from './global.mjs'

chai.use(chaiHTTP)
const expect = chai.expect

const REP_A = `nano_3${'1'.repeat(59)}`
const REP_B = `nano_3${'3'.repeat(59)}`
const NASTY = '<&"\'>'

const began = ({
  network_event_type,
  representative_account,
  observed_at,
  evidence = {}
}) => ({
  network_event_type,
  network_event_phase: 'began',
  representative_account,
  evidence: { began_at: observed_at, ...evidence },
  observed_at
})

const PUBLIC_EVENTS = Array.from({ length: 4 }, (_, index) =>
  began({
    network_event_type:
      index % 2
        ? 'representative_cemented_behind'
        : 'representative_multiple_peer_addresses',
    representative_account: index < 2 ? REP_B : REP_A,
    observed_at: 1000 + index,
    evidence: index === 3 ? { peer_alias: NASTY } : {}
  })
)
const OPERATOR_ONLY_EVENT = began({
  network_event_type: 'representative_rpc_control_enabled',
  representative_account: REP_A,
  observed_at: 5000
})

const get_feed = (format, query = {}) =>
  chai
    .request(server)
    .get(`/api/network/events-feed.${format}`)
    .query(query)
    .buffer(true)
    .parse((res, callback) => {
      let text = ''
      res.setEncoding('utf8')
      res.on('data', (chunk) => (text += chunk))
      res.on('end', () => callback(null, text))
    })

// Strict parse; rejects when the document is not well-formed.
const parse_atom = (text) =>
  new Promise((resolve, reject) => {
    const parser = sax.parser(true, { xmlns: true })
    const ids = []
    const summaries = []
    let root = null
    let current = null
    let in_entry = false
    parser.onerror = reject
    parser.onopentag = (node) => {
      if (!root) root = node
      if (node.name === 'entry') in_entry = true
      current = node.name
    }
    parser.onclosetag = (name) => {
      if (name === 'entry') in_entry = false
      current = null
    }
    parser.ontext = (value) => {
      if (in_entry && current === 'id') ids.push(value)
      if (in_entry && current === 'summary') summaries.push(value)
    }
    parser.onend = () => resolve({ root, ids, summaries })
    parser.write(text).close()
  })

const urn = (event) =>
  `urn:nano-community:network-event:${build_network_event_id(event)}`

describe('API /network events feeds', () => {
  before(async () => {
    await mochaGlobalSetup()
    await knex('network_events').del()
    await knex('accounts').whereIn('account', [REP_A, REP_B]).del()
    await knex('accounts').insert({ account: REP_B, alias: 'Rep <B>' })
    await insert_network_events({
      network_events: [...PUBLIC_EVENTS, OPERATOR_ONLY_EVENT]
    })
  })

  beforeEach(() => cache.flushAll())

  after(async () => {
    await knex('network_events').del()
    await knex('accounts').whereIn('account', [REP_A, REP_B]).del()
    cache.flushAll()
  })

  it('serves a well-formed Atom feed newest first with urn ids', async () => {
    const response = await get_feed('atom')
    expect(response).to.have.status(200)
    expect(response.headers['content-type']).to.equal(
      'application/atom+xml; charset=utf-8'
    )
    const { root, ids } = await parse_atom(response.body)
    expect(root.uri).to.equal('http://www.w3.org/2005/Atom')
    expect(ids).to.deep.equal(PUBLIC_EVENTS.map(urn).reverse())
    expect(response.body).to.include('<updated>1970-01-01T00:16:43Z</updated>')
    expect(response.body).to.include('rel="self"')
    // RFC 4287 requires an author on the feed or on every entry.
    expect(response.body).to.include(
      '<author><name>nano.community</name></author>'
    )
  })

  it('serves a JSON Feed 1.1 document', async () => {
    const response = await get_feed('json')
    expect(response).to.have.status(200)
    expect(response.headers['content-type']).to.equal(
      'application/feed+json; charset=utf-8'
    )
    const feed = JSON.parse(response.body)
    expect(feed.version).to.equal('https://jsonfeed.org/version/1.1')
    expect(feed.items).to.have.length(PUBLIC_EVENTS.length)
    expect(feed.items[0].id).to.equal(urn(PUBLIC_EVENTS[3]))
    expect(feed.items[0].url).to.equal('https://nano.community/network-events')
    expect(feed.items[0].date_published).to.equal('1970-01-01T00:16:43Z')
    expect(feed.items[0].title).to.be.a('string').with.length.above(0)
  })

  it('names the representative in each item title', async () => {
    const feed = JSON.parse((await get_feed('json')).body)
    const titles = feed.items.map(({ title }) => title)
    expect(titles[0]).to.equal(
      `${REP_A.slice(0, 11)}…${REP_A.slice(-6)} — Cemented behind began`
    )
    expect(titles[3]).to.match(/^Rep <B> — /)
    const atom = (await get_feed('atom')).body
    expect(atom).to.include('<title>Rep &lt;B&gt; — ')
  })

  it('filters by type, representative and severity', async () => {
    const by_type = await get_feed('json', {
      network_event_type: 'representative_cemented_behind'
    })
    expect(JSON.parse(by_type.body).items).to.have.length(2)

    const by_rep = await get_feed('json', { representative_account: REP_B })
    expect(JSON.parse(by_rep.body).items).to.have.length(2)
    expect(JSON.parse(by_rep.body).feed_url).to.include(
      `representative_account=${REP_B}`
    )

    const by_severity = await get_feed('atom', { severity: 'critical' })
    expect(by_severity).to.have.status(200)
    expect((await parse_atom(by_severity.body)).ids).to.deep.equal([])
  })

  it('rejects an unknown filter value with 400', async () => {
    for (const format of ['atom', 'json']) {
      for (const query of [
        { network_event_type: 'nope' },
        { representative_account: 'nano_bad' },
        { severity: 'severe' },
        { network_event_type: 'representative_rpc_control_enabled' }
      ]) {
        expect((await get_feed(format, query)).status).to.equal(400)
      }
    }
  })

  it('escapes markup in evidence values', async () => {
    const response = await get_feed('atom')
    expect(response.body).to.not.include(NASTY)
    expect(response.body).to.include('&lt;&amp;&quot;&apos;&gt;')
    const { summaries } = await parse_atom(response.body)
    expect(summaries.join('\n')).to.include(`peer_alias: ${NASTY}`)
  })

  it('never includes an operator-only event', async () => {
    const operator_id = build_network_event_id(OPERATOR_ONLY_EVENT)
    expect(
      await knex('network_events').where({ network_event_id: operator_id })
    ).to.have.length(1)
    for (const format of ['atom', 'json']) {
      const response = await get_feed(format)
      expect(response.body).to.not.include(operator_id)
      expect(response.body).to.not.include('rpc_control')
    }
  })
})
