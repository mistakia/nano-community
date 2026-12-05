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
  create_root_resolution_state,
  record_vote_for_root_resolution,
  drain_root_resolution_queue,
  prune_root_resolution_state,
  get_root_resolution_counts
} from '#libs-server/network-observer/resolve-vote-roots.mjs'

const expect = chai.expect

const START_MS = 1_800_000_000_000
const ROOT = 'a'.repeat(64)
const HASH_ONE = '1'.repeat(64)
const HASH_TWO = '2'.repeat(64)
const REPRESENTATIVE_ACCOUNT = `nano_1${'1'.repeat(59)}`

const build_block = (block_hash, { root = ROOT, offset_ms = 0 } = {}) => ({
  block_hash,
  root,
  account: REPRESENTATIVE_ACCOUNT,
  previous: root,
  representative: REPRESENTATIVE_ACCOUNT,
  is_epoch: false,
  peer_address: '::ffff:10.0.0.2',
  peer_port: 7075,
  peer_node_id: 'node_1two',
  received_at_ms: START_MS + offset_ms + 120,
  requested_at_ms: START_MS + offset_ms
})

const build_vote = ({ block_hashes, offset_ms = 0 }) => ({
  representative_account: REPRESENTATIVE_ACCOUNT,
  block_hashes,
  is_final: true,
  vote_timestamp_ms: null,
  vote_hash: `${block_hashes[0].slice(0, 8)}final`,
  peer_address: '::ffff:10.0.0.1',
  peer_node_id: 'node_1one',
  received_at_ms: START_MS + offset_ms
})

// A node whose request_block calls are settled by the test.
const create_stub_node = () => {
  const requests = new Map()
  return {
    requests,
    request_block: ({ block_hash }) =>
      new Promise((resolve) => requests.set(block_hash, resolve)),
    settle: async (block_hash, block) => {
      requests.get(block_hash)(block)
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
    network_events: []
  }
  harness.drain = (now_ms) =>
    drain_root_resolution_queue({
      state: harness.state,
      node: harness.node,
      fork_index: harness.fork_index,
      vote_conflicts: harness.vote_conflicts,
      on_network_events: (network_events) =>
        harness.network_events.push(...network_events),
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
        return null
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
      on_network_events: () => {}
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
})
