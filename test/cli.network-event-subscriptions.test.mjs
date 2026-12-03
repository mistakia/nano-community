/* global describe, before, after, it */
import chai from 'chai'
import { spawn } from 'child_process'

import server from '#api/server.mjs'
import config from '#config'
import db from '#db'
import { mochaGlobalSetup } from './global.mjs'
import { read_management_link } from '../cli/index.mjs'
import { create_test_key } from './utils/sign-community-request.mjs'
import { reset_network_event_subscriptions } from './utils/network-event-subscription-fixtures.mjs'

const { port } = config
const expect = chai.expect

const TEST_API_BIN = 'test/utils/run-cli-against-test-api.mjs'

// Runs the CLI with these lines on stdin, the private key first.
const run_cli = (args, input) =>
  new Promise((resolve) => {
    const child = spawn('node', [TEST_API_BIN, ...args], {
      env: { ...process.env, NODE_ENV: 'test' }
    })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (data) => (stdout += data))
    child.stderr.on('data', (data) => (stderr += data))
    child.on('close', (code) => resolve({ code, stdout, stderr }))
    child.stdin.end(input.map((line) => `${line}\n`).join(''))
  })

describe('CLI subscriptions commands', function () {
  this.timeout(30000)

  const owner_key = create_test_key()
  const claimer_key = create_test_key()
  let network_event_subscription_id
  let management_token

  before(async () => {
    await mochaGlobalSetup()
    await reset_network_event_subscriptions()
    process.env.NANO_TEST_CLI_API_URL = `http://localhost:${port}`
    await new Promise((resolve) => server.listen(port, resolve))
  })

  after(async () => {
    server.close()
    await reset_network_event_subscriptions()
  })

  it('creates a webhook subscription and prints its secrets only on stderr', async () => {
    const { code, stdout, stderr } = await run_cli(
      ['subscriptions', 'create'],
      [
        owner_key.private_key,
        '',
        'representative_offline, block_fork_detected',
        'y',
        '',
        '',
        'https://hooks.example.com/cli',
        'n',
        'y'
      ]
    )
    expect(code, stderr).to.equal(0)
    expect(stdout).to.include('Subscription created')
    expect(stdout).to.not.include('whsec_')
    const token_match = stderr.match(/management token: ([A-Za-z0-9_-]{43})/)
    expect(token_match, stderr).to.not.equal(null)
    management_token = token_match[1]
    expect(stdout).to.not.include(management_token)
    expect(stderr).to.match(/signing secret: whsec_/)

    const row = await db('network_event_subscriptions').first()
    network_event_subscription_id = row.network_event_subscription_id
    expect(row.owner_account).to.equal(owner_key.account)
    expect(row.subscription_status).to.equal('active')
    expect(row.network_event_types).to.deep.equal([
      'representative_offline',
      'block_fork_detected'
    ])
  })

  it('lists the account subscriptions', async () => {
    const { code, stdout } = await run_cli(
      ['subscriptions', 'list'],
      [owner_key.private_key, 'y']
    )
    expect(code).to.equal(0)
    expect(stdout).to.include(network_event_subscription_id)
  })

  it('updates only the fields given', async () => {
    const { code, stderr } = await run_cli(
      ['subscriptions', 'update', network_event_subscription_id],
      [owner_key.private_key, '', '', 'n', '', 'paused', 'n', 'y']
    )
    expect(code, stderr).to.equal(0)
    const row = await db('network_event_subscriptions').first()
    expect(row.subscription_status).to.equal('paused')
    expect(row.include_condition_ended_events).to.equal(false)
    expect(row.network_event_types).to.have.length(2)
  })

  it('claims with the token sent as a header, never in the signed message', async () => {
    const { code, stdout, stderr } = await run_cli(
      ['subscriptions', 'claim', network_event_subscription_id],
      [claimer_key.private_key, management_token, 'y']
    )
    expect(code, stderr).to.equal(0)
    expect(stdout).to.include('Subscription claimed')
    expect(stdout + stderr).to.not.include(management_token)
    const row = await db('network_event_subscriptions').first()
    expect(row.owner_account).to.equal(claimer_key.account)
  })

  it('deletes as the new owner', async () => {
    const { code } = await run_cli(
      ['subscriptions', 'delete', network_event_subscription_id],
      [claimer_key.private_key, 'y']
    )
    expect(code).to.equal(0)
    expect(await db('network_event_subscriptions')).to.have.length(0)
  })

  it('re-asks a mistyped yes or no, takes blank as yes, and refuses a link for another subscription', async () => {
    const created = await run_cli(
      ['subscriptions', 'create'],
      [
        owner_key.private_key,
        'all',
        'representative_offline',
        'maybe',
        '',
        '',
        '',
        'https://hooks.example.com/second',
        'n',
        'y'
      ]
    )
    expect(created.code, created.stderr).to.equal(0)
    expect(created.stdout).to.include('Answer y or n.')
    const row = await db('network_event_subscriptions')
      .where({ owner_account: owner_key.account })
      .first()
    expect(row.representative_accounts).to.equal(null)
    expect(row.include_condition_ended_events).to.equal(true)

    const other_link = `https://nano.community/network-events/subscriptions/manage#subscription=${row.network_event_subscription_id}&token=x`
    const claimed = await run_cli(
      ['subscriptions', 'claim', network_event_subscription_id],
      [claimer_key.private_key, other_link]
    )
    expect(claimed.code).to.equal(1)
    expect(claimed.stderr).to.include('different subscription')
  })

  it('refuses a malformed subscription id before reading the key', async () => {
    const { code, stdout, stderr } = await run_cli(
      ['subscriptions', 'delete', 'not-a-uuid'],
      []
    )
    expect(code).to.equal(1)
    expect(stderr).to.include('must be a UUID')
    expect(stdout + stderr).to.not.include('Private key')
  })
})

describe('CLI management token input', () => {
  it('reads the token from a manage link, its fragment or the bare token', () => {
    // base-secret-scan: declared-fixture
    const link =
      'https://nano.community/network-events/subscriptions/manage#subscription=0b6f3c1e-5d2a-4f7b-9c8e-1a2b3c4d5e6f&token=abc_DEF-123'
    const from_link = {
      token: 'abc_DEF-123',
      network_event_subscription_id: '0b6f3c1e-5d2a-4f7b-9c8e-1a2b3c4d5e6f'
    }
    expect(read_management_link(link)).to.deep.equal(from_link)
    expect(read_management_link(link.split('#')[1])).to.deep.equal(from_link)
    expect(read_management_link(' abc_DEF-123 ')).to.deep.equal({
      token: 'abc_DEF-123'
    })
    expect(read_management_link('')).to.deep.equal({ token: '' })
  })
})
