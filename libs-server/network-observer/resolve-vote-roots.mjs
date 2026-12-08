import { lookup_root, record_published_block } from './index-block-forks.mjs'
import {
  VOTE_CONFLICT_RETENTION_MS,
  get_timestamp_key,
  record_vote_for_conflicts
} from './detect-representative-votes-conflicting.mjs'

// Votes carry hashes, not roots, so a principal's vote for a hash the
// observer never saw published cannot be judged for conflicts until the
// hash's root is known. Each such hash is fetched by hash from peers once,
// its votes are held until the block arrives, and then they are replayed into
// the conflict detector.

export const ROOT_RESOLUTION_MAXIMUM_IN_FLIGHT = 64
export const ROOT_RESOLUTION_QUEUE_MAXIMUM = 20000

// A block reaches most peers a few seconds after the first vote for it, so a
// fetch waits this long: asked at once on mainnet 2026-12-05, 11% of hashes
// came back empty or timed out, and asked 5 s later none did.
export const ROOT_RESOLUTION_FETCH_DELAY_MS = 5000

// At most this many fetches start per second across all peers, the rate the
// 2026-11-18 mainnet stress probe ran without degradation. Each node serves
// up to 500 a second, and the fetches are spread over about 90 peers.
export const ROOT_RESOLUTION_MAXIMUM_FETCHES_PER_SECOND = 150

// Each minute the fetch log takes at most this many records of each kind;
// the rest are counted as skipped. Unresolved fetches are what the log is
// for, so a busy minute keeps far more of them than of resolved ones.
export const UNRESOLVED_FETCH_LOG_MAXIMUM_PER_MINUTE = 1000
export const RESOLVED_FETCH_LOG_MAXIMUM_PER_MINUTE = 10

// Held votes and attempted hashes live as long as the conflict detector keeps
// a vote, since a replayed vote older than that could never conflict.
const RETENTION_MS = VOTE_CONFLICT_RETENTION_MS

// held_votes_by_hash  hash -> Map(representative and timestamp key -> vote),
//                     keyed as the conflict detector dedups, so a hash holds at
//                     most one vote per principal and timestamp
// requested_at_ms     hash -> when its fetch started; a hash is fetched once
// queued_hashes       hash -> its first vote's received_at_ms, in arrival
//                     order; when full the oldest is dropped, since its votes
//                     are the nearest to expiring
// in_flight_hashes    hashes being fetched
// minute              the fetch-log cap window: when it began, records
//                     written and fetch attempts by outcome since the last
//                     minute record
// is_stopped          set by stop_root_resolution: no fetch starts and no
//                     fetch-log record is written
export const create_root_resolution_state = () => ({
  held_votes_by_hash: new Map(),
  requested_at_ms: new Map(),
  queued_hashes: new Map(),
  fetch_window: { started_at_ms: 0, fetch_count: 0 },
  in_flight_hashes: new Set(),
  latencies_ms: [],
  minute: create_minute_counts(Date.now()),
  is_stopped: false,
  counts: {
    requested_count: 0,
    resolved_count: 0,
    unresolved_count: 0,
    queue_dropped_count: 0,
    unresolved_fetch_log_skipped_count: 0,
    resolved_fetch_log_skipped_count: 0
  }
})

const create_minute_counts = (started_at_ms) => ({
  started_at_ms,
  unresolved_logged_count: 0,
  resolved_logged_count: 0,
  fetch_attempts_by_outcome: {}
})

const hold_vote = ({ state, block_hash, vote }) => {
  let held_votes = state.held_votes_by_hash.get(block_hash)
  if (!held_votes) {
    held_votes = new Map()
    state.held_votes_by_hash.set(block_hash, held_votes)
  }
  const key = `${vote.representative_account}:${get_timestamp_key(vote)}`
  if (!held_votes.has(key)) held_votes.set(key, vote)
}

const drop_queued_hash = ({ state, block_hash }) => {
  state.queued_hashes.delete(block_hash)
  state.held_votes_by_hash.delete(block_hash)
  state.counts.queue_dropped_count += 1
}

// Takes one principal vote. Each hash with no known root has the vote held
// and is queued for a fetch, unless it was already fetched: a hash whose fetch
// found nothing is not asked for again.
export const record_vote_for_root_resolution = ({
  state,
  fork_index,
  vote
}) => {
  for (const block_hash of vote.block_hashes) {
    if (lookup_root({ fork_index, block_hash })) continue
    const is_pending =
      state.queued_hashes.has(block_hash) ||
      state.in_flight_hashes.has(block_hash)
    if (!is_pending) {
      if (state.requested_at_ms.has(block_hash)) continue
      if (state.queued_hashes.size >= ROOT_RESOLUTION_QUEUE_MAXIMUM) {
        drop_queued_hash({
          state,
          block_hash: state.queued_hashes.keys().next().value
        })
      }
      state.queued_hashes.set(block_hash, vote.received_at_ms)
    }
    hold_vote({ state, block_hash, vote })
  }
}

// The fetch-log record of one completed fetch: its timing, the principal
// votes held for it, what each peer asked answered and, once resolved, where
// the block sits.
const build_root_resolution_fetch = ({
  state,
  block_hash,
  held_votes,
  fetch_attempts,
  known
}) => {
  const votes = [...(held_votes?.values() ?? [])]
  return {
    block_hash,
    is_resolved: Boolean(known),
    first_vote_at_ms: votes.length
      ? Math.min(...votes.map(({ received_at_ms }) => received_at_ms))
      : null,
    requested_at_ms: state.requested_at_ms.get(block_hash),
    completed_at_ms: Date.now(),
    principal_votes: votes.map(
      ({ representative_account, is_final, is_rebroadcast }) => ({
        representative_account,
        is_final,
        is_rebroadcast
      })
    ),
    maximum_vote_bundle_size: Math.max(
      0,
      ...votes.map(({ block_hashes }) => block_hashes.length)
    ),
    fetch_attempts,
    // Records sharing this window share one cap, so a reader can tell which
    // windows reached it and hold a sample.
    fetch_log_window_started_at_ms: state.minute.started_at_ms,
    ...(known && {
      root: known.root,
      previous: known.previous,
      block_source: known.block_source
    })
  }
}

// Hands a fetch-log record to on_root_resolution_fetch within the per-minute
// cap for its kind, else counts it skipped.
const log_root_resolution_fetch = ({
  state,
  root_resolution_fetch,
  on_root_resolution_fetch
}) => {
  const { minute, counts } = state
  if (root_resolution_fetch.is_resolved) {
    if (minute.resolved_logged_count >= RESOLVED_FETCH_LOG_MAXIMUM_PER_MINUTE) {
      counts.resolved_fetch_log_skipped_count += 1
      return
    }
    minute.resolved_logged_count += 1
  } else {
    if (
      minute.unresolved_logged_count >= UNRESOLVED_FETCH_LOG_MAXIMUM_PER_MINUTE
    ) {
      counts.unresolved_fetch_log_skipped_count += 1
      return
    }
    minute.unresolved_logged_count += 1
  }
  on_root_resolution_fetch(root_resolution_fetch)
}

// Settles one fetch, logs it, and returns its network events: a
// block_fork_detected when the fetched block forks a known root, then any
// conflicts the held votes show once replayed. A block published while the
// fetch was in flight resolves the hash too.
const complete_fetch = ({
  state,
  fork_index,
  vote_conflicts,
  on_root_resolution_fetch,
  block_hash,
  block_event,
  fetch_attempts
}) => {
  state.in_flight_hashes.delete(block_hash)
  const held_votes = state.held_votes_by_hash.get(block_hash)
  state.held_votes_by_hash.delete(block_hash)
  const { fetch_attempts_by_outcome } = state.minute
  for (const { attempt_outcome } of fetch_attempts) {
    fetch_attempts_by_outcome[attempt_outcome] =
      (fetch_attempts_by_outcome[attempt_outcome] ?? 0) + 1
  }

  const network_events = []
  if (block_event) {
    state.latencies_ms.push(
      block_event.received_at_ms - block_event.requested_at_ms
    )
    network_events.push(
      ...record_published_block({
        fork_index,
        block: block_event,
        block_source: 'requested'
      })
    )
  }

  const known = lookup_root({ fork_index, block_hash })
  if (known) {
    state.counts.resolved_count += 1
    for (const vote of held_votes?.values() ?? []) {
      network_events.push(
        ...record_vote_for_conflicts({
          state: vote_conflicts,
          vote,
          block_hash: known.block_hash,
          root: known.root
        })
      )
    }
  } else {
    state.counts.unresolved_count += 1
  }

  // Logged last, so the counts and events above stand whatever the log does.
  if (!state.is_stopped) {
    log_root_resolution_fetch({
      state,
      root_resolution_fetch: build_root_resolution_fetch({
        state,
        block_hash,
        held_votes,
        fetch_attempts,
        known
      }),
      on_root_resolution_fetch
    })
  }
  return network_events
}

// Takes a fetch slot in the current one-second window, or returns false when
// the window is spent.
const take_fetch_slot = ({ state, now_ms }) => {
  const { fetch_window } = state
  if (now_ms - fetch_window.started_at_ms >= 1000) {
    fetch_window.started_at_ms = now_ms
    fetch_window.fetch_count = 0
  }
  if (fetch_window.fetch_count >= ROOT_RESOLUTION_MAXIMUM_FETCHES_PER_SECOND)
    return false
  fetch_window.fetch_count += 1
  return true
}

// Starts fetches for queued hashes whose first vote is at least
// ROOT_RESOLUTION_FETCH_DELAY_MS old, up to the in-flight cap and the
// per-second rate. Each completed fetch hands its fetch-log record to
// on_root_resolution_fetch, within the per-minute caps, and its network
// events to on_network_events, then drains again. Call it after recording
// votes and on a timer, so a due hash starts even when no vote arrives; it
// never needs awaiting.
export const drain_root_resolution_queue = ({
  state,
  node,
  fork_index,
  vote_conflicts,
  on_network_events,
  on_root_resolution_fetch,
  now_ms = Date.now()
}) => {
  while (
    !state.is_stopped &&
    state.queued_hashes.size &&
    state.in_flight_hashes.size < ROOT_RESOLUTION_MAXIMUM_IN_FLIGHT
  ) {
    const [block_hash, queued_at_ms] = state.queued_hashes
      .entries()
      .next().value
    if (now_ms - queued_at_ms < ROOT_RESOLUTION_FETCH_DELAY_MS) break
    if (!take_fetch_slot({ state, now_ms })) break
    state.queued_hashes.delete(block_hash)
    state.in_flight_hashes.add(block_hash)
    state.requested_at_ms.set(block_hash, now_ms)
    state.counts.requested_count += 1

    node
      .request_block({ block_hash })
      .catch(() => ({ block_event: null, fetch_attempts: [] }))
      .then(({ block_event, fetch_attempts }) => {
        try {
          on_network_events(
            complete_fetch({
              state,
              fork_index,
              vote_conflicts,
              on_root_resolution_fetch,
              block_hash,
              block_event,
              fetch_attempts
            })
          )
        } finally {
          drain_root_resolution_queue({
            state,
            node,
            fork_index,
            vote_conflicts,
            on_network_events,
            on_root_resolution_fetch
          })
        }
      })
      // A failure past this point is the consumer's; rethrow it outside the
      // promise so the process still crashes loudly, as a listener would.
      .catch((error) =>
        process.nextTick(() => {
          throw error
        })
      )
  }
}

// Forgets attempted hashes and held votes past the retention. A queued hash
// whose votes have all expired is dropped and counted: fetching it could
// replay nothing.
export const prune_root_resolution_state = ({ state, now_ms }) => {
  const cutoff_ms = now_ms - RETENTION_MS
  for (const [block_hash, requested_at_ms] of state.requested_at_ms) {
    if (requested_at_ms >= cutoff_ms) break
    if (state.in_flight_hashes.has(block_hash)) continue
    state.requested_at_ms.delete(block_hash)
  }
  for (const [block_hash, held_votes] of state.held_votes_by_hash) {
    for (const [key, vote] of held_votes) {
      if (vote.received_at_ms < cutoff_ms) held_votes.delete(key)
    }
    if (held_votes.size) continue
    if (state.queued_hashes.has(block_hash)) {
      drop_queued_hash({ state, block_hash })
    } else {
      state.held_votes_by_hash.delete(block_hash)
    }
  }
}

const percentile = (sorted, fraction) =>
  sorted.length
    ? sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * fraction))]
    : null

// Counts for the minute record. The request and skipped counts are
// cumulative since the process started; queue depth and in-flight count are
// current; the latency percentiles and fetch_attempts_by_outcome cover
// fetches completed since the last call, which resets them and the
// per-minute fetch-log caps.
export const get_root_resolution_counts = ({ state }) => {
  const sorted = state.latencies_ms.sort((a, b) => a - b)
  state.latencies_ms = []
  const { fetch_attempts_by_outcome } = state.minute
  state.minute = create_minute_counts(Date.now())
  return {
    ...state.counts,
    in_flight_count: state.in_flight_hashes.size,
    queue_depth: state.queued_hashes.size,
    latency_p50_ms: percentile(sorted, 0.5),
    latency_p99_ms: percentile(sorted, 0.99),
    fetch_attempts_by_outcome
  }
}

// Called as the observer stops, before the node: fetches the stop settles
// are neither logged as misses nor followed by new ones.
export const stop_root_resolution = ({ state }) => {
  state.is_stopped = true
}
