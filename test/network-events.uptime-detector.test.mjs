/* global describe before beforeEach it */
import chai from 'chai'

import knex from '#db'
import {
  DETECTOR_NAME,
  MAX_UPTIME_SAMPLE_GAP_SECONDS,
  detect_uptime_network_events
} from '#root/scripts/detect-uptime-network-events.mjs'
import { mochaGlobalSetup } from './global.mjs'

const expect = chai.expect

const SAMPLE_SECONDS = 300
const FIRST_SAMPLE = 1700000000

const account = (digit) => `nano_3${String(digit).repeat(59)}`

const REP_A = account(1)
const REP_B = account(3)

const sample_timestamp = (index) => FIRST_SAMPLE + index * SAMPLE_SECONDS

// Inserts one sample per entry of online_by_index: an object mapping each
// representative account to 1 (online) or 0 (offline) at that sample.
const insert_samples = async (samples) => {
  const rows = []
  for (const { timestamp, online_by_account } of samples) {
    for (const [representative_account, online] of Object.entries(
      online_by_account
    )) {
      rows.push({
        account: representative_account,
        online,
        observed_at: new Date(timestamp * 1000)
      })
    }
  }
  await knex('representatives_uptime').insert(rows)
}

// Inserts samples first..last (inclusive) built per index.
const insert_sample_range = ({ first, last, online_at }) =>
  insert_samples(
    Array.from({ length: last - first + 1 }, (_, offset) => ({
      timestamp: sample_timestamp(first + offset),
      online_by_account: online_at(first + offset)
    }))
  )

const list_events = () =>
  knex('network_events')
    .where({ network_event_type: 'representative_offline' })
    .orderBy('network_event_sequence', 'asc')

const list_coverage = async () =>
  (
    await knex('network_event_coverage')
      .where({ producer: 'uptime_detector' })
      .orderBy('network_event_coverage_sequence', 'asc')
  ).map((row) => [
    row.coverage_began_at.getTime() / 1000,
    row.coverage_ended_at.getTime() / 1000
  ])

const clear_tables = async () => {
  await knex('representatives_uptime').del()
  await knex('network_events').del()
  await knex('network_event_coverage').del()
  await knex('network_event_detector_state').del()
  await knex('etl_state').where({ table_name: DETECTOR_NAME }).del()
}

// Seeds state with REP_A online at sample 0 on the first run.
const seed_online = async () => {
  await insert_sample_range({
    first: 0,
    last: 0,
    online_at: () => ({ [REP_A]: 1 })
  })
  await detect_uptime_network_events()
}

describe('uptime network event detector', () => {
  before(async () => {
    await mochaGlobalSetup()
  })

  beforeEach(clear_tables)

  it('emits nothing for a single offline sample', async () => {
    await seed_online()
    await insert_sample_range({
      first: 1,
      last: 3,
      online_at: (index) => ({ [REP_A]: index === 2 ? 0 : 1 })
    })
    await detect_uptime_network_events()

    expect(await list_events()).to.have.length(0)
  })

  it('begins on the confirming sample with began_at on the first offline sample', async () => {
    await seed_online()
    await insert_sample_range({
      first: 1,
      last: 3,
      online_at: (index) => ({ [REP_A]: index === 1 ? 1 : 0 })
    })
    await detect_uptime_network_events()

    const events = await list_events()
    expect(events).to.have.length(1)
    const [began] = events
    expect(began.network_event_phase).to.equal('began')
    expect(began.representative_account).to.equal(REP_A)
    expect(began.observed_at.getTime() / 1000).to.equal(sample_timestamp(3))
    expect(began.evidence.began_at).to.equal(sample_timestamp(2))
    expect(began.evidence.first_observation).to.equal(undefined)
  })

  it('ends on the first online sample, linked to its began row', async () => {
    await seed_online()
    await insert_sample_range({
      first: 1,
      last: 4,
      online_at: (index) => ({ [REP_A]: index === 4 ? 1 : 0 })
    })
    await detect_uptime_network_events()

    const [began, ended] = await list_events()
    expect(ended.network_event_phase).to.equal('ended')
    expect(ended.observed_at.getTime() / 1000).to.equal(sample_timestamp(4))
    expect(ended.evidence.ended_at).to.equal(sample_timestamp(4))
    expect(ended.evidence.began_at).to.equal(sample_timestamp(1))
    expect(ended.network_event_condition_id).to.equal(began.network_event_id)
  })

  it('keeps a condition open while the representative is absent', async () => {
    await seed_online()
    await insert_sample_range({
      first: 1,
      last: 2,
      online_at: () => ({ [REP_A]: 0, [REP_B]: 1 })
    })
    await insert_sample_range({
      first: 3,
      last: 5,
      online_at: () => ({ [REP_B]: 1 })
    })
    await detect_uptime_network_events()

    const events = await list_events()
    expect(events.map((event) => event.network_event_phase)).to.deep.equal([
      'began'
    ])
    const [state] = await knex('network_event_detector_state').where({
      detector_name: DETECTOR_NAME,
      subject_key: REP_A
    })
    expect(state.detector_state.open.representative_offline.began_at).to.equal(
      sample_timestamp(1)
    )
  })

  it('opens nothing for a representative first seen offline', async () => {
    await seed_online()
    await insert_sample_range({
      first: 1,
      last: 4,
      online_at: () => ({ [REP_A]: 1, [REP_B]: 0 })
    })
    await detect_uptime_network_events()

    expect(await list_events()).to.have.length(0)
    expect(
      await knex('network_event_detector_state').where({
        detector_name: DETECTOR_NAME,
        subject_key: REP_B
      })
    ).to.have.length(0)
  })

  it('seeds the first run from the latest sample only', async () => {
    await insert_sample_range({
      first: 0,
      last: 2,
      online_at: (index) => ({ [REP_A]: index === 2 ? 0 : 1, [REP_B]: 1 })
    })
    const result = await detect_uptime_network_events()

    expect(result.evaluated_count).to.equal(1)
    const events = await list_events()
    expect(events).to.have.length(1)
    expect(events[0].representative_account).to.equal(REP_A)
    expect(events[0].evidence.first_observation).to.equal(true)
    expect(events[0].evidence.began_at).to.equal(sample_timestamp(2))
    expect(
      await knex('network_event_detector_state').where({
        detector_name: DETECTOR_NAME
      })
    ).to.have.length(2)
    expect(await list_coverage()).to.deep.equal([
      [sample_timestamp(2), sample_timestamp(2)]
    ])
  })

  it('tiles coverage across consecutive samples and leaves a gap', async () => {
    await seed_online()
    const after_gap = sample_timestamp(2) + MAX_UPTIME_SAMPLE_GAP_SECONDS + 1
    await insert_samples([
      { timestamp: sample_timestamp(1), online_by_account: { [REP_A]: 1 } },
      { timestamp: sample_timestamp(2), online_by_account: { [REP_A]: 1 } },
      { timestamp: after_gap, online_by_account: { [REP_A]: 1 } }
    ])
    await detect_uptime_network_events()

    expect(await list_coverage()).to.deep.equal([
      [sample_timestamp(0), sample_timestamp(0)],
      [sample_timestamp(0), sample_timestamp(1)],
      [sample_timestamp(1), sample_timestamp(2)],
      [after_gap, after_gap]
    ])
  })

  it('does not count offline samples either side of a gap as consecutive', async () => {
    await seed_online()
    const after_gap = sample_timestamp(1) + MAX_UPTIME_SAMPLE_GAP_SECONDS + 1
    await insert_samples([
      { timestamp: sample_timestamp(1), online_by_account: { [REP_A]: 0 } },
      { timestamp: after_gap, online_by_account: { [REP_A]: 0 } }
    ])
    await detect_uptime_network_events()
    expect(await list_events()).to.have.length(0)

    // the pending count restarted after the gap, so one more sample confirms
    await insert_samples([
      {
        timestamp: after_gap + SAMPLE_SECONDS,
        online_by_account: { [REP_A]: 0 }
      }
    ])
    await detect_uptime_network_events()
    const events = await list_events()
    expect(events).to.have.length(1)
    expect(events[0].evidence.began_at).to.equal(after_gap)
  })

  it('does not carry a pending offline sample across a gap between runs', async () => {
    await seed_online()
    await insert_sample_range({
      first: 1,
      last: 1,
      online_at: () => ({ [REP_A]: 0 })
    })
    await detect_uptime_network_events()

    const after_gap = sample_timestamp(1) + MAX_UPTIME_SAMPLE_GAP_SECONDS + 1
    await insert_samples([
      { timestamp: after_gap, online_by_account: { [REP_A]: 0 } }
    ])
    await detect_uptime_network_events()
    expect(await list_events()).to.have.length(0)
  })

  it('carries a pending offline sample across runs', async () => {
    await seed_online()
    await insert_sample_range({
      first: 1,
      last: 1,
      online_at: () => ({ [REP_A]: 0 })
    })
    await detect_uptime_network_events()
    expect(await list_events()).to.have.length(0)

    await insert_sample_range({
      first: 2,
      last: 2,
      online_at: () => ({ [REP_A]: 0 })
    })
    await detect_uptime_network_events()
    const events = await list_events()
    expect(events).to.have.length(1)
    expect(events[0].evidence.began_at).to.equal(sample_timestamp(1))
  })

  it('adds no event rows when the samples are detected again', async () => {
    await insert_sample_range({
      first: 0,
      last: 0,
      online_at: () => ({ [REP_A]: 0, [REP_B]: 1 })
    })
    await detect_uptime_network_events()
    const seeded_states = await knex('network_event_detector_state').where({
      detector_name: DETECTOR_NAME
    })
    await insert_sample_range({
      first: 1,
      last: 3,
      online_at: (index) => ({ [REP_A]: 1, [REP_B]: index === 3 ? 1 : 0 })
    })
    await detect_uptime_network_events()
    const first_count = (await list_events()).length
    expect(first_count).to.equal(4)

    // replay samples 1..3 from the state the first run left
    await knex('network_event_detector_state').del()
    await knex('network_event_detector_state').insert(seeded_states)
    await knex('etl_state')
      .where({ table_name: DETECTOR_NAME })
      .update({ watermark_at: new Date(sample_timestamp(0) * 1000) })
    const replay = await detect_uptime_network_events()
    expect(replay.network_events).to.have.length(3)
    expect(replay.inserted_count).to.equal(0)

    // replay from scratch: the first run seeds from the latest sample again
    await knex('network_event_detector_state').del()
    await knex('etl_state').where({ table_name: DETECTOR_NAME }).del()
    await knex('representatives_uptime')
      .where('observed_at', '>', new Date(sample_timestamp(0) * 1000))
      .del()
    const first_run_replay = await detect_uptime_network_events()
    expect(first_run_replay.network_events).to.have.length(1)
    expect(first_run_replay.inserted_count).to.equal(0)
    expect(await list_events()).to.have.length(first_count)
  })

  it('writes nothing on a dry run', async () => {
    await insert_sample_range({
      first: 0,
      last: 0,
      online_at: () => ({ [REP_A]: 0 })
    })
    const result = await detect_uptime_network_events({ dry_run: true })
    expect(result.network_events).to.have.length(1)
    expect(await list_events()).to.have.length(0)
    expect(
      await knex('etl_state').where({ table_name: DETECTOR_NAME })
    ).to.have.length(0)
  })
})
