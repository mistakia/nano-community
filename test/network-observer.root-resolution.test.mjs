/* global describe it */
import chai from 'chai'

import {
  create_fork_index,
  record_published_block,
  lookup_root
} from '#libs-server/network-observer/index-block-forks.mjs'
import { create_vote_conflict_state } from '#libs-server/network-observer/detect-representative-votes-conflicting.mjs'
import {
  ROOT_RESOLUTION_FETCH_DELAY_MS,
  ROOT_RESOLUTION_MAXIMUM_FETCHES_PER_SECOND,
  ROOT_RESOLUTION_QUEUE_MAXIMUM,
  UNRESOLVED_FETCH_LOG_MAXIMUM_PER_MINUTE,
  RESOLVED_FETCH_LOG_MAXIMUM_PER_MINUTE,
  create_root_resolution_state,
  record_vote_for_root_resolution,
  drain_root_resolution_queue,
  prune_root_resolution_state,
  get_root_resolution_counts,
  stop_root_resolution
} from '#libs-server/network-observer/resolve-vote-roots.mjs'

const expect = chai.expect

// Ahead of the real clock: a completed fetch re-drains on Date.now(), which
// must never find a fixture hash due.
const START_MS = 4_000_000_000_000
const ROOT = 'a'.repeat(64)
const HASH_ONE = '1'.repeat(64)
const HASH_TWO = '2'.repeat(64)
const REPRESENTATIVE_ACCOUNT = `nano_1${'1'.repeat(59)}`

const PREVIOUS = 'b'.repeat(64)

const build_block = (block_hash, { root = ROOT, offset_ms = 0 } = {}) => ({
  block_hash,
  root,
  account: REPRESENTATIVE_ACCOUNT,
  previous: PREVIOUS,
  representative: REPRESENTATIVE_ACCOUNT,
  is_epoch: false,
  peer_address: '::ffff:10.0.0.2',
  peer_port: 7075,
  peer_node_id: 'node_1two',
  received_at_ms: START_MS + offset_ms + 120,
  requested_at_ms: START_MS + offset_ms
})

const build_vote = ({
  block_hashes,
  offset_ms = 0,
  representative_account = REPRESENTATIVE_ACCOUNT,
  is_final = true
}) => ({
  representative_account,
  block_hashes,
  is_final,
  is_rebroadcast: false,
  vote_timestamp_ms: null,
  vote_hash: `${block_hashes[0].slice(0, 8)}final`,
  peer_address: '::ffff:10.0.0.1',
  peer_node_id: 'node_1one',
  received_at_ms: START_MS + offset_ms
})

const NOT_HELD_ATTEMPTS = [
  { peer_node_id: 'node_1two', attempt_outcome: 'block_not_held' }
]
const RETURNED_ATTEMPTS = [
  { peer_node_id: 'node_1two', attempt_outcome: 'block_returned' }
]

// A node whose request_block calls are settled by the test with a block
// event, or null for none.
const create_stub_node = () => {
  const requests = new Map()
  return {
    requests,
    request_block: ({ block_hash }) =>
      new Promise((resolve) => requests.set(block_hash, resolve)),
    settle: async (
      block_hash,
      block_event,
      fetch_attempts = block_event ? RETURNED_ATTEMPTS : NOT_HELD_ATTEMPTS
    ) => {
      requests.get(block_hash)({ block_event, fetch_attempts })
      requests.delete(block_hash)
      // Let the completion and its re-drain run.
      await new Promise((resolve) => setImmediate(resolve))
    }
  }
}

const create_harness = () => {
  const harness = {
    state: create_root_resolution_state(),
    fork_index: create_fork_index(),
    vote_conflicts: create_vote_conflict_state(),
    node: create_stub_node(),
    network_events: [],
    root_resolution_fetches: []
  }
  harness.drain = (now_ms) =>
    drain_root_resolution_queue({
      state: harness.state,
      node: harness.node,
      fork_index: harness.fork_index,
      vote_conflicts: harness.vote_conflicts,
      on_network_events: (network_events) =>
        harness.network_events.push(...network_events),
      on_root_resolution_fetch: (root_resolution_fetch) =>
        harness.root_resolution_fetches.push(root_resolution_fetch),
      now_ms
    })
  // Records a vote, then drains once the fetch delay has passed.
  harness.record = (
    vote,
    { drain_at_ms = vote.received_at_ms + ROOT_RESOLUTION_FETCH_DELAY_MS } = {}
  ) => {
    record_vote_for_root_resolution({
      state: harness.state,
      fork_index: harness.fork_index,
      vote
    })
    harness.drain(drain_at_ms)
  }
  return harness
}

describe('network observer root resolution', () => {
  it('replays buffered votes into a conflict once both hashes resolve to one root', async () => {
    const harness = create_harness()
    harness.record(build_vote({ block_hashes: [HASH_ONE] }))
    harness.record(build_vote({ block_hashes: [HASH_TWO], offset_ms: 10 }))
    expect([...harness.node.requests.keys()]).to.deep.equal([
      HASH_ONE,
      HASH_TWO
    ])

    await harness.node.settle(HASH_ONE, build_block(HASH_ONE))
    expect(harness.network_events).to.deep.equal([])
    await harness.node.settle(HASH_TWO, build_block(HASH_TWO))

    const types = harness.network_events.map(
      ({ network_event_type }) => network_event_type
    )
    expect(types).to.deep.equal([
      'block_fork_detected',
      'representative_votes_conflicting'
    ])
    const [fork, conflict] = harness.network_events
    expect(fork.evidence.block_source).to.equal('requested')
    expect(conflict.severity).to.equal('critical')
    expect(conflict.evidence.root).to.equal(ROOT)
    expect(conflict.evidence.conflicting_block_hashes).to.deep.equal([
      HASH_ONE,
      HASH_TWO
    ])

    const counts = get_root_resolution_counts({ state: harness.state })
    expect(counts).to.include({
      requested_count: 2,
      resolved_count: 2,
      unresolved_count: 0,
      in_flight_count: 0,
      queue_depth: 0,
      latency_p50_ms: 120,
      latency_p99_ms: 120
    })
    expect(
      get_root_resolution_counts({ state: harness.state }).latency_p50_ms
    ).to.equal(null)
  })

  it('counts a hash resolved when it is published while its fetch returns null', async () => {
    const harness = create_harness()
    harness.record(build_vote({ block_hashes: [HASH_ONE] }))
    record_published_block({
      fork_index: harness.fork_index,
      block: build_block(HASH_ONE),
      block_source: 'published'
    })
    await harness.node.settle(HASH_ONE, null)

    expect(get_root_resolution_counts({ state: harness.state })).to.include({
      resolved_count: 1,
      unresolved_count: 0
    })
    expect(harness.state.held_votes_by_hash.size).to.equal(0)
  })

  it('does not queue a second vote for a hash whose fetch found nothing', async () => {
    const harness = create_harness()
    harness.record(build_vote({ block_hashes: [HASH_ONE] }))
    await harness.node.settle(HASH_ONE, null)
    harness.record(build_vote({ block_hashes: [HASH_ONE], offset_ms: 1000 }))

    expect(harness.node.requests.size).to.equal(0)
    expect(harness.state.held_votes_by_hash.size).to.equal(0)
    expect(get_root_resolution_counts({ state: harness.state })).to.include({
      requested_count: 1,
      unresolved_count: 1
    })
  })

  it('caps fetches in flight and drops the oldest queued hash past a full queue', () => {
    const harness = create_harness()
    const total = 64 + ROOT_RESOLUTION_QUEUE_MAXIMUM + 2
    for (let index = 0; index < total; index++) {
      harness.record(
        build_vote({ block_hashes: [index.toString(16).padStart(64, '0')] })
      )
    }

    expect(harness.node.requests.size).to.equal(64)
    expect(get_root_resolution_counts({ state: harness.state })).to.include({
      in_flight_count: 64,
      queue_depth: ROOT_RESOLUTION_QUEUE_MAXIMUM,
      queue_dropped_count: 2
    })
    const oldest_queued = (64).toString(16).padStart(64, '0')
    const newest = (total - 1).toString(16).padStart(64, '0')
    expect(harness.state.queued_hashes.has(oldest_queued)).to.equal(false)
    expect(harness.state.held_votes_by_hash.has(oldest_queued)).to.equal(false)
    expect(harness.state.queued_hashes.has(newest)).to.equal(true)
  })

  it('waits the fetch delay after the first vote before fetching', () => {
    const harness = create_harness()
    const vote = build_vote({ block_hashes: [HASH_ONE] })
    harness.record(vote, {
      drain_at_ms: vote.received_at_ms + ROOT_RESOLUTION_FETCH_DELAY_MS - 1
    })
    expect(harness.node.requests.size).to.equal(0)
    expect(harness.state.queued_hashes.size).to.equal(1)

    harness.drain(vote.received_at_ms + ROOT_RESOLUTION_FETCH_DELAY_MS)
    expect([...harness.node.requests.keys()]).to.deep.equal([HASH_ONE])
  })

  it('starts at most the per-second fetch rate within one second', async () => {
    const state = create_root_resolution_state()
    const fork_index = create_fork_index()
    let request_count = 0
    // A node that answers at once, so the in-flight cap never binds.
    const node = {
      request_block: async () => {
        request_count += 1
        return { block_event: null, fetch_attempts: [] }
      }
    }
    const queued_at_ms = Date.now() - 10 * ROOT_RESOLUTION_FETCH_DELAY_MS
    for (let index = 0; index < 300; index++) {
      record_vote_for_root_resolution({
        state,
        fork_index,
        vote: build_vote({
          block_hashes: [index.toString(16).padStart(64, '0')],
          offset_ms: queued_at_ms - START_MS
        })
      })
    }
    drain_root_resolution_queue({
      state,
      node,
      fork_index,
      vote_conflicts: create_vote_conflict_state(),
      on_network_events: () => {},
      on_root_resolution_fetch: () => {}
    })
    for (let tick = 0; tick < 20; tick++) {
      await new Promise((resolve) => setImmediate(resolve))
    }

    expect(request_count).to.equal(ROOT_RESOLUTION_MAXIMUM_FETCHES_PER_SECOND)
    expect(state.queued_hashes.size).to.equal(
      300 - ROOT_RESOLUTION_MAXIMUM_FETCHES_PER_SECOND
    )
  })

  it('skips hashes whose root is already known', () => {
    const harness = create_harness()
    record_published_block({
      fork_index: harness.fork_index,
      block: build_block(HASH_ONE),
      block_source: 'published'
    })
    harness.record(build_vote({ block_hashes: [HASH_ONE] }))
    expect(harness.node.requests.size).to.equal(0)
    expect(
      lookup_root({ fork_index: harness.fork_index, block_hash: HASH_ONE })
    ).to.not.equal(null)
  })

  it('forgets held votes and attempted hashes after ten minutes', async () => {
    const harness = create_harness()
    harness.record(build_vote({ block_hashes: [HASH_ONE] }))
    await harness.node.settle(HASH_ONE, null)
    harness.record(build_vote({ block_hashes: [HASH_TWO] }))

    // Votes carry START_MS; fetch start times come from the real clock.
    prune_root_resolution_state({
      state: harness.state,
      now_ms: Math.max(Date.now(), START_MS) + 11 * 60 * 1000
    })
    expect(harness.state.requested_at_ms.has(HASH_ONE)).to.equal(false)
    // HASH_TWO is in flight, so its attempt stands; its vote is old and goes.
    expect(harness.state.requested_at_ms.has(HASH_TWO)).to.equal(true)
    expect(harness.state.held_votes_by_hash.size).to.equal(0)
  })

  it('drops and counts a queued hash whose held votes have all expired', () => {
    const harness = create_harness()
    for (let index = 0; index < 65; index++) {
      harness.record(
        build_vote({ block_hashes: [index.toString(16).padStart(64, '0')] })
      )
    }
    const queued = (64).toString(16).padStart(64, '0')
    expect(harness.state.queued_hashes.has(queued)).to.equal(true)

    prune_root_resolution_state({
      state: harness.state,
      now_ms: Math.max(Date.now(), START_MS) + 11 * 60 * 1000
    })
    expect(harness.state.queued_hashes.size).to.equal(0)
    expect(
      get_root_resolution_counts({ state: harness.state }).queue_dropped_count
    ).to.equal(1)
  })

  describe('fetch log', () => {
    // Records votes for count distinct hashes, each with its own fetch.
    const record_hashes = (harness, count, first_index = 0) => {
      const block_hashes = []
      for (let index = first_index; index < first_index + count; index++) {
        const block_hash = index.toString(16).padStart(64, '0')
        block_hashes.push(block_hash)
        harness.record(build_vote({ block_hashes: [block_hash] }))
      }
      return block_hashes
    }

    // Settles each hash's fetch with build_block_event(hash). A hash still
    // queued behind the in-flight cap is started by a drain a second later
    // than the last, so the per-second rate never binds.
    const settle_hashes = async (harness, block_hashes, build_block_event) => {
      let drain_at_ms = START_MS + ROOT_RESOLUTION_FETCH_DELAY_MS
      for (const block_hash of block_hashes) {
        if (!harness.node.requests.has(block_hash)) {
          drain_at_ms += 1000
          harness.drain(drain_at_ms)
        }
        await harness.node.settle(block_hash, build_block_event(block_hash))
      }
    }

    it('logs an unresolved fetch with its voters, first vote and attempts', async () => {
      const harness = create_harness()
      harness.record(build_vote({ block_hashes: [HASH_ONE, HASH_TWO] }), {
        drain_at_ms: START_MS
      })
      harness.record(
        build_vote({
          block_hashes: [HASH_ONE],
          representative_account: `nano_3${'3'.repeat(59)}`,
          is_final: false,
          offset_ms: 10
        }),
        { drain_at_ms: START_MS + ROOT_RESOLUTION_FETCH_DELAY_MS }
      )
      const fetch_attempts = [
        { peer_node_id: 'node_1two', attempt_outcome: 'block_not_held' },
        { peer_node_id: 'node_1three', attempt_outcome: 'timed_out' }
      ]
      await harness.node.settle(HASH_ONE, null, fetch_attempts)

      const [root_resolution_fetch] = harness.root_resolution_fetches
      expect(root_resolution_fetch).to.deep.include({
        block_hash: HASH_ONE,
        is_resolved: false,
        first_vote_at_ms: START_MS,
        requested_at_ms: harness.state.requested_at_ms.get(HASH_ONE),
        principal_votes: [
          {
            representative_account: REPRESENTATIVE_ACCOUNT,
            is_final: true,
            is_rebroadcast: false
          },
          {
            representative_account: `nano_3${'3'.repeat(59)}`,
            is_final: false,
            is_rebroadcast: false
          }
        ],
        maximum_vote_bundle_size: 2,
        fetch_attempts,
        fetch_log_window_started_at_ms: harness.state.minute.started_at_ms
      })
      expect(root_resolution_fetch.completed_at_ms).to.be.a('number')
      expect(root_resolution_fetch).to.not.have.property('root')
    })

    it('logs a resolved fetch with the root, previous and source of the fetched block', async () => {
      const harness = create_harness()
      harness.record(build_vote({ block_hashes: [HASH_ONE] }))
      await harness.node.settle(HASH_ONE, build_block(HASH_ONE))

      expect(harness.root_resolution_fetches[0]).to.deep.include({
        is_resolved: true,
        root: ROOT,
        previous: PREVIOUS,
        block_source: 'requested',
        fetch_attempts: RETURNED_ATTEMPTS
      })
    })

    it('takes the root, previous and source from the publish that resolved the hash first', async () => {
      const harness = create_harness()
      harness.record(build_vote({ block_hashes: [HASH_ONE] }))
      record_published_block({
        fork_index: harness.fork_index,
        block: build_block(HASH_ONE),
        block_source: 'published'
      })
      await harness.node.settle(HASH_ONE, null)

      expect(harness.root_resolution_fetches[0]).to.deep.include({
        is_resolved: true,
        root: ROOT,
        previous: PREVIOUS,
        block_source: 'published',
        fetch_attempts: NOT_HELD_ATTEMPTS
      })
    })

    it('counts records past the per-minute caps as skipped, then resets the caps each minute', async () => {
      const harness = create_harness()
      const unresolved_hashes = record_hashes(
        harness,
        UNRESOLVED_FETCH_LOG_MAXIMUM_PER_MINUTE + 1
      )
      await settle_hashes(harness, unresolved_hashes, () => null)
      const resolved_hashes = record_hashes(
        harness,
        RESOLVED_FETCH_LOG_MAXIMUM_PER_MINUTE + 1,
        unresolved_hashes.length
      )
      await settle_hashes(harness, resolved_hashes, (block_hash) =>
        build_block(block_hash)
      )

      expect(harness.root_resolution_fetches.length).to.equal(
        UNRESOLVED_FETCH_LOG_MAXIMUM_PER_MINUTE +
          RESOLVED_FETCH_LOG_MAXIMUM_PER_MINUTE
      )
      expect(get_root_resolution_counts({ state: harness.state })).to.include({
        unresolved_fetch_log_skipped_count: 1,
        resolved_fetch_log_skipped_count: 1
      })

      const [block_hash] = record_hashes(
        harness,
        1,
        unresolved_hashes.length + resolved_hashes.length
      )
      await harness.node.settle(block_hash, null)
      expect(harness.root_resolution_fetches.at(-1).block_hash).to.equal(
        block_hash
      )
      expect(get_root_resolution_counts({ state: harness.state })).to.include({
        unresolved_fetch_log_skipped_count: 1
      })
    })

    it('counts attempts by outcome for the minute and resets them', async () => {
      const harness = create_harness()
      harness.record(build_vote({ block_hashes: [HASH_ONE] }))
      harness.record(build_vote({ block_hashes: [HASH_TWO] }))
      await harness.node.settle(HASH_ONE, null, [
        { peer_node_id: 'node_1two', attempt_outcome: 'timed_out' },
        { peer_node_id: 'node_1three', attempt_outcome: 'block_not_held' }
      ])
      await harness.node.settle(HASH_TWO, build_block(HASH_TWO), [
        { peer_node_id: 'node_1two', attempt_outcome: 'timed_out' },
        { peer_node_id: 'node_1three', attempt_outcome: 'block_returned' }
      ])

      expect(
        get_root_resolution_counts({ state: harness.state })
          .fetch_attempts_by_outcome
      ).to.deep.equal({ timed_out: 2, block_not_held: 1, block_returned: 1 })
      expect(
        get_root_resolution_counts({ state: harness.state })
          .fetch_attempts_by_outcome
      ).to.deep.equal({})
    })

    it('neither logs nor starts a fetch once stopped', async () => {
      const harness = create_harness()
      harness.record(build_vote({ block_hashes: [HASH_ONE] }))
      stop_root_resolution({ state: harness.state })
      await harness.node.settle(HASH_ONE, null, [
        { peer_node_id: 'node_1two', attempt_outcome: 'node_stopped' }
      ])
      harness.record(build_vote({ block_hashes: [HASH_TWO] }))

      expect(harness.root_resolution_fetches).to.deep.equal([])
      expect(harness.node.requests.size).to.equal(0)
    })
  })
})
