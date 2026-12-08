/* global describe it before after */
import chai from 'chai'
import http from 'http'

import encode_nano_address from '#common/encode-nano-address.mjs'
import {
  FETCH_CLASSES,
  SETTLED_AGE_MS,
  classify_root_resolution_fetches,
  post_read_only_rpc,
  to_classified_fetch
} from '#root/scripts/classify-root-resolution-fetches.mjs'

const expect = chai.expect

const FIRST_VOTE_AT_MS = Date.UTC(2026, 11, 7, 22, 30)
const WINDOW_STARTED_AT_MS = FIRST_VOTE_AT_MS - 20 * 1000
const ZERO_HASH = '0'.repeat(64)
const hash = (pattern) => pattern.repeat(64 / pattern.length)

// The node reports local_timestamp in seconds.
const stored_before_first_vote = (age_ms) =>
  String((FIRST_VOTE_AT_MS - age_ms) / 1000)
const OLD_TIMESTAMP = stored_before_first_vote(100 * 24 * 60 * 60 * 1000)
const RECENT_TIMESTAMP = stored_before_first_vote(60 * 1000)

const OPEN_ROOT = hash('9')
const FAILING_OPEN_ROOT = hash('1a')
const account_of = (root) =>
  encode_nano_address({ public_key_buf: Buffer.from(root, 'hex') })

// What the stub full node holds: hash -> blocks_info fields.
const FULL_NODE_BLOCKS = {
  [hash('1')]: { confirmed: 'true', local_timestamp: OLD_TIMESTAMP },
  [hash('2')]: { confirmed: 'true', local_timestamp: RECENT_TIMESTAMP },
  // Old but unconfirmed: not settled.
  [hash('12')]: { confirmed: 'false', local_timestamp: OLD_TIMESTAMP },
  // Exactly the settled age before the first vote, then one second more.
  [hash('13')]: {
    confirmed: 'true',
    local_timestamp: stored_before_first_vote(SETTLED_AGE_MS)
  },
  [hash('14')]: {
    confirmed: 'true',
    local_timestamp: stored_before_first_vote(SETTLED_AGE_MS + 1000)
  },
  // Settled only against the fetch start, 5 s after the first vote.
  [hash('15')]: {
    confirmed: 'true',
    local_timestamp: stored_before_first_vote(SETTLED_AGE_MS - 2000)
  },
  // Predecessors of the absent fetched blocks, and what follows them.
  [hash('a')]: { successor: hash('b'), local_timestamp: OLD_TIMESTAMP },
  [hash('b')]: { local_timestamp: OLD_TIMESTAMP },
  [hash('c')]: { successor: hash('d'), local_timestamp: OLD_TIMESTAMP },
  [hash('d')]: { local_timestamp: RECENT_TIMESTAMP },
  [hash('e')]: { local_timestamp: OLD_TIMESTAMP },
  [hash('7')]: { confirmed: 'true', local_timestamp: RECENT_TIMESTAMP },
  // The open block the node holds for OPEN_ROOT's account.
  [hash('f')]: { local_timestamp: OLD_TIMESTAMP }
}

const build_record = ({
  block_hash,
  is_resolved = true,
  previous,
  root = previous,
  first_vote_at_ms = FIRST_VOTE_AT_MS,
  window_started_at_ms = WINDOW_STARTED_AT_MS,
  attempt_outcome = is_resolved ? 'block_returned' : 'block_not_held'
}) => ({
  block_hash,
  is_resolved,
  first_vote_at_ms,
  requested_at_ms: FIRST_VOTE_AT_MS + 5000,
  completed_at_ms: FIRST_VOTE_AT_MS + 5200,
  principal_votes: [],
  maximum_vote_bundle_size: 1,
  fetch_attempts: [{ peer_node_id: 'node_1one', attempt_outcome }],
  fetch_log_window_started_at_ms: window_started_at_ms,
  ...(is_resolved && { root, previous, block_source: 'requested' })
})

// Every class, with the edges of the settled-age rule, each record in its
// own cap window. The fork of the sample comes in two parts: an unresolved
// base (hash 8) and a resolved successor (hash 6) whose previous is that
// base.
const RECORDS = [
  build_record({ block_hash: hash('1'), previous: hash('e') }),
  build_record({ block_hash: hash('14'), previous: hash('e') }),
  build_record({
    block_hash: hash('15'),
    previous: hash('e'),
    first_vote_at_ms: null
  }),
  build_record({ block_hash: hash('2'), previous: hash('e') }),
  build_record({ block_hash: hash('12'), previous: hash('e') }),
  build_record({ block_hash: hash('13'), previous: hash('e') }),
  build_record({ block_hash: hash('3'), previous: hash('a') }),
  build_record({ block_hash: hash('9'), previous: ZERO_HASH, root: OPEN_ROOT }),
  build_record({ block_hash: hash('4'), previous: hash('c') }),
  build_record({ block_hash: hash('6'), previous: hash('8') }),
  build_record({ block_hash: hash('16'), previous: hash('17') }),
  build_record({ block_hash: hash('5'), previous: hash('e') }),
  build_record({ block_hash: hash('7'), is_resolved: false }),
  build_record({
    block_hash: hash('8'),
    is_resolved: false,
    attempt_outcome: 'timed_out'
  })
].map((record, index) => ({
  ...record,
  fetch_log_window_started_at_ms: WINDOW_STARTED_AT_MS - index * 60 * 1000
}))

describe('classify-root-resolution-fetches', () => {
  let server
  let rpc_url
  const received_actions = []

  before(async () => {
    server = http.createServer((request, response) => {
      let body = ''
      request.on('data', (chunk) => (body += chunk))
      request.on('end', () => {
        const { action, hashes, account, include_not_found } = JSON.parse(body)
        received_actions.push(action)
        let reply
        if (action === 'blocks_info') {
          expect(include_not_found).to.equal('true')
          const blocks = {}
          const blocks_not_found = []
          for (const block_hash of hashes) {
            const block = FULL_NODE_BLOCKS[block_hash.toLowerCase()]
            if (!block) {
              blocks_not_found.push(block_hash)
              continue
            }
            blocks[block_hash] = {
              confirmed: 'false',
              successor: ZERO_HASH,
              ...block
            }
          }
          reply = { blocks, blocks_not_found }
        } else if (action === 'account_info') {
          if (account === account_of(OPEN_ROOT)) {
            reply = { open_block: hash('f').toUpperCase() }
          } else if (account === account_of(FAILING_OPEN_ROOT)) {
            reply = { error: 'Internal server error' }
          } else {
            reply = { error: 'Account not found' }
          }
        } else {
          reply = { error: 'unexpected action' }
        }
        response.end(JSON.stringify(reply))
      })
    })
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
    rpc_url = `http://127.0.0.1:${server.address().port}`
  })

  after(() => server.close())

  const classify = (records) =>
    classify_root_resolution_fetches({
      rpc_url,
      fetches: records.map(to_classified_fetch)
    })

  it('puts each fixture record in its class', async () => {
    const report = await classify(RECORDS)

    expect(report.record_count).to.equal(RECORDS.length)
    expect(report.examples_by_class).to.deep.equal({
      [FETCH_CLASSES.RESOLVED_OLD_BLOCK_REVOTE]: [
        hash('1'),
        hash('14'),
        hash('15')
      ],
      [FETCH_CLASSES.RESOLVED_LIVE_BLOCK]: [hash('2'), hash('12'), hash('13')],
      [FETCH_CLASSES.RESOLVED_FORK_OF_SETTLED_HISTORY]: [hash('3'), hash('9')],
      [FETCH_CLASSES.RESOLVED_LIVE_FORK]: [hash('4')],
      [FETCH_CLASSES.RESOLVED_PREVIOUS_ABSENT_FROM_FULL_NODE]: [
        hash('6'),
        hash('16')
      ],
      [FETCH_CLASSES.RESOLVED_ABSENT_FROM_FULL_NODE]: [hash('5')],
      [FETCH_CLASSES.UNRESOLVED_HELD_BY_FULL_NODE]: [hash('7')],
      [FETCH_CLASSES.UNRESOLVED_ABSENT_FROM_FULL_NODE]: [hash('8')]
    })
    expect(
      Object.values(report.counts_by_class).reduce((sum, n) => sum + n, 0)
    ).to.equal(RECORDS.length)
    expect(report.counts_by_hour['2026-12-07T22']).to.deep.equal(
      report.counts_by_class
    )
    expect(
      report.attempt_outcomes_by_class[
        FETCH_CLASSES.UNRESOLVED_ABSENT_FROM_FULL_NODE
      ]
    ).to.deep.equal({ timed_out: 1 })
    expect(report.previous_absent).to.deep.equal([
      {
        block_hash: hash('6'),
        previous: hash('8'),
        is_previous_unresolved_record: true
      },
      {
        block_hash: hash('16'),
        previous: hash('17'),
        is_previous_unresolved_record: false
      }
    ])
    expect(report.capped_windows).to.deep.equal({
      resolved: [],
      unresolved: []
    })
    expect(new Set(received_actions)).to.deep.equal(
      new Set(['blocks_info', 'account_info'])
    )
  })

  it('names the fetch-log windows that reached their cap', async () => {
    const full_window_started_at_ms = WINDOW_STARTED_AT_MS + 60 * 1000
    const records = [
      ...Array.from({ length: 10 }, () =>
        build_record({
          block_hash: hash('2'),
          previous: hash('e'),
          window_started_at_ms: full_window_started_at_ms
        })
      ),
      ...Array.from({ length: 9 }, () =>
        build_record({ block_hash: hash('2'), previous: hash('e') })
      )
    ]

    const report = await classify(records)

    expect(report.capped_windows).to.deep.equal({
      resolved: [new Date(full_window_started_at_ms).toISOString()],
      unresolved: []
    })
  })

  it('stops on an account_info error other than an unknown account', async () => {
    let error
    try {
      await classify([
        build_record({
          block_hash: hash('1b'),
          previous: ZERO_HASH,
          root: FAILING_OPEN_ROOT
        })
      ])
    } catch (caught) {
      error = caught
    }
    expect(error?.message).to.match(/account_info failed/)
  })

  it('refuses any RPC action outside the read-only allowlist without sending it', async () => {
    const sent_count = received_actions.length
    for (const action of ['stop', 'work_peers', 'send']) {
      let error
      try {
        await post_read_only_rpc({ rpc_url, action })
      } catch (caught) {
        error = caught
      }
      expect(error?.message).to.match(/not read-only/)
    }
    expect(received_actions.length).to.equal(sent_count)
  })
})
