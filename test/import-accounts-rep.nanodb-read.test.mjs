/* global describe before after it */
import chai from 'chai'
import nock from 'nock'

import config from '#config'
import knex from '#db'
import { mochaGlobalSetup } from './global.mjs'
import {
  importAccountsRep,
  DELEGATOR_MIN_BALANCE
} from '#root/scripts/import-accounts-rep.mjs'

const expect = chai.expect

const REPRESENTATIVE = `nano_1${'3'.repeat(59)}`
const ACCOUNT_A = `nano_1${'4'.repeat(59)}`
const ACCOUNT_B = `nano_1${'5'.repeat(59)}`
const ACCOUNT_C = `nano_1${'6'.repeat(59)}`
const STALE_ACCOUNT = `nano_1${'7'.repeat(59)}`
const OBSERVED_AT = new Date('2026-12-09T03:00:00Z')

describe('import-accounts-rep nanodb read', () => {
  let original_nanodb_api

  before(async () => {
    await mochaGlobalSetup()
    original_nanodb_api = config.nanodbAPI
    config.nanodbAPI = 'http://nanodb.test'
    await knex('accounts_delegators').del()
  })

  after(async () => {
    config.nanodbAPI = original_nanodb_api
    nock.cleanAll()
    await knex('accounts_delegators').del()
  })

  it('pages through the endpoint and replaces the snapshot', async () => {
    const first_page = [
      { account: ACCOUNT_A, representative: REPRESENTATIVE, balance: '2000' },
      { account: ACCOUNT_B, representative: REPRESENTATIVE, balance: '3000' }
    ]
    const second_page = [
      { account: ACCOUNT_C, representative: REPRESENTATIVE, balance: '4000' }
    ]

    nock('http://nanodb.test')
      .get('/accounts/delegators')
      .query({ min_balance: DELEGATOR_MIN_BALANCE, limit: '2' })
      .reply(200, first_page)
      .get('/accounts/delegators')
      .query({
        min_balance: DELEGATOR_MIN_BALANCE,
        limit: '2',
        after_account: ACCOUNT_B
      })
      .reply(200, second_page)

    // A row from an earlier snapshot, absent from this run, must be deleted.
    await knex('accounts_delegators').insert({
      account: STALE_ACCOUNT,
      representative: REPRESENTATIVE,
      balance: '1',
      observed_at: new Date(0)
    })

    const result = await importAccountsRep({
      page_size: 2,
      observed_at: OBSERVED_AT
    })
    expect(result.accounts).to.equal(3)

    const rows = await knex('accounts_delegators').orderBy('account')
    expect(rows.map((row) => row.account)).to.deep.equal([
      ACCOUNT_A,
      ACCOUNT_B,
      ACCOUNT_C
    ])
    for (const row of rows) {
      expect(new Date(row.observed_at).getTime()).to.equal(
        OBSERVED_AT.getTime()
      )
    }
  })

  it('does not wipe the snapshot when the endpoint returns nothing', async () => {
    nock('http://nanodb.test')
      .get('/accounts/delegators')
      .query({ min_balance: DELEGATOR_MIN_BALANCE, limit: '2' })
      .reply(200, [])

    await knex('accounts_delegators').insert({
      account: STALE_ACCOUNT,
      representative: REPRESENTATIVE,
      balance: '1',
      observed_at: new Date(0)
    })

    let error
    try {
      await importAccountsRep({ page_size: 2, observed_at: OBSERVED_AT })
    } catch (err) {
      error = err
    }
    expect(error).to.be.an('error')
    expect(error.message).to.contain('no delegators')

    const rows = await knex('accounts_delegators').where({
      account: STALE_ACCOUNT
    })
    expect(rows).to.have.length(1)
  })
})
