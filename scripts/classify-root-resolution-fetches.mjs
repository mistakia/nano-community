import yargs from 'yargs'
import { hideBin } from 'yargs/helpers'

import { isMain } from '#common/is-main.mjs'
import encode_nano_address from '#common/encode-nano-address.mjs'
import { read_ndjson_files } from '#libs-server/network-observer/read-ndjson-files.mjs'
import {
  RESOLVED_FETCH_LOG_MAXIMUM_PER_MINUTE,
  UNRESOLVED_FETCH_LOG_MAXIMUM_PER_MINUTE
} from '#libs-server/network-observer/resolve-vote-roots.mjs'

// Classifies the network observer's root-resolution fetch log
// (<data directory>/root-resolution-fetches/*.ndjson) against an unpruned
// full node's RPC: which fetched hashes the node holds, how old they are, and
// for a block the node lacks, whether it forks a block the node holds. Prints
// JSON: counts per class and per UTC hour and class, attempt outcomes per
// class, up to five example hashes per class, the resolved blocks whose
// previous the node lacks (and whether that previous is itself an unresolved
// record), and the fetch-log cap windows that reached their cap, whose counts
// are a sample. Writes nothing.
//
// The full node's RPC may have control enabled, so only the read-only
// actions below are ever sent.
export const READ_ONLY_RPC_ACTIONS = new Set(['blocks_info', 'account_info'])

export const FETCH_CLASSES = {
  RESOLVED_OLD_BLOCK_REVOTE: 'resolved_old_block_revote',
  RESOLVED_LIVE_BLOCK: 'resolved_live_block',
  RESOLVED_FORK_OF_SETTLED_HISTORY: 'resolved_fork_of_settled_history',
  RESOLVED_LIVE_FORK: 'resolved_live_fork',
  RESOLVED_PREVIOUS_ABSENT_FROM_FULL_NODE:
    'resolved_previous_absent_from_full_node',
  RESOLVED_ABSENT_FROM_FULL_NODE: 'resolved_absent_from_full_node',
  UNRESOLVED_HELD_BY_FULL_NODE: 'unresolved_held_by_full_node',
  UNRESOLVED_ABSENT_FROM_FULL_NODE: 'unresolved_absent_from_full_node'
}

// A block the node first stored more than this long before the hash's first
// vote is settled history: a re-vote for it, or a fork of it.
export const SETTLED_AGE_MS = 60 * 60 * 1000
const BLOCKS_INFO_BATCH_SIZE = 500
const RPC_TIMEOUT_MS = 30 * 1000
const EXAMPLE_COUNT = 5
const ZERO_HASH = '0'.repeat(64)
const ACCOUNT_NOT_FOUND_ERROR = 'Account not found'

const FETCH_LOG_MAXIMUM_PER_MINUTE = {
  resolved: RESOLVED_FETCH_LOG_MAXIMUM_PER_MINUTE,
  unresolved: UNRESOLVED_FETCH_LOG_MAXIMUM_PER_MINUTE
}

export const post_read_only_rpc = async ({ rpc_url, action, ...fields }) => {
  if (!READ_ONLY_RPC_ACTIONS.has(action)) {
    throw new Error(`refusing RPC action ${action}: not read-only`)
  }
  const response = await fetch(rpc_url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action, ...fields }),
    signal: AbortSignal.timeout(RPC_TIMEOUT_MS)
  })
  return response.json()
}

// The fields classification uses, so a wave's records fit in memory without
// their voter lists.
export const to_classified_fetch = ({
  block_hash,
  is_resolved,
  first_vote_at_ms,
  requested_at_ms,
  fetch_attempts,
  fetch_log_window_started_at_ms,
  root,
  previous
}) => ({
  block_hash,
  is_resolved,
  vote_reference_ms: first_vote_at_ms ?? requested_at_ms,
  attempt_outcomes: fetch_attempts.map(
    ({ attempt_outcome }) => attempt_outcome
  ),
  fetch_log_window_started_at_ms,
  root,
  previous
})

// hash -> { is_confirmed, local_timestamp_ms, successor } for every hash the
// node holds; a hash it lacks is absent from the map.
const load_full_node_blocks = async ({ rpc_url, block_hashes }) => {
  const full_node_blocks = new Map()
  const hashes = [...new Set(block_hashes)]
  for (let index = 0; index < hashes.length; index += BLOCKS_INFO_BATCH_SIZE) {
    const batch = hashes.slice(index, index + BLOCKS_INFO_BATCH_SIZE)
    const reply = await post_read_only_rpc({
      rpc_url,
      action: 'blocks_info',
      hashes: batch.map((block_hash) => block_hash.toUpperCase()),
      include_not_found: 'true'
    })
    if (reply.error) throw new Error(`blocks_info failed: ${reply.error}`)
    for (const [block_hash, block] of Object.entries(reply.blocks ?? {})) {
      full_node_blocks.set(block_hash.toLowerCase(), {
        is_confirmed: block.confirmed === 'true',
        local_timestamp_ms: Number(block.local_timestamp) * 1000,
        successor: block.successor.toLowerCase()
      })
    }
  }
  return full_node_blocks
}

// account -> its open block in the node, or null when the node has no such
// account. Any other RPC error stops the run rather than hide a fork.
const load_open_blocks = async ({ rpc_url, accounts }) => {
  const open_blocks = new Map()
  for (const account of new Set(accounts)) {
    const reply = await post_read_only_rpc({
      rpc_url,
      action: 'account_info',
      account
    })
    if (reply.error && reply.error !== ACCOUNT_NOT_FOUND_ERROR) {
      throw new Error(`account_info failed for ${account}: ${reply.error}`)
    }
    open_blocks.set(account, reply.open_block?.toLowerCase() ?? null)
  }
  return open_blocks
}

const get_open_account = ({ root }) =>
  encode_nano_address({ public_key_buf: Buffer.from(root, 'hex') })

const is_settled_before = ({ block, fetch }) =>
  block.local_timestamp_ms < fetch.vote_reference_ms - SETTLED_AGE_MS

const increment = (counts, key) => {
  counts[key] = (counts[key] ?? 0) + 1
}

export const classify_root_resolution_fetches = async ({
  rpc_url,
  fetches
}) => {
  const resolved_fetches = fetches.filter(({ is_resolved }) => is_resolved)
  const full_node_blocks = await load_full_node_blocks({
    rpc_url,
    block_hashes: [
      ...fetches.map(({ block_hash }) => block_hash),
      ...resolved_fetches
        .map(({ previous }) => previous)
        .filter((previous) => previous !== ZERO_HASH)
    ]
  })

  // A fetched block the node lacks, whose predecessor it holds, may share
  // its slot with a block the node holds: the successor of its previous, or
  // for an open block its account's open block.
  const absent_fetches = resolved_fetches.filter(
    ({ block_hash, previous }) =>
      !full_node_blocks.has(block_hash) &&
      (previous === ZERO_HASH || full_node_blocks.has(previous))
  )
  const open_blocks = await load_open_blocks({
    rpc_url,
    accounts: absent_fetches
      .filter(({ previous }) => previous === ZERO_HASH)
      .map(get_open_account)
  })
  const get_slot_holder = (fetch) => {
    if (fetch.previous === ZERO_HASH) {
      return open_blocks.get(get_open_account(fetch))
    }
    const successor = full_node_blocks.get(fetch.previous).successor
    return successor === ZERO_HASH ? null : successor
  }
  const slot_holders = new Map(
    absent_fetches.map((fetch) => [fetch.block_hash, get_slot_holder(fetch)])
  )
  for (const [block_hash, block] of await load_full_node_blocks({
    rpc_url,
    block_hashes: [...slot_holders.values()].filter(
      (slot_holder) => slot_holder && !full_node_blocks.has(slot_holder)
    )
  })) {
    full_node_blocks.set(block_hash, block)
  }

  const classify = (fetch) => {
    const block = full_node_blocks.get(fetch.block_hash)
    if (!fetch.is_resolved) {
      return block
        ? FETCH_CLASSES.UNRESOLVED_HELD_BY_FULL_NODE
        : FETCH_CLASSES.UNRESOLVED_ABSENT_FROM_FULL_NODE
    }
    if (block) {
      return block.is_confirmed && is_settled_before({ block, fetch })
        ? FETCH_CLASSES.RESOLVED_OLD_BLOCK_REVOTE
        : FETCH_CLASSES.RESOLVED_LIVE_BLOCK
    }
    if (!slot_holders.has(fetch.block_hash)) {
      return FETCH_CLASSES.RESOLVED_PREVIOUS_ABSENT_FROM_FULL_NODE
    }
    const holder_block = full_node_blocks.get(
      slot_holders.get(fetch.block_hash)
    )
    if (!holder_block) return FETCH_CLASSES.RESOLVED_ABSENT_FROM_FULL_NODE
    return is_settled_before({ block: holder_block, fetch })
      ? FETCH_CLASSES.RESOLVED_FORK_OF_SETTLED_HISTORY
      : FETCH_CLASSES.RESOLVED_LIVE_FORK
  }

  const unresolved_hashes = new Set(
    fetches
      .filter(({ is_resolved }) => !is_resolved)
      .map(({ block_hash }) => block_hash)
  )
  const report = {
    record_count: fetches.length,
    counts_by_class: {},
    counts_by_hour: {},
    attempt_outcomes_by_class: {},
    examples_by_class: {},
    previous_absent: [],
    capped_windows: { resolved: [], unresolved: [] }
  }
  const logged_by_window = { resolved: {}, unresolved: {} }
  for (const fetch of fetches) {
    const fetch_class = classify(fetch)
    const hour = new Date(fetch.vote_reference_ms).toISOString().slice(0, 13)
    increment(report.counts_by_class, fetch_class)
    report.counts_by_hour[hour] ??= {}
    increment(report.counts_by_hour[hour], fetch_class)
    report.attempt_outcomes_by_class[fetch_class] ??= {}
    for (const attempt_outcome of fetch.attempt_outcomes) {
      increment(report.attempt_outcomes_by_class[fetch_class], attempt_outcome)
    }
    report.examples_by_class[fetch_class] ??= []
    if (report.examples_by_class[fetch_class].length < EXAMPLE_COUNT) {
      report.examples_by_class[fetch_class].push(fetch.block_hash)
    }
    if (fetch_class === FETCH_CLASSES.RESOLVED_PREVIOUS_ABSENT_FROM_FULL_NODE) {
      report.previous_absent.push({
        block_hash: fetch.block_hash,
        previous: fetch.previous,
        is_previous_unresolved_record: unresolved_hashes.has(fetch.previous)
      })
    }
    const kind = fetch.is_resolved ? 'resolved' : 'unresolved'
    increment(logged_by_window[kind], fetch.fetch_log_window_started_at_ms)
  }

  // A window that reached its cap logged only a sample of its fetches.
  for (const [kind, counts] of Object.entries(logged_by_window)) {
    for (const [started_at_ms, count] of Object.entries(counts)) {
      if (count >= FETCH_LOG_MAXIMUM_PER_MINUTE[kind]) {
        report.capped_windows[kind].push(
          new Date(Number(started_at_ms)).toISOString()
        )
      }
    }
  }
  return report
}

if (isMain(import.meta.url)) {
  const main = async () => {
    const argv = yargs(hideBin(process.argv))
      .usage('$0 --rpc-url <url> <root-resolution-fetches file>...')
      .option('rpc-url', {
        type: 'string',
        demandOption: true,
        describe: 'an unpruned full node RPC, queried read-only'
      })
      .demandCommand(1)
      .strict()
      .parse()
    const fetches = []
    for await (const record of read_ndjson_files(argv._.map(String))) {
      fetches.push(to_classified_fetch(record))
    }
    const report = await classify_root_resolution_fetches({
      rpc_url: argv['rpc-url'],
      fetches
    })
    console.log(JSON.stringify(report, null, 2))
  }
  main().catch((error) => {
    console.error(error)
    process.exit(1)
  })
}
