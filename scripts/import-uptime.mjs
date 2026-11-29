import debug from 'debug'
import dayjs from 'dayjs'

import { rpc, groupBy, isMain } from '#common'
import report_job from '#libs-server/report-job.mjs'
import {
  epoch_seconds_sql,
  seconds_to_date
} from '#libs-server/epoch-seconds.mjs'
import config from '#config'
import db from '#db'
import { REPRESENTATIVE_TRACKING_MINIMUM_VOTING_WEIGHT } from '#constants'

const logger = debug('import-uptime')

const timestamp = Math.round(Date.now() / 1000)
const now = dayjs()

// A sample is degraded, and skipped, when it looks like a failure of our RPC
// sources rather than of the network: few representatives online AND few
// sources answering. A real mass outage still has the sources answering, so
// it is recorded at once. Skipped samples are never stored, so a failure
// cannot shrink the recent set it is judged against.
export const UPTIME_DEGRADED_ONLINE_SHARE = 0.5
export const UPTIME_DEGRADED_SOURCE_SHARE = 0.5
// The recent set must reach back past the longest import outage (about 4
// hours in production), because restarting nodes answer partially right after
// one.
export const UPTIME_RECENT_ONLINE_HOURS = 24

// Unions the representatives the RPC sources list online. A source answered
// only when it listed at least one representative: a restarting node answers
// with an empty set.
export const summarize_representatives_online_responses = ({ responses }) => {
  const online_accounts = new Set()
  let answered_source_count = 0
  for (const response of responses) {
    const value = response.status === 'fulfilled' ? response.value : null
    if (!value || value.error || !value.representatives) continue
    const accounts = Array.isArray(value.representatives)
      ? value.representatives
      : Object.keys(value.representatives)
    if (!accounts.length) continue
    answered_source_count += 1
    for (const account of accounts) online_accounts.add(account)
  }
  return { online_accounts: [...online_accounts], answered_source_count }
}

export const is_uptime_sample_degraded = ({
  online_count,
  answered_source_count,
  source_count,
  recent_online_count
}) => {
  if (online_count === 0) return true
  // No history yet (a fresh install): only the empty sample is refused.
  if (recent_online_count === 0) return false
  return (
    online_count < recent_online_count * UPTIME_DEGRADED_ONLINE_SHARE &&
    answered_source_count < source_count * UPTIME_DEGRADED_SOURCE_SHARE
  )
}

const count_recent_online_representatives = async () => {
  const row = await db('representatives_uptime')
    .countDistinct('account as recent_online_count')
    .where({ online: 1 })
    .where(
      'observed_at',
      '>',
      dayjs().subtract(UPTIME_RECENT_ONLINE_HOURS, 'hour').toDate()
    )
    .first()
  return Number(row.recent_online_count)
}

const importUptime = async () => {
  // get representatives online from multiple nodes
  const requests = config.rpcAddresses.map((url) =>
    rpc.representativesOnline({ url })
  )
  const responses = await Promise.allSettled(requests)

  const { online_accounts, answered_source_count } =
    summarize_representatives_online_responses({ responses })
  const recent_online_count = online_accounts.length
    ? await count_recent_online_representatives()
    : 0
  const sample = {
    online_count: online_accounts.length,
    answered_source_count,
    source_count: config.rpcAddresses.length,
    recent_online_count
  }
  if (is_uptime_sample_degraded(sample)) {
    throw new Error(
      `degraded uptime sample skipped: ${sample.online_count} online of ${sample.recent_online_count} recently online, ${sample.answered_source_count} of ${sample.source_count} sources answered`
    )
  }

  logger(
    `found ${online_accounts.length} online reps from ${answered_source_count} of ${config.rpcAddresses.length} sources`
  )

  const accountInserts = []
  for (const rep of online_accounts) {
    accountInserts.push({
      account: rep,
      representative: true,
      last_seen_at: seconds_to_date(timestamp)
    })
  }

  // update accounts table
  if (accountInserts.length) {
    logger(`saving/updating ${accountInserts.length} reps`)
    await db('accounts').insert(accountInserts).onConflict('account').merge()
  }

  // insert into uptime
  const onlineReps = accountInserts.map((p) => p.account)

  // limit to reps with a minimum voting weight
  // hard limit to 10k, sort by voting weight
  const offlineReps = await db('accounts')
    .select('accounts.account')
    .whereNotIn('accounts.account', onlineReps)
    .where({ representative: true })
    .leftJoin(
      'accounts_meta_index',
      'accounts.account',
      '=',
      'accounts_meta_index.account'
    )
    .orderByRaw('accounts_meta_index.weight desc nulls last')
    .where(
      'accounts_meta_index.weight',
      '>=',
      REPRESENTATIVE_TRACKING_MINIMUM_VOTING_WEIGHT
    )
    .limit(10000)

  const uptimeInserts = []
  for (const rep of onlineReps) {
    uptimeInserts.push({
      account: rep,
      online: 1,
      observed_at: seconds_to_date(timestamp)
    })
  }
  for (const rep of offlineReps) {
    uptimeInserts.push({
      account: rep.account,
      online: 0,
      observed_at: seconds_to_date(timestamp)
    })
  }

  if (uptimeInserts.length) {
    logger(`saving uptime for ${uptimeInserts.length} reps`)
    await db('representatives_uptime').insert(uptimeInserts)
  }

  // calculate rollup
  const uptime = await db('representatives_uptime')
    .select(
      'representatives_uptime.account',
      'representatives_uptime.online',
      db.raw(
        epoch_seconds_sql('representatives_uptime.observed_at', 'timestamp')
      )
    )
    .leftJoin(
      'accounts_meta_index',
      'representatives_uptime.account',
      '=',
      'accounts_meta_index.account'
    )
    .where(
      'representatives_uptime.observed_at',
      '>',
      dayjs().subtract('14', 'days').toDate()
    )
    .where(
      'accounts_meta_index.weight',
      '>=',
      REPRESENTATIVE_TRACKING_MINIMUM_VOTING_WEIGHT
    )

  // group by account
  const grouped = groupBy(uptime, 'account')

  // process each account
  for (const [account, values] of Object.entries(grouped)) {
    // rollup into groups of every hour
    const rollup = {}
    for (const d of values) {
      const diff = dayjs.unix(d.timestamp).diff(now, 'hour')
      const hour = Math.abs(diff)
      const interval = hour
      if (!rollup[interval]) rollup[interval] = [d]
      else rollup[interval].push(d)
    }

    const inserts = []
    // calculate uptime for each group
    for (const [interval, items] of Object.entries(rollup)) {
      let online = 1
      for (const value of items) {
        if (value.online === 0) {
          online = 0
          break
        }
      }
      inserts.push({
        account,
        interval,
        online
      })
    }

    // fill in missing intervals
    for (let i = 0; i < 355; i++) {
      const interval = String(i)
      if (!rollup[interval]) {
        inserts.push({
          account,
          interval,
          online: 0
        })
      }
    }

    if (inserts.length) {
      logger(`saving ${inserts.length} rollups for ${account}`)
      await db('representatives_uptime_rollup_hour')
        .insert(inserts)
        .onConflict(['account', 'interval'])
        .merge()
    }
  }

  // remove rows for representatives without uptime in the last 14 days
  const res = await db('representatives_uptime_rollup_hour')
    .whereNotIn('account', Object.keys(grouped))
    .delete()

  logger(
    `removed ${res} outdated rollup rows for representatives without uptime in the last 14 days`
  )
}

if (isMain(import.meta.url)) {
  debug.enable('import-uptime')
  const main = async () => {
    const start_time = Date.now()
    let error
    try {
      await importUptime()
    } catch (err) {
      error = err
      console.log(err)
    }

    await report_job({
      job_id: 'nano-community-import-uptime',
      success: !error,
      reason: error ? error.message : null,
      duration_ms: Date.now() - start_time
    })

    process.exit()
  }

  try {
    main()
  } catch (err) {
    console.log(err)
    process.exit()
  }
}

export default importUptime
