/* global describe it before after */
import chai from 'chai'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { spawnSync } from 'child_process'
import { fileURLToPath } from 'url'

import { summarize_root_resolution_hours } from '#root/scripts/report-root-resolution-hours.mjs'

const expect = chai.expect
const script_path = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../scripts/report-root-resolution-hours.mjs'
)

const HOUR_ZERO_MS = Date.UTC(2026, 11, 7, 10)
const MINUTE_MS = 60 * 1000

const build_minute_record = ({
  minute,
  requested_count,
  unresolved_count,
  unresolved_fetch_log_skipped_count = 0,
  fetch_attempts_by_outcome = {}
}) => ({
  type: 'minute',
  at_ms: HOUR_ZERO_MS + minute * MINUTE_MS,
  root_resolution: {
    requested_count,
    resolved_count: requested_count - unresolved_count,
    unresolved_count,
    unresolved_fetch_log_skipped_count,
    resolved_fetch_log_skipped_count: 0,
    fetch_attempts_by_outcome
  }
})

// Hour 10: a baseline, then 100 requested and 2 unresolved. Hour 11: 50
// requested and 10 unresolved, then a restart that starts its counts from
// zero and adds 40 requested and 10 unresolved.
const MINUTE_RECORDS = [
  build_minute_record({
    minute: 0,
    requested_count: 1000,
    unresolved_count: 10
  }),
  build_minute_record({
    minute: 30,
    requested_count: 1100,
    unresolved_count: 12,
    fetch_attempts_by_outcome: { block_returned: 98, block_not_held: 6 }
  }),
  build_minute_record({
    minute: 70,
    requested_count: 1150,
    unresolved_count: 22,
    unresolved_fetch_log_skipped_count: 3,
    fetch_attempts_by_outcome: { block_returned: 40, timed_out: 30 }
  }),
  build_minute_record({
    minute: 71,
    requested_count: 40,
    unresolved_count: 10,
    fetch_attempts_by_outcome: { timed_out: 5 }
  })
]

describe('report-root-resolution-hours', () => {
  let directory
  let file_path

  before(() => {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'root-resolution-hours-'))
    file_path = path.join(directory, 'minute-records-2026-12-07.ndjson')
    // Out of order on disk: the report sorts by at_ms.
    fs.writeFileSync(
      file_path,
      [...MINUTE_RECORDS]
        .reverse()
        .map((record) => JSON.stringify(record) + '\n')
        .join('')
    )
  })

  after(() => fs.rmSync(directory, { recursive: true, force: true }))

  it('reports per-hour deltas, restarting the delta at a restart', () => {
    const hours = summarize_root_resolution_hours({
      minute_records: MINUTE_RECORDS
    })
    expect(hours).to.deep.equal([
      {
        hour: '2026-12-07T10',
        minute_count: 2,
        restart_count: 0,
        requested_count: 100,
        unresolved_count: 2,
        unresolved_fetch_log_skipped_count: 0,
        resolved_fetch_log_skipped_count: 0,
        fetch_attempts_by_outcome: { block_returned: 98, block_not_held: 6 },
        unresolved_share: 0.02
      },
      {
        hour: '2026-12-07T11',
        minute_count: 2,
        restart_count: 1,
        requested_count: 90,
        unresolved_count: 20,
        unresolved_fetch_log_skipped_count: 3,
        resolved_fetch_log_skipped_count: 0,
        fetch_attempts_by_outcome: { block_returned: 40, timed_out: 35 },
        unresolved_share: 20 / 90
      }
    ])
  })

  const run = (args) =>
    spawnSync(process.execPath, [script_path, ...args], { encoding: 'utf8' })

  it('exits 0 when some hour reaches the minimum unresolved share', () => {
    const result = run(['--minimum-unresolved-share', '0.2', file_path])
    expect(result.status).to.equal(0)
    expect(JSON.parse(result.stdout)).to.have.length(2)
  })

  it('exits 0 at a share exactly equal to the highest hour', () => {
    expect(
      run(['--minimum-unresolved-share', String(20 / 90), file_path]).status
    ).to.equal(0)
  })

  it('takes a new observer start as a restart even when the count grew', () => {
    const minute_record = ({
      minute,
      observer_started_at_ms,
      requested_count
    }) => ({
      ...build_minute_record({ minute, requested_count, unresolved_count: 0 }),
      observer_started_at_ms
    })
    const [hour] = summarize_root_resolution_hours({
      minute_records: [
        minute_record({
          minute: 0,
          observer_started_at_ms: 1,
          requested_count: 10
        }),
        minute_record({
          minute: 1,
          observer_started_at_ms: 1,
          requested_count: 15
        }),
        minute_record({
          minute: 2,
          observer_started_at_ms: 2,
          requested_count: 40
        })
      ]
    })
    expect(hour).to.include({ restart_count: 1, requested_count: 45 })
  })

  it('counts only hours with the minimum requested count', () => {
    // Hour 11 reaches 0.2 on 90 fetches; hour 10 has 100 at 0.02.
    const args = ['--minimum-unresolved-share', '0.2', file_path]
    expect(run([...args, '--minimum-requested-count', '90']).status).to.equal(0)
    expect(run([...args, '--minimum-requested-count', '91']).status).to.equal(1)
  })

  it('exits 1 when no hour reaches the minimum unresolved share', () => {
    expect(
      run(['--minimum-unresolved-share', '0.25', file_path]).status
    ).to.equal(1)
  })
})
