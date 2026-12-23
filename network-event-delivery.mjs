import debug from 'debug'

import db from '#db'
import report_job from '#libs-server/report-job.mjs'
import enqueue_network_event_deliveries from '#libs-server/network-event-subscriptions/enqueue-network-event-deliveries.mjs'
import process_network_event_deliveries, {
  describe_internal_error,
  prune_network_event_subscription_rows
} from '#libs-server/network-event-subscriptions/process-network-event-deliveries.mjs'
import summarize_network_event_delivery_health from '#libs-server/network-event-subscriptions/summarize-network-event-delivery-health.mjs'
import { send_network_event_webhook } from '#libs-server/network-event-subscriptions/send-network-event-webhook.mjs'
import { create_network_event_email_senders } from '#libs-server/network-event-subscriptions/send-network-event-email.mjs'
import { reencrypt_keyring_columns } from '#libs-server/network-event-subscriptions/network-event-subscription-secrets.mjs'

// The network event subscription worker: every 15 seconds it enqueues new
// public events for matching destinations, then sends whatever is due. One
// pm2 fork-mode process; a deploy-restart overlap is covered by the cursor
// lock and the claim leases. Logs name ids and channels only, never an
// address, URL or token, so a failure is logged and reported by its class and
// code alone: a database error's message carries the query's bindings.

const log = debug('network-event-delivery')
debug.enable(process.env.DEBUG || 'network-event-delivery*')

const JOB_ID = 'network-event-delivery'
const POLL_SECONDS = 15
const HEARTBEAT_MINUTES = 5
const MAINTENANCE_MINUTES = 60
const ENQUEUE_BATCH_SIZE = 500

// Without a Resend key the email senders report not configured: alert and
// account emails stay pending and the backlog alarm surfaces them.
const senders = {
  send_webhook: send_network_event_webhook,
  ...create_network_event_email_senders({ db })
}

const has_activity = (result) =>
  Object.values(result).some((value) => typeof value === 'number' && value > 0)

const run_cycle = async () => {
  const now = new Date()
  let enqueued
  do {
    enqueued = await enqueue_network_event_deliveries({
      db,
      now,
      batch_size: ENQUEUE_BATCH_SIZE
    })
    if (enqueued.network_event_count) {
      log(JSON.stringify({ type: 'enqueue', ...enqueued }))
    }
  } while (enqueued.network_event_count === ENQUEUE_BATCH_SIZE)

  // A fresh time for the sends: enqueue can take a while catching up, and the
  // claim leases and sent_at must start when the send pass does.
  const processed = await process_network_event_deliveries({
    db,
    now: new Date(),
    senders
  })
  if (has_activity(processed)) {
    log(JSON.stringify({ type: 'process', ...processed }))
  }
}

const run_maintenance = async () => {
  const now = new Date()
  const pruned = await prune_network_event_subscription_rows({ db, now })
  const reencrypted = await reencrypt_keyring_columns({ db })
  if (has_activity({ ...pruned, ...reencrypted })) {
    log(JSON.stringify({ type: 'maintenance', ...pruned, ...reencrypted }))
  }
}

const main = async () => {
  let is_stopping = false
  let in_flight = null
  let last_cycle_error = null
  let last_cycle_completed_at = null

  const send_heartbeat = async () => {
    try {
      const { summary, alarms } = await summarize_network_event_delivery_health(
        {
          db,
          now: new Date()
        }
      )
      const payload = {
        ...summary,
        alarms,
        last_cycle_error,
        last_cycle_completed_at
      }
      log(JSON.stringify({ type: 'heartbeat', ...payload }))
      // One report per tick. The health summary is the goal check, so a tick
      // with no alarms is a verified success and a tick with alarms a failure.
      await report_job({
        job_id: JOB_ID,
        outcome: alarms.length ? 'failure' : 'success',
        reason: alarms.length ? alarms.join('; ') : undefined,
        schedule: `${HEARTBEAT_MINUTES}m`,
        payload
      })
    } catch (error) {
      const description = describe_internal_error(error)
      log(`heartbeat failed: ${description}`)
      await report_job({
        job_id: JOB_ID,
        outcome: 'failure',
        reason: `health check failed: ${description}`
      })
    }
  }

  // Cycles never overlap: the next is scheduled when the last settles. A
  // failed cycle (a database outage) is logged and retried next tick; the
  // cursor and leases make the retry safe.
  let cycle_timer = null
  const schedule_cycle = () => {
    if (is_stopping) return
    cycle_timer = setTimeout(async () => {
      in_flight = run_cycle()
        .then(() => {
          last_cycle_error = null
          last_cycle_completed_at = new Date().toISOString()
        })
        .catch((error) => {
          last_cycle_error = describe_internal_error(error)
          log(`cycle failed: ${last_cycle_error}`)
        })
      await in_flight
      in_flight = null
      schedule_cycle()
    }, POLL_SECONDS * 1000)
  }

  const every = (minutes, task) =>
    setInterval(
      () => {
        task().catch((error) =>
          log(`task failed: ${describe_internal_error(error)}`)
        )
      },
      minutes * 60 * 1000
    )
  const timers = [
    every(HEARTBEAT_MINUTES, send_heartbeat),
    every(MAINTENANCE_MINUTES, run_maintenance)
  ]

  // SIGTERM lets an in-flight cycle finish its sends before exit; pm2's
  // kill_timeout covers the longest cycle.
  const stop = async (signal) => {
    if (is_stopping) return
    is_stopping = true
    log(`stopping on ${signal}`)
    clearTimeout(cycle_timer)
    for (const timer of timers) clearInterval(timer)
    if (in_flight) {
      log('waiting for the in-flight cycle')
      await in_flight
    }
    await db.destroy()
    log('stopped')
    process.exit(0)
  }
  process.on('SIGINT', () => stop('SIGINT'))
  process.on('SIGTERM', () => stop('SIGTERM'))

  log(`delivering network event subscriptions every ${POLL_SECONDS} s`)
  await send_heartbeat()
  schedule_cycle()
}

main().catch((error) => {
  console.error(`failed to start: ${describe_internal_error(error)}`)
  process.exit(1)
})
