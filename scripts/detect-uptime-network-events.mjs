import debug from 'debug'

import default_db from '#db'
import { isMain } from '#common'
import report_job from '#libs-server/report-job.mjs'
import {
  epoch_seconds_sql,
  seconds_to_date,
  date_to_seconds
} from '#libs-server/epoch-seconds.mjs'
import insert_network_events from '#libs-server/network-events/insert-network-events.mjs'
import { REPRESENTATIVE_OFFLINE_CONFIRMATION_SAMPLE_COUNT } from '#common/network-event-types.mjs'

const log = debug('detect-uptime-network-events')

// Names both the detector state and the etl_state watermark row.
export const DETECTOR_NAME = 'detect-uptime-network-events'

export const COVERAGE_PRODUCER = 'uptime_detector'

const NETWORK_EVENT_TYPE = 'representative_offline'

// Catch-up bound per run: one day of 5-minute samples. A longer backlog
// drains over the following runs.
const MAX_SAMPLES_PER_RUN = 288

// Two samples further apart than one and a half import intervals have a
// missed or refused import between them. Coverage does not span the gap, and
// offline samples either side of it are not consecutive.
export const MAX_UPTIME_SAMPLE_GAP_SECONDS = 450

const create_representative_state = () => ({
  open: {},
  pending_offline: null
})

// Coverage is on the observed_at axis, and a sample's events are observed at
// the sample. A window covers from the previous sample (exclusive) to this
// one (inclusive), so consecutive samples tile and a gap leaves a gap.
const build_coverage_window = ({
  previous_timestamp,
  sample_timestamp,
  is_after_gap
}) => ({
  producer: COVERAGE_PRODUCER,
  coverage_began_at:
    previous_timestamp === null || is_after_gap
      ? sample_timestamp
      : previous_timestamp,
  coverage_ended_at: sample_timestamp
})

// Applies one representative's sample to its state and returns the event it
// produces, or null. representative_state is null when the representative has
// no state yet. An existing state is updated in place and returned.
export const detect_representative_offline = ({
  representative_account,
  online,
  sample_timestamp,
  representative_state,
  is_first_run
}) => {
  if (online) {
    const state = representative_state || create_representative_state()
    state.pending_offline = null
    const opened = state.open[NETWORK_EVENT_TYPE]
    if (!opened) return { representative_state: state, network_event: null }
    delete state.open[NETWORK_EVENT_TYPE]
    return {
      representative_state: state,
      network_event: {
        network_event_type: NETWORK_EVENT_TYPE,
        network_event_phase: 'ended',
        representative_account,
        // the began keys win, so the ended id links to its began row
        evidence: { ended_at: sample_timestamp, ...opened },
        observed_at: sample_timestamp
      }
    }
  }

  // The first run opens a condition for every representative offline now.
  if (!representative_state && is_first_run) {
    const state = create_representative_state()
    state.open[NETWORK_EVENT_TYPE] = { began_at: sample_timestamp }
    return {
      representative_state: state,
      network_event: {
        network_event_type: NETWORK_EVENT_TYPE,
        network_event_phase: 'began',
        representative_account,
        evidence: { began_at: sample_timestamp, first_observation: true },
        observed_at: sample_timestamp
      }
    }
  }

  // Never seen online: it may only just have crossed the tracking weight.
  if (!representative_state) {
    return { representative_state: null, network_event: null }
  }

  const state = representative_state
  if (state.open[NETWORK_EVENT_TYPE]) {
    return { representative_state: state, network_event: null }
  }

  const pending_offline = state.pending_offline
    ? {
        began_at: state.pending_offline.began_at,
        sample_count: state.pending_offline.sample_count + 1
      }
    : { began_at: sample_timestamp, sample_count: 1 }

  if (
    pending_offline.sample_count <
    REPRESENTATIVE_OFFLINE_CONFIRMATION_SAMPLE_COUNT
  ) {
    state.pending_offline = pending_offline
    return { representative_state: state, network_event: null }
  }

  // Observed at the confirming sample, so coverage through an earlier sample
  // never claims an event that was still pending.
  state.pending_offline = null
  state.open[NETWORK_EVENT_TYPE] = { began_at: pending_offline.began_at }
  return {
    representative_state: state,
    network_event: {
      network_event_type: NETWORK_EVENT_TYPE,
      network_event_phase: 'began',
      representative_account,
      evidence: { began_at: pending_offline.began_at },
      observed_at: sample_timestamp
    }
  }
}

const load_detector_states = async ({ db }) => {
  const rows = await db('network_event_detector_state').where({
    detector_name: DETECTOR_NAME
  })
  return new Map(rows.map((row) => [row.subject_key, row.detector_state]))
}

const list_sample_timestamps = async ({ db, watermark }) => {
  if (watermark === null) {
    const latest = await db('representatives_uptime')
      .max('observed_at as observed_at')
      .first()
    return latest?.observed_at ? [date_to_seconds(latest.observed_at)] : []
  }
  const rows = await db('representatives_uptime')
    .distinct('observed_at')
    .where('observed_at', '>', seconds_to_date(watermark))
    .orderBy('observed_at', 'asc')
    .limit(MAX_SAMPLES_PER_RUN)
  return rows.map((row) => date_to_seconds(row.observed_at))
}

const load_samples = async ({ db, sample_timestamps }) => {
  const rows = await db('representatives_uptime')
    .select(
      'account',
      'online',
      db.raw(epoch_seconds_sql('observed_at', 'sample_timestamp'))
    )
    .where('observed_at', '>=', seconds_to_date(sample_timestamps[0]))
    .where(
      'observed_at',
      '<=',
      seconds_to_date(sample_timestamps[sample_timestamps.length - 1])
    )
    .orderBy('account', 'asc')
  const rows_by_timestamp = new Map()
  for (const row of rows) {
    if (!rows_by_timestamp.has(row.sample_timestamp)) {
      rows_by_timestamp.set(row.sample_timestamp, [])
    }
    rows_by_timestamp.get(row.sample_timestamp).push(row)
  }
  return rows_by_timestamp
}

// Evaluates every uptime sample after the watermark. The first run (no
// watermark) evaluates only the latest sample: it seeds state for online
// representatives and opens a first_observation condition for each offline one.
export const detect_uptime_network_events = async ({
  db = default_db,
  dry_run = false
} = {}) => {
  const watermark_row = await db('etl_state')
    .select(db.raw(epoch_seconds_sql('watermark_at', 'watermark_seconds')))
    .where({ table_name: DETECTOR_NAME })
    .first()
  const watermark = watermark_row?.watermark_seconds ?? null
  const is_first_run = watermark === null

  const sample_timestamps = await list_sample_timestamps({ db, watermark })
  if (!sample_timestamps.length) {
    log('no new uptime samples')
    return {
      network_events: [],
      coverage_windows: [],
      evaluated_count: 0,
      inserted_count: 0
    }
  }

  const rows_by_timestamp = await load_samples({ db, sample_timestamps })
  const detector_states = await load_detector_states({ db })
  const changed_subject_keys = new Set()
  const network_events = []
  const coverage_windows = []

  let previous_timestamp = watermark
  for (const sample_timestamp of sample_timestamps) {
    const is_after_gap =
      previous_timestamp !== null &&
      sample_timestamp - previous_timestamp > MAX_UPTIME_SAMPLE_GAP_SECONDS
    coverage_windows.push(
      build_coverage_window({
        previous_timestamp,
        sample_timestamp,
        is_after_gap
      })
    )

    // Two offline samples either side of a blind stretch are not consecutive.
    if (is_after_gap) {
      for (const [subject_key, state] of detector_states) {
        if (state.pending_offline) {
          state.pending_offline = null
          changed_subject_keys.add(subject_key)
        }
      }
    }

    for (const row of rows_by_timestamp.get(sample_timestamp) || []) {
      const subject_key = row.account
      const representative_state = detector_states.get(subject_key) || null
      const state_before = JSON.stringify(representative_state)
      const result = detect_representative_offline({
        representative_account: subject_key,
        online: row.online === 1,
        sample_timestamp,
        representative_state,
        is_first_run
      })
      if (result.network_event) network_events.push(result.network_event)
      if (
        result.representative_state &&
        JSON.stringify(result.representative_state) !== state_before
      ) {
        detector_states.set(subject_key, result.representative_state)
        changed_subject_keys.add(subject_key)
      }
    }

    previous_timestamp = sample_timestamp
  }

  const evaluated_count = sample_timestamps.length
  if (dry_run) {
    return {
      network_events,
      coverage_windows,
      evaluated_count,
      inserted_count: 0
    }
  }

  const { inserted_count } = await insert_network_events({
    db,
    network_events,
    detector_name: DETECTOR_NAME,
    detector_states: [...changed_subject_keys].map((subject_key) => ({
      subject_key,
      detector_state: detector_states.get(subject_key)
    })),
    watermark: {
      table_name: DETECTOR_NAME,
      watermark_seconds: sample_timestamps[sample_timestamps.length - 1]
    },
    coverage_windows
  })

  log(
    `evaluated ${evaluated_count} samples, inserted ${inserted_count} of ${network_events.length} events`
  )
  return { network_events, coverage_windows, evaluated_count, inserted_count }
}

if (isMain(import.meta.url)) {
  debug.enable('detect-uptime-network-events')
  const main = async () => {
    const dry_run = process.argv.includes('--dry-run')
    const start_time = Date.now()
    let error
    try {
      const { network_events } = await detect_uptime_network_events({
        dry_run
      })
      if (dry_run) console.log(JSON.stringify(network_events, null, 2))
    } catch (err) {
      error = err
      console.log(err)
    }

    if (!dry_run) {
      await report_job({
        job_id: 'nano-community-detect-uptime-network-events',
        success: !error,
        reason: error ? error.message : null,
        duration_ms: Date.now() - start_time
      })
    }

    process.exit(error ? 1 : 0)
  }

  main()
}

export default detect_uptime_network_events
