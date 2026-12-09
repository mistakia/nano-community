import debug from 'debug'
import fetch from 'node-fetch'

import { isMain, nanodb_keep_alive_agent } from '#common'
import config from '#config'
import report_job from '#libs-server/report-job.mjs'
import { seconds_to_date } from '#libs-server/epoch-seconds.mjs'
import db from '#db'

const logger = debug('import-accounts-rep')

// 1 Nano in raw. The delegator snapshot has always been accounts at or above
// this, and nanodb's /accounts/delegators endpoint filters on it.
export const DELEGATOR_MIN_BALANCE = '1000000000000000000000000000000'
const PAGE_SIZE = 20000
const PAGE_TIMEOUT_MS = 60000
const IMPORT_TIMEOUT_MS = 10 * 60 * 1000

const fetch_delegator_page = async ({ after_account = '', page_size }) => {
  const search_params = new URLSearchParams({
    min_balance: DELEGATOR_MIN_BALANCE,
    limit: String(page_size)
  })
  if (after_account) search_params.set('after_account', after_account)

  const response = await fetch(
    `${config.nanodbAPI}/accounts/delegators?${search_params}`,
    { agent: nanodb_keep_alive_agent, timeout: PAGE_TIMEOUT_MS }
  )
  if (!response.ok) {
    throw new Error(`nanodb delegators returned ${response.status}`)
  }
  return response.json()
}

const fetch_delegators = async ({ page_size }) => {
  const rows = []
  let after_account = ''

  while (true) {
    const page = await fetch_delegator_page({ after_account, page_size })
    if (!Array.isArray(page)) {
      throw new Error('nanodb delegators returned a non-array body')
    }
    rows.push(...page)
    logger(`fetched ${page.length} rows (${rows.length} total)`)

    if (page.length < page_size) break
    after_account = page[page.length - 1].account
  }

  // An empty body means the endpoint or the floor is wrong; replacing the
  // snapshot with nothing would wipe a table the site serves from.
  if (rows.length === 0) {
    throw new Error('nanodb returned no delegators')
  }

  return rows
}

export const importAccountsRep = async ({
  page_size = PAGE_SIZE,
  observed_at = new Date()
} = {}) => {
  const rows = await fetch_delegators({ page_size })

  const inserts = rows.map((row) => ({
    account: row.account,
    representative: row.representative,
    balance: row.balance,
    observed_at
  }))

  // Replace the snapshot in one transaction: a run that fails partway leaves
  // the previous snapshot intact rather than a half-written one.
  await db.transaction(async (trx) => {
    for (let i = 0; i < inserts.length; i += 5000) {
      const chunk = inserts.slice(i, i + 5000)
      await trx('accounts_delegators')
        .insert(chunk)
        .onConflict('account')
        .merge()
    }
    await trx('accounts_delegators').whereNot({ observed_at }).del()
  })

  return { accounts: inserts.length }
}

if (isMain(import.meta.url)) {
  debug.enable('import-accounts-rep')
  const main = async () => {
    const start_time = Date.now()
    const observed_at = seconds_to_date(Math.round(Date.now() / 1000))
    let error
    let import_timer

    try {
      await Promise.race([
        importAccountsRep({ observed_at }),
        new Promise((resolve, reject) => {
          import_timer = setTimeout(
            () =>
              reject(
                new Error(
                  `delegator import passed its ${
                    IMPORT_TIMEOUT_MS / 60000
                  } minute timeout`
                )
              ),
            IMPORT_TIMEOUT_MS
          )
        })
      ])
    } catch (err) {
      error = err
      console.log(err)
    } finally {
      clearTimeout(import_timer)
    }

    await report_job({
      job_id: 'nano-community-import-accounts-rep',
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

export default importAccountsRep
