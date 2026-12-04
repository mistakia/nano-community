/* global describe before after it */
import chai from 'chai'
import chaiHTTP from 'chai-http'
import express from 'express'

import { create_network_read_limiter } from '#api/rate-limit.mjs'

chai.use(chaiHTTP)
const expect = chai.expect

const parse_rate_limit = (header) =>
  Object.fromEntries(
    header.split(',').map((part) => {
      const [key, value] = part.trim().split('=')
      return [key, Number(value)]
    })
  )

describe('network read limiter', function () {
  this.timeout(20000)
  let requester

  before(() => {
    const app = express()
    app.use(
      '/api/network',
      create_network_read_limiter({ skip_in_test: false }),
      (req, res) => res.send({ ok: true })
    )
    requester = chai.request(app).keepOpen()
  })

  after(() => requester.close())

  const read = (visitor) => {
    const request = requester.get('/api/network/conditions')
    return visitor ? request.set('cf-connecting-ip', visitor) : request
  }

  it('announces the policy and counts down remaining reads', async () => {
    const first = await read('203.0.113.1')
    expect(first.headers['ratelimit-policy']).to.equal('120;w=600')
    const first_state = parse_rate_limit(first.headers.ratelimit)
    expect(first_state.limit).to.equal(120)
    expect(first_state.remaining).to.equal(119)
    expect(first_state.reset).to.be.within(1, 600)

    const second = await read('203.0.113.1')
    expect(parse_rate_limit(second.headers.ratelimit).remaining).to.equal(118)
  })

  it('delays the 121st read from one visitor', async () => {
    const visitor = '203.0.113.2'
    for (let index = 0; index < 120; index++) {
      const response = await read(visitor)
      expect(response.status).to.equal(200)
    }
    const started_at = Date.now()
    const slowed = await read(visitor)
    expect(Date.now() - started_at).to.be.at.least(450)
    expect(parse_rate_limit(slowed.headers.ratelimit).remaining).to.equal(0)
  })

  it('neither counts nor labels an on-host read', async () => {
    for (let index = 0; index < 130; index++) {
      const response = await read(null)
      expect(response.headers).to.not.have.property('ratelimit')
      expect(response.headers).to.not.have.property('ratelimit-policy')
    }
    const started_at = Date.now()
    await read(null)
    expect(Date.now() - started_at).to.be.below(200)
  })
})
