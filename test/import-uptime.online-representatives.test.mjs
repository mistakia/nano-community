/* global describe before beforeEach afterEach it */
import chai from 'chai'
import nock from 'nock'

import knex from '#db'
import config from '#config'
import import_uptime, {
  summarize_representatives_online_responses,
  is_uptime_sample_degraded
} from '#root/scripts/import-uptime.mjs'
import { mochaGlobalSetup } from './global.mjs'

const expect = chai.expect

const account = (digit) => `nano_3${String(digit).repeat(59)}`
const ACCOUNT_A = account(1)
const ACCOUNT_B = account(3)
const ACCOUNT_C = account(4)

const fulfilled = (value) => ({ status: 'fulfilled', value })
const rejected = () => ({ status: 'rejected', reason: new Error('timeout') })

describe('import-uptime response summary', () => {
  it('counts no source when every request is rejected or errors', () => {
    expect(
      summarize_representatives_online_responses({
        responses: [rejected(), fulfilled({ error: 'RPC control is disabled' })]
      })
    ).to.deep.equal({ online_accounts: [], answered_source_count: 0 })
  })

  it('does not count a source that answers with an empty set', () => {
    expect(
      summarize_representatives_online_responses({
        responses: [
          fulfilled({ representatives: {} }),
          fulfilled({ representatives: [] }),
          fulfilled(null)
        ]
      })
    ).to.deep.equal({ online_accounts: [], answered_source_count: 0 })
  })

  it('unions both response shapes and counts the sources that answered', () => {
    const { online_accounts, answered_source_count } =
      summarize_representatives_online_responses({
        responses: [
          rejected(),
          fulfilled({ representatives: [ACCOUNT_A, ACCOUNT_B] }),
          fulfilled({
            representatives: {
              [ACCOUNT_B]: { weight: '1' },
              [ACCOUNT_C]: { weight: '2' }
            }
          }),
          fulfilled({ representatives: {} })
        ]
      })
    expect(online_accounts).to.have.members([ACCOUNT_A, ACCOUNT_B, ACCOUNT_C])
    expect(online_accounts).to.have.length(3)
    expect(answered_source_count).to.equal(2)
  })
})

describe('import-uptime degraded sample', () => {
  const normal = {
    online_count: 64,
    answered_source_count: 12,
    source_count: 14,
    recent_online_count: 65
  }

  it('accepts a normal sample', () => {
    expect(is_uptime_sample_degraded(normal)).to.equal(false)
  })

  it('refuses an empty sample, with or without history', () => {
    expect(is_uptime_sample_degraded({ ...normal, online_count: 0 })).to.equal(
      true
    )
    expect(
      is_uptime_sample_degraded({
        ...normal,
        online_count: 0,
        recent_online_count: 0
      })
    ).to.equal(true)
  })

  it('refuses few representatives online from few sources', () => {
    expect(
      is_uptime_sample_degraded({
        ...normal,
        online_count: 5,
        answered_source_count: 1
      })
    ).to.equal(true)
  })

  it('accepts a mass outage reported by most sources', () => {
    expect(
      is_uptime_sample_degraded({
        ...normal,
        online_count: 5,
        answered_source_count: 13
      })
    ).to.equal(false)
  })

  it('accepts a normal count from few sources', () => {
    expect(
      is_uptime_sample_degraded({ ...normal, answered_source_count: 1 })
    ).to.equal(false)
  })

  it('accepts any non-empty sample without history', () => {
    expect(
      is_uptime_sample_degraded({
        ...normal,
        online_count: 2,
        answered_source_count: 1,
        recent_online_count: 0
      })
    ).to.equal(false)
  })
})

describe('import-uptime refused sample', () => {
  const rpc_addresses = config.rpcAddresses

  before(async () => {
    await mochaGlobalSetup()
  })

  beforeEach(async () => {
    await knex('representatives_uptime').del()
  })

  afterEach(() => {
    config.rpcAddresses = rpc_addresses
    nock.cleanAll()
  })

  const count_rows = async () => ({
    accounts: (await knex('accounts').count('* as count').first()).count,
    representatives_uptime: (
      await knex('representatives_uptime').count('* as count').first()
    ).count
  })

  const import_and_catch = async () => {
    try {
      await import_uptime()
    } catch (error) {
      return error
    }
    return null
  }

  it('writes nothing when no source lists a representative online', async () => {
    for (const rpc_address of config.rpcAddresses) {
      nock(rpc_address).post(/.*/).reply(200, { representatives: {} })
    }
    const rows_before = await count_rows()

    const error = await import_and_catch()

    expect(nock.isDone()).to.equal(true)
    expect(error.message).to.match(/degraded uptime sample skipped/)
    expect(await count_rows()).to.deep.equal(rows_before)
  })

  it('writes nothing when one of three sources lists a few of the recently online', async () => {
    const recent = new Date(Date.now() - 60 * 60 * 1000)
    await knex('representatives_uptime').insert(
      Array.from({ length: 10 }, (_, index) => ({
        account: `nano_1${String(index).padStart(59, '1')}`,
        online: 1,
        observed_at: recent
      }))
    )
    config.rpcAddresses = [
      'http://source-a:7076',
      'http://source-b:7076',
      'http://source-c:7076'
    ]
    nock('http://source-a:7076')
      .post(/.*/)
      .reply(200, { representatives: [ACCOUNT_A, ACCOUNT_B] })
    nock('http://source-b:7076').post(/.*/).reply(200, { error: 'timeout' })
    nock('http://source-c:7076').post(/.*/).reply(200, { representatives: {} })
    const rows_before = await count_rows()

    const error = await import_and_catch()

    expect(nock.isDone()).to.equal(true)
    expect(error.message).to.equal(
      'degraded uptime sample skipped: 2 online of 10 recently online, 1 of 3 sources answered'
    )
    expect(await count_rows()).to.deep.equal(rows_before)
  })
})
