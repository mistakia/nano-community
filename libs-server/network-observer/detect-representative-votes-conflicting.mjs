import { lookup_root } from './index-block-forks.mjs'

// A final vote is kept this long: a fork probe's replies, which can contradict
// a final vote already held, arrive minutes after it.
export const VOTE_CONFLICT_RETENTION_MS = 10 * 60 * 1000

// Two non-final votes conflict only when signed with one timestamp, so both
// arrive within seconds; the latest a held vote replays is a full root
// resolution queue draining (20,000 hashes at 150 a second, about 140 s). A
// representative re-votes an open election under a new timestamp each round,
// so these records are most of a burst's state and are kept only this long.
export const NON_FINAL_VOTE_CONFLICT_RETENTION_MS = 3 * 60 * 1000

// Root resolution judges every root a principal votes on, so a burst holds a
// record per principal, root and vote timestamp for the whole retention. The
// layout is sized for that: root -> representative -> one record, or an
// array once a second timestamp arrives. Records share the fork index's hash
// and root strings and one interned account string, and the set of further
// hashes is made only on a conflict.
//
// votes_by_root            root -> Map(representative -> record or [record])
// representative_accounts  account -> the same string, so the per-root maps
//                          hold references rather than a copy per vote
// record                   { timestamp_key, block_hash, seen_at_ms,
//                          peer_address, vote_hash, conflicting_block_hashes }
export const create_vote_conflict_state = () => ({
  votes_by_root: new Map(),
  representative_accounts: new Map()
})

// Final votes all carry the maximum timestamp, so they share the key 'final'.
export const get_timestamp_key = (vote) =>
  vote.is_final ? 'final' : String(vote.vote_timestamp_ms)

// The record's key: 'final', or the vote timestamp as a number, which costs
// no string per record.
const get_record_timestamp_key = (vote) =>
  vote.is_final ? 'final' : vote.vote_timestamp_ms

const intern_account = ({ state, representative_account }) => {
  const interned = state.representative_accounts.get(representative_account)
  if (interned) return interned
  state.representative_accounts.set(
    representative_account,
    representative_account
  )
  return representative_account
}

// Records one representative's vote for one hash whose root is known. Pass
// the fork index's own block_hash and root strings. A different hash on the
// same root under the same timestamp is a conflict: critical when both votes
// are final, warning otherwise.
export const record_vote_for_conflicts = ({
  state,
  vote,
  block_hash,
  root
}) => {
  let records_by_representative = state.votes_by_root.get(root)
  if (!records_by_representative) {
    records_by_representative = new Map()
    state.votes_by_root.set(root, records_by_representative)
  }
  const representative_account = intern_account({
    state,
    representative_account: vote.representative_account
  })
  const held = records_by_representative.get(representative_account)
  const records = held === undefined ? [] : Array.isArray(held) ? held : [held]

  const timestamp_key = get_record_timestamp_key(vote)
  const prior = records.find((record) => record.timestamp_key === timestamp_key)
  if (!prior) {
    const record = {
      timestamp_key,
      block_hash,
      seen_at_ms: vote.received_at_ms,
      peer_address: vote.peer_address,
      vote_hash: vote.vote_hash,
      conflicting_block_hashes: null
    }
    records.push(record)
    records_by_representative.set(
      representative_account,
      records.length === 1 ? record : records
    )
    return []
  }
  if (prior.block_hash === block_hash) return []
  if (prior.conflicting_block_hashes?.has(block_hash)) return []
  prior.conflicting_block_hashes ??= new Set()
  prior.conflicting_block_hashes.add(block_hash)

  return [
    {
      network_event_type: 'representative_votes_conflicting',
      network_event_phase: 'occurred',
      severity: vote.is_final ? 'critical' : 'warning',
      representative_account,
      peer_address: vote.peer_address,
      node_id: vote.peer_node_id,
      evidence: {
        root,
        is_final: vote.is_final,
        vote_timestamp_ms: vote.vote_timestamp_ms,
        conflicting_block_hashes: [prior.block_hash, block_hash].sort(),
        first_vote: {
          block_hash: prior.block_hash,
          vote_hash: prior.vote_hash,
          peer_address: prior.peer_address,
          received_at_ms: prior.seen_at_ms
        },
        second_vote: {
          block_hash,
          vote_hash: vote.vote_hash,
          peer_address: vote.peer_address,
          received_at_ms: vote.received_at_ms
        }
      },
      observed_at: Math.floor(vote.received_at_ms / 1000)
    }
  ]
}

// Forgets records past their retention, and interned accounts no record
// holds.
export const prune_vote_conflict_state = ({ state, now_ms }) => {
  const final_cutoff_ms = now_ms - VOTE_CONFLICT_RETENTION_MS
  const non_final_cutoff_ms = now_ms - NON_FINAL_VOTE_CONFLICT_RETENTION_MS
  const is_kept = (record) =>
    record.seen_at_ms >=
    (record.timestamp_key === 'final' ? final_cutoff_ms : non_final_cutoff_ms)
  const held_accounts = new Set()
  for (const [root, records_by_representative] of state.votes_by_root) {
    for (const [representative_account, held] of records_by_representative) {
      const records = Array.isArray(held) ? held : [held]
      const kept = records.filter(is_kept)
      if (!kept.length) {
        records_by_representative.delete(representative_account)
        continue
      }
      if (kept.length < records.length) {
        records_by_representative.set(
          representative_account,
          kept.length === 1 ? kept[0] : kept
        )
      }
      held_accounts.add(representative_account)
    }
    if (!records_by_representative.size) state.votes_by_root.delete(root)
  }
  for (const representative_account of state.representative_accounts.keys()) {
    if (!held_accounts.has(representative_account)) {
      state.representative_accounts.delete(representative_account)
    }
  }
}

// Checks one vote's hashes against the roots the fork index holds. A hash with
// no known root is skipped here; root resolution holds its vote, fetches the
// block and replays the vote through record_vote_for_conflicts.
export const check_vote_for_conflicts = ({ state, fork_index, vote }) => {
  const network_events = []
  for (const block_hash of vote.block_hashes) {
    const known = lookup_root({ fork_index, block_hash })
    if (!known) continue
    network_events.push(
      ...record_vote_for_conflicts({
        state,
        vote,
        block_hash: known.block_hash,
        root: known.root
      })
    )
  }
  return network_events
}
