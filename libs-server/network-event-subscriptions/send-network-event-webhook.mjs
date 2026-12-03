import https from 'https'
import net from 'net'

import resolve_public_webhook_address, {
  WebhookAddressRefused
} from './resolve-public-webhook-address.mjs'
import { sign_standard_webhook } from './sign-standard-webhook.mjs'
import { decrypt_with_keyring } from './network-event-subscription-secrets.mjs'
import { SEND_OUTCOMES } from './process-network-event-deliveries.mjs'

export const WEBHOOK_TIMEOUT_MS = 10 * 1000
export const WEBHOOK_RESPONSE_BODY_LIMIT_BYTES = 4 * 1024
const USER_AGENT = 'nano.community-network-events/1'

class WebhookTimeout extends Error {}

// A failure as stored and logged: a message this module or the vetting
// resolver wrote, else only the error's code or class. A system error's
// message can name the host (getaddrinfo ENOTFOUND, a certificate altname
// mismatch), so it is never kept.
export const describe_webhook_error = (error) =>
  error instanceof WebhookAddressRefused || error instanceof WebhookTimeout
    ? error.message
    : `send failed: ${error?.code ?? error?.name ?? 'unknown error'}`

// A sample event for Send test: the shape of a real representative_offline
// began row, with obviously sample values.
export const SAMPLE_NETWORK_EVENT = {
  network_event_sequence: 0,
  network_event_id: '0'.repeat(64),
  network_event_condition_id: '0'.repeat(64),
  network_event_type: 'representative_offline',
  network_event_phase: 'began',
  severity: 'warning',
  representative_account: `nano_1${'1'.repeat(59)}`,
  peer_address: null,
  node_id: null,
  evidence: { began_at: 1767225600 },
  observed_at: 1767225600,
  recorded_at: 1767225660
}

// POSTs a body to the URL over a socket pinned to the vetted addresses. TLS
// SNI and the Host header stay the URL's hostname. No redirect is followed,
// the whole exchange times out after 10 s, and at most 4 KiB of the response
// is read. resolve_address and agent are injectable for specs; production
// uses the vetting resolver and the default TLS trust store.
export const post_webhook = async ({
  webhook_url,
  body,
  headers,
  resolve_address = resolve_public_webhook_address,
  agent,
  timeout_ms = WEBHOOK_TIMEOUT_MS
}) => {
  const started_at_ms = Date.now()
  // The 10 s covers name resolution too, so a slow DNS server cannot hold a
  // send past it.
  let resolve_timer
  const resolved = await Promise.race([
    resolve_address({ webhook_url }),
    new Promise((resolve, reject) => {
      resolve_timer = setTimeout(
        () =>
          reject(
            new WebhookTimeout(`timed out after ${timeout_ms} ms resolving`)
          ),
        timeout_ms
      )
    })
  ]).finally(() => clearTimeout(resolve_timer))
  const remaining_ms = Math.max(1, timeout_ms - (Date.now() - started_at_ms))
  const pinned_lookup = (hostname, options, callback) => {
    if (options?.all) return callback(null, resolved.addresses)
    const [first] = resolved.addresses
    return callback(null, first.address, first.family)
  }

  return new Promise((resolve) => {
    let is_settled = false
    const settle = (result) => {
      if (is_settled) return
      is_settled = true
      clearTimeout(timer)
      resolve({ ...result, duration_ms: Date.now() - started_at_ms })
    }

    const request = https.request({
      method: 'POST',
      hostname: resolved.hostname,
      port: resolved.port,
      path: `${resolved.url.pathname}${resolved.url.search}`,
      // SNI carries a hostname only (RFC 6066), never an IP literal.
      servername: net.isIP(resolved.hostname) ? undefined : resolved.hostname,
      lookup: pinned_lookup,
      agent: agent ?? new https.Agent({ keepAlive: false }),
      headers: {
        'content-type': 'application/json',
        'content-length': Buffer.byteLength(body),
        'user-agent': USER_AGENT,
        ...headers
      }
    })
    const timer = setTimeout(() => {
      request.destroy(new WebhookTimeout(`timed out after ${timeout_ms} ms`))
    }, remaining_ms)

    request.on('response', (response) => {
      let received_bytes = 0
      response.on('data', (chunk) => {
        received_bytes += chunk.length
        if (received_bytes >= WEBHOOK_RESPONSE_BODY_LIMIT_BYTES) {
          response.destroy()
        }
      })
      const finish = () =>
        settle({
          response_status_code: response.statusCode,
          is_success: response.statusCode >= 200 && response.statusCode < 300
        })
      response.on('end', finish)
      response.on('close', finish)
    })
    request.on('error', (error) =>
      settle({
        response_status_code: null,
        is_success: false,
        error: describe_webhook_error(error)
      })
    )
    request.end(body)
  })
}

// The signing secrets of a destination: current, then previous while its
// rotation overlap lasts.
const get_signing_secrets = ({
  network_event_subscription_destination,
  now
}) => {
  const {
    webhook_signing_secret_encrypted,
    previous_webhook_signing_secret_encrypted,
    previous_webhook_signing_secret_expires_at
  } = network_event_subscription_destination
  const secrets = [decrypt_with_keyring(webhook_signing_secret_encrypted)]
  if (
    previous_webhook_signing_secret_encrypted &&
    previous_webhook_signing_secret_expires_at > now
  ) {
    secrets.push(
      decrypt_with_keyring(previous_webhook_signing_secret_encrypted)
    )
  }
  return secrets
}

const sign_and_post = async ({
  network_event_subscription_destination,
  message_id,
  envelope,
  now = new Date(),
  ...post_options
}) => {
  const body = JSON.stringify(envelope)
  const headers = sign_standard_webhook({
    secrets: get_signing_secrets({
      network_event_subscription_destination,
      now
    }),
    message_id,
    timestamp_seconds: Math.floor(now.getTime() / 1000),
    payload: body
  })
  return post_webhook({
    webhook_url: network_event_subscription_destination.webhook_url,
    body,
    headers,
    ...post_options
  })
}

// The worker's webhook sender. webhook-id is the delivery id, stable across
// retries, so a consumer deduplicates on it. A refused address is a failure
// like any other, so it retries and counts toward disabling.
export const send_network_event_webhook = async ({
  network_event_delivery_id,
  network_event_subscription_destination,
  network_event,
  ...post_options
}) => {
  try {
    const result = await sign_and_post({
      network_event_subscription_destination,
      message_id: network_event_delivery_id,
      envelope: { type: 'network_event', network_event },
      ...post_options
    })
    return {
      outcome: result.is_success
        ? SEND_OUTCOMES.delivered
        : SEND_OUTCOMES.failed,
      response_status_code: result.response_status_code,
      error: result.is_success
        ? null
        : (result.error ?? `responded ${result.response_status_code}`)
    }
  } catch (error) {
    return {
      outcome: SEND_OUTCOMES.failed,
      error: describe_webhook_error(error)
    }
  }
}

// Send test: the sample event under type network_event_test. It writes no
// delivery row and reports the status code and duration to the caller.
export const send_network_event_webhook_test = async ({
  network_event_subscription_destination,
  message_id,
  ...post_options
}) => {
  try {
    const result = await sign_and_post({
      network_event_subscription_destination,
      message_id,
      envelope: {
        type: 'network_event_test',
        network_event: SAMPLE_NETWORK_EVENT
      },
      ...post_options
    })
    return {
      response_status_code: result.response_status_code,
      duration_ms: result.duration_ms,
      error: result.is_success ? null : (result.error ?? null)
    }
  } catch (error) {
    return {
      response_status_code: null,
      duration_ms: null,
      error: describe_webhook_error(error)
    }
  }
}
