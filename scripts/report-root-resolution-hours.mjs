import yargs from 'yargs'
import { hideBin } from 'yargs/helpers'

import { isMain } from '#common/is-main.mjs'
import { read_ndjson_files } from '#libs-server/network-observer/read-ndjson-files.mjs'

// Reports the network observer's root resolution per UTC hour from its
// minute-record files (<data directory>/minute-records/*.ndjson): how many
// hashes it fetched, how many no peer returned, and what each peer asked
// answered. With --minimum-unresolved-share it exits 0 only when some hour
// with at least --minimum-requested-count fetches reaches that share, so it
// serves as the wait condition for a busy-period wave. The count keeps a
// partial hour, such as the minutes after a restart, from passing on a few
// misses.

// Cumulative counts in each minute record's root_resolution, reported as
// per-hour deltas.
const CUMULATIVE_COUNT_NAMES = [
  'requested_count',
  'unresolved_count',
  'unresolved_fetch_log_skipped_count',
  'resolved_fetch_log_skipped_count'
]

const get_utc_hour = (at_ms) => new Date(at_ms).toISOString().slice(0, 13)

// A restart shows as a new observer_started_at_ms, or in records written
// before that field as a requested count lower than the minute before.
const is_restart = ({ minute_record, previous_record }) =>
  minute_record.observer_started_at_ms && previous_record.observer_started_at_ms
    ? minute_record.observer_started_at_ms !==
      previous_record.observer_started_at_ms
    : minute_record.root_resolution.requested_count <
      previous_record.root_resolution.requested_count

// Takes minute records in any order and returns one summary per UTC hour.
// The cumulative counts grow from observer start, so each minute adds its
// growth over the minute before, and the first minute after a restart adds
// its whole count. The first minute of the files adds no cumulative count,
// since what it counts began before the files do; its per-minute
// fetch_attempts_by_outcome counts like any other minute's.
export const summarize_root_resolution_hours = ({ minute_records }) => {
  const sorted = minute_records
    .filter(({ type, root_resolution }) => type === 'minute' && root_resolution)
    .sort((a, b) => a.at_ms - b.at_ms)
  const hours = new Map()
  let previous_record = null
  for (const minute_record of sorted) {
    const { at_ms, root_resolution } = minute_record
    const hour = get_utc_hour(at_ms)
    let summary = hours.get(hour)
    if (!summary) {
      summary = {
        hour,
        minute_count: 0,
        restart_count: 0,
        ...Object.fromEntries(CUMULATIVE_COUNT_NAMES.map((name) => [name, 0])),
        fetch_attempts_by_outcome: {}
      }
      hours.set(hour, summary)
    }
    summary.minute_count += 1
    if (previous_record) {
      const has_restarted = is_restart({ minute_record, previous_record })
      if (has_restarted) summary.restart_count += 1
      for (const name of CUMULATIVE_COUNT_NAMES) {
        const count = root_resolution[name] ?? 0
        summary[name] += has_restarted
          ? count
          : count - (previous_record.root_resolution[name] ?? 0)
      }
    }
    for (const [attempt_outcome, count] of Object.entries(
      root_resolution.fetch_attempts_by_outcome ?? {}
    )) {
      summary.fetch_attempts_by_outcome[attempt_outcome] =
        (summary.fetch_attempts_by_outcome[attempt_outcome] ?? 0) + count
    }
    previous_record = minute_record
  }
  return [...hours.values()].map((summary) => ({
    ...summary,
    unresolved_share: summary.requested_count
      ? summary.unresolved_count / summary.requested_count
      : null
  }))
}

// True when some hour's unresolved share is at least minimum_share.
export const reaches_unresolved_share = ({
  hours,
  minimum_share,
  minimum_requested_count = 0
}) =>
  hours.some(
    ({ unresolved_share, requested_count }) =>
      unresolved_share !== null &&
      unresolved_share >= minimum_share &&
      requested_count >= minimum_requested_count
  )

if (isMain(import.meta.url)) {
  const main = async () => {
    const argv = yargs(hideBin(process.argv))
      .usage(
        '$0 [--minimum-unresolved-share <share> [--minimum-requested-count <count>]] <minute-records file>...'
      )
      .option('minimum-unresolved-share', {
        type: 'number',
        describe: 'exit 0 only when some hour reaches this unresolved share'
      })
      .option('minimum-requested-count', {
        type: 'number',
        default: 0,
        describe: 'count only hours with at least this many fetches'
      })
      .demandCommand(1)
      .strict()
      .parse()
    const minute_records = []
    for await (const minute_record of read_ndjson_files(argv._.map(String))) {
      minute_records.push(minute_record)
    }
    const hours = summarize_root_resolution_hours({ minute_records })
    console.log(JSON.stringify(hours, null, 2))
    const minimum_share = argv['minimum-unresolved-share']
    if (minimum_share !== undefined) {
      process.exitCode = reaches_unresolved_share({
        hours,
        minimum_share,
        minimum_requested_count: argv['minimum-requested-count']
      })
        ? 0
        : 1
    }
  }
  main().catch((error) => {
    console.error(error)
    process.exit(1)
  })
}
