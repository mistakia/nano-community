import { CONFIRMED_PAIR_MINIMUM_AGE_MS } from './index-block-forks.mjs'
import { crawl_representative_peers } from './crawl-representative-peers.mjs'

// Once a forked root has settled, every peer is asked about every hash on it.
// A voting node answers a confirm_req for a hash it lacks with a final vote
// for the block it holds on that root, so each online principal names the
// block it settled on. The replies arrive as vote events and pass through root
// resolution into the conflict detector, so a principal seen voting one block
// that answers for the other is caught with signed votes for both.

// Peers vote only on a cemented or final-voted block, so a root is probed
// once its first final vote is this old.
export const FORK_PROBE_MINIMUM_FINAL_VOTE_AGE_MS =
  CONFIRMED_PAIR_MINIMUM_AGE_MS

// The fork index keeps only the newest final votes, so a fork found after its
// first final vote was evicted is probed once it has waited this long.
export const FORK_PROBE_MAXIMUM_WAIT_MS = 5 * 60 * 1000

// A probed root is not probed again for this long, the fork index retention.
const PROBED_ROOT_RETENTION_MS = 60 * 60 * 1000

// At most this many roots are probed per call, so a burst of forks cannot
// make the observer ask every peer over and over; the rest wait their turn.
export const FORK_PROBE_MAXIMUM_ROOTS_PER_ROUND = 10

// A confirm_req carries at most this many hash and root pairs.
const CONFIRM_REQ_MAXIMUM_PAIR_COUNT = 255

// pending_roots    root -> when its fork was detected, waiting to be probed
// probed_at_ms     root -> when it was probed
export const create_fork_probe_state = () => ({
  pending_roots: new Map(),
  probed_at_ms: new Map(),
  counts: { probed_root_count: 0, replied_peer_count: null }
})

// Takes a block_fork_detected network event. Each root is probed once.
export const record_fork_for_probe = ({ state, network_event }) => {
  const { root } = network_event.evidence
  if (state.probed_at_ms.has(root) || state.pending_roots.has(root)) return
  state.pending_roots.set(root, network_event.evidence.received_at_ms)
}

const get_first_final_vote_at_ms = ({ fork_index, block_hashes }) => {
  let first_ms = null
  for (const block_hash of block_hashes) {
    const voted_at_ms = fork_index.final_voted_at_ms.get(block_hash)
    if (
      voted_at_ms !== undefined &&
      (first_ms === null || voted_at_ms < first_ms)
    )
      first_ms = voted_at_ms
  }
  return first_ms
}

// Probes each pending root whose first final vote is old enough, or that has
// waited FORK_PROBE_MAXIMUM_WAIT_MS, with one crawl per root and at most
// FORK_PROBE_MAXIMUM_ROOTS_PER_ROUND roots, and resolves
// once every crawl is done. A pending root that leaves the fork index before
// it is probed is dropped.
export const probe_pending_forks = async ({
  state,
  fork_index,
  node,
  now_ms,
  timeout_ms
}) => {
  const due_roots = []
  for (const [root, detected_at_ms] of state.pending_roots) {
    if (due_roots.length >= FORK_PROBE_MAXIMUM_ROOTS_PER_ROUND) break
    const block_hashes = fork_index.hashes_by_root.get(root)
    if (!block_hashes) {
      state.pending_roots.delete(root)
      continue
    }
    const first_final_vote_at_ms = get_first_final_vote_at_ms({
      fork_index,
      block_hashes
    })
    const is_settled =
      first_final_vote_at_ms !== null &&
      now_ms - first_final_vote_at_ms >= FORK_PROBE_MINIMUM_FINAL_VOTE_AGE_MS
    if (!is_settled && now_ms - detected_at_ms < FORK_PROBE_MAXIMUM_WAIT_MS)
      continue
    state.pending_roots.delete(root)
    state.probed_at_ms.set(root, now_ms)
    state.counts.probed_root_count += 1
    due_roots.push({
      root,
      hash_root_pairs: block_hashes.map((block_hash) => ({ block_hash, root }))
    })
  }

  await Promise.all(
    due_roots.map(async ({ hash_root_pairs }) => {
      const replied_peer_node_ids = new Set()
      for (
        let start = 0;
        start < hash_root_pairs.length;
        start += CONFIRM_REQ_MAXIMUM_PAIR_COUNT
      ) {
        const crawl = await crawl_representative_peers({
          node,
          hash_root_pairs: hash_root_pairs.slice(
            start,
            start + CONFIRM_REQ_MAXIMUM_PAIR_COUNT
          ),
          timeout_ms
        })
        for (const { peer_node_id, votes } of crawl.replies) {
          if (votes.length) replied_peer_node_ids.add(peer_node_id)
        }
      }
      state.counts.replied_peer_count = replied_peer_node_ids.size
    })
  )
  return due_roots.map(({ root }) => root)
}

export const prune_fork_probe_state = ({ state, now_ms }) => {
  for (const [root, probed_at_ms] of state.probed_at_ms) {
    if (now_ms - probed_at_ms < PROBED_ROOT_RETENTION_MS) break
    state.probed_at_ms.delete(root)
  }
}

// probed_root_count is cumulative since the process started;
// replied_peer_count is the last probe's, null before the first.
export const get_fork_probe_counts = ({ state }) => ({
  ...state.counts,
  pending_root_count: state.pending_roots.size
})
