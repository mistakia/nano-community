/* global describe it */
import chai from 'chai'

import {
  create_fork_index,
  record_published_block,
  record_final_vote
} from '#libs-server/network-observer/index-block-forks.mjs'
import {
  FORK_PROBE_MAXIMUM_ROOTS_PER_ROUND,
  FORK_PROBE_MAXIMUM_WAIT_MS,
  FORK_PROBE_MINIMUM_FINAL_VOTE_AGE_MS,
  create_fork_probe_state,
  record_fork_for_probe,
  probe_pending_forks,
  prune_fork_probe_state,
  get_fork_probe_counts
} from '#libs-server/network-observer/probe-fork-votes.mjs'

const expect = chai.expect

const START_MS = 1_800_000_000_000
const ROOT = 'a'.repeat(64)
const HASH_ONE = '1'.repeat(64)
const HASH_TWO = '2'.repeat(64)
const HASH_THREE = '3'.repeat(64)
const PEER_ONE = 'node_1one'
const PEER_TWO = 'node_1two'

const build_block = (block_hash) => ({
  block_hash,
  root: ROOT,
  account: `nano_1${'1'.repeat(59)}`,
  previous: ROOT,
  representative: `nano_1${'1'.repeat(59)}`,
  is_epoch: false,
  peer_address: '::ffff:10.0.0.1',
  peer_port: 7075,
  peer_node_id: PEER_ONE,
  received_at_ms: START_MS
})

// A node with two peers that records every confirm_req; PEER_ONE replies.
const create_stub_node = () => {
  const requests = []
  return {
    requests,
    get_peers: () => [
      { peer_node_id: PEER_ONE, peer_address: '::ffff:10.0.0.1' },
      { peer_node_id: PEER_TWO, peer_address: '::ffff:10.0.0.2' }
    ],
    request_votes_from_peer: async (request) => {
      requests.push(request)
      return {
        requested_at_ms: START_MS,
        votes: request.peer_node_id === PEER_ONE ? [{}] : []
      }
    }
  }
}

const index_fork = (fork_index, block_hashes) => {
  const network_events = []
  for (const block_hash of block_hashes) {
    network_events.push(
      ...record_published_block({
        fork_index,
        block: build_block(block_hash),
        block_source: 'published'
      })
    )
  }
  return network_events
}

describe('network observer fork probe', () => {
  it('probes a forked root once its first final vote is a minute old, every hash to every peer', async () => {
    const fork_index = create_fork_index()
    const state = create_fork_probe_state()
    const node = create_stub_node()
    const [fork] = index_fork(fork_index, [HASH_ONE, HASH_TWO])
    record_fork_for_probe({ state, network_event: fork })

    // No final vote yet: not probed.
    await probe_pending_forks({ state, fork_index, node, now_ms: START_MS })
    record_final_vote({
      fork_index,
      block_hash: HASH_TWO,
      received_at_ms: START_MS
    })
    const just_short_ms = START_MS + FORK_PROBE_MINIMUM_FINAL_VOTE_AGE_MS - 1
    await probe_pending_forks({
      state,
      fork_index,
      node,
      now_ms: just_short_ms
    })
    expect(node.requests).to.have.length(0)

    const probed = await probe_pending_forks({
      state,
      fork_index,
      node,
      now_ms: START_MS + FORK_PROBE_MINIMUM_FINAL_VOTE_AGE_MS
    })
    expect(probed).to.deep.equal([ROOT])
    expect(node.requests.map(({ peer_node_id }) => peer_node_id)).to.deep.equal(
      [PEER_ONE, PEER_TWO]
    )
    for (const request of node.requests) {
      expect(request.hash_root_pairs).to.deep.equal([
        { block_hash: HASH_ONE, root: ROOT },
        { block_hash: HASH_TWO, root: ROOT }
      ])
    }
    expect(get_fork_probe_counts({ state })).to.deep.equal({
      probed_root_count: 1,
      replied_peer_count: 1,
      pending_root_count: 0
    })
  })

  it('does not probe a root again on a further fork event', async () => {
    const fork_index = create_fork_index()
    const state = create_fork_probe_state()
    const node = create_stub_node()
    const [fork] = index_fork(fork_index, [HASH_ONE, HASH_TWO])
    record_fork_for_probe({ state, network_event: fork })
    record_final_vote({
      fork_index,
      block_hash: HASH_ONE,
      received_at_ms: START_MS
    })
    const now_ms = START_MS + FORK_PROBE_MINIMUM_FINAL_VOTE_AGE_MS
    await probe_pending_forks({ state, fork_index, node, now_ms })

    const [second_fork] = index_fork(fork_index, [HASH_THREE])
    record_fork_for_probe({ state, network_event: second_fork })
    await probe_pending_forks({
      state,
      fork_index,
      node,
      now_ms: now_ms + 1000
    })

    expect(node.requests).to.have.length(2)
    expect(get_fork_probe_counts({ state }).probed_root_count).to.equal(1)
  })

  it('drops a pending root that leaves the fork index and forgets probed roots after an hour', async () => {
    const fork_index = create_fork_index()
    const state = create_fork_probe_state()
    const node = create_stub_node()
    record_fork_for_probe({
      state,
      network_event: {
        evidence: { root: 'f'.repeat(64), received_at_ms: START_MS }
      }
    })
    await probe_pending_forks({ state, fork_index, node, now_ms: START_MS })
    expect(state.pending_roots.size).to.equal(0)

    state.probed_at_ms.set(ROOT, START_MS)
    prune_fork_probe_state({ state, now_ms: START_MS + 60 * 60 * 1000 })
    expect(state.probed_at_ms.size).to.equal(0)
  })
  it('probes a fork with no known final vote once it has waited five minutes', async () => {
    const fork_index = create_fork_index()
    const state = create_fork_probe_state()
    const node = create_stub_node()
    const [fork] = index_fork(fork_index, [HASH_ONE, HASH_TWO])
    record_fork_for_probe({ state, network_event: fork })

    const just_short_ms = START_MS + FORK_PROBE_MAXIMUM_WAIT_MS - 1
    await probe_pending_forks({
      state,
      fork_index,
      node,
      now_ms: just_short_ms
    })
    expect(node.requests).to.have.length(0)
    await probe_pending_forks({
      state,
      fork_index,
      node,
      now_ms: START_MS + FORK_PROBE_MAXIMUM_WAIT_MS
    })
    expect(node.requests).to.have.length(2)
  })
  it('probes at most the per-round root count and leaves the rest pending', async () => {
    const fork_index = create_fork_index()
    const state = create_fork_probe_state()
    const node = create_stub_node()
    const root_count = FORK_PROBE_MAXIMUM_ROOTS_PER_ROUND + 2
    for (let index = 0; index < root_count; index++) {
      const root = index.toString(16).padStart(64, 'e')
      const block_hashes = ['b1', 'b2'].map(
        (suffix) => `${index.toString(16).padStart(62, '0')}${suffix}`
      )
      for (const block_hash of block_hashes) {
        const [fork] = record_published_block({
          fork_index,
          block: { ...build_block(block_hash), root },
          block_source: 'published'
        })
        if (fork) record_fork_for_probe({ state, network_event: fork })
      }
      record_final_vote({
        fork_index,
        block_hash: block_hashes[0],
        received_at_ms: START_MS
      })
    }
    const now_ms = START_MS + FORK_PROBE_MINIMUM_FINAL_VOTE_AGE_MS

    const first_round = await probe_pending_forks({
      state,
      fork_index,
      node,
      now_ms
    })
    expect(first_round).to.have.length(FORK_PROBE_MAXIMUM_ROOTS_PER_ROUND)
    expect(state.pending_roots.size).to.equal(2)
    const second_round = await probe_pending_forks({
      state,
      fork_index,
      node,
      now_ms: now_ms + 60 * 1000
    })
    expect(second_round).to.have.length(2)
  })
})
