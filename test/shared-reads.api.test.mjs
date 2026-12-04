/* global describe before after it */
import chai from 'chai'
import chaiHTTP from 'chai-http'

import server from '#api/server.mjs'
import knex from '#db'
import { weight_summary } from '#api/routes/weight.mjs'
import { representatives_list } from '#api/routes/representatives/representatives-list.mjs'
import { mochaGlobalSetup } from './global.mjs'

chai.use(chaiHTTP)
const expect = chai.expect

const weight_row = ({ online, trended, seconds_ago }) => ({
  address: '127.0.0.1:7075',
  quorum_delta: 0,
  online_weight_quorum_percent: 67,
  online_weight_minimum: 0,
  online_stake_total: online,
  trended_stake_total: trended,
  peers_stake_total: 0,
  observed_at: new Date(Date.now() - seconds_ago * 1000)
})

describe('API shared refreshed reads', () => {
  before(async () => {
    await mochaGlobalSetup()
    await knex('voting_weight').del()
    await knex('voting_weight').insert([
      weight_row({ online: 10, trended: 20, seconds_ago: 60 })
    ])
  })

  after(async () => {
    await knex('voting_weight').del()
  })

  it('serves the held weight summary until it is refreshed', async () => {
    const first = await chai.request(server).get('/api/weight')
    expect(first.status).to.equal(200)
    expect(first.body.onlineWeight.max).to.equal(10)

    await knex('voting_weight').insert([
      weight_row({ online: 30, trended: 40, seconds_ago: 30 })
    ])
    const held = await chai.request(server).get('/api/weight')
    expect(held.body.onlineWeight.max).to.equal(10)

    await weight_summary.refresh()
    const refreshed = await chai.request(server).get('/api/weight')
    expect(refreshed.body.onlineWeight.max).to.equal(30)
  })

  it('serves the representatives list and the data view from one held list', async () => {
    const list = await chai.request(server).get('/api/representatives')
    expect(list.status).to.equal(200)
    expect(list.body).to.be.an('array')

    const view = await chai
      .request(server)
      .post('/api/representatives/data-view')
      .send({ table_state: {} })
    expect(view.status).to.equal(200)
    expect(representatives_list.peek()).to.be.an('array')
  })
})
