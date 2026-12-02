import crypto from 'crypto'

// Standard Webhooks (https://www.standardwebhooks.com): the signed content is
// `${message_id}.${timestamp_seconds}.${payload}`, HMAC-SHA256 under the
// base64-decoded secret after its whsec_ prefix, sent as `v1,<base64>`.
// Several signatures are space-separated, which secret rotation relies on.
// The spec names no timestamp tolerance; 5 minutes is this site's choice.

export const SECRET_PREFIX = 'whsec_'
export const TIMESTAMP_TOLERANCE_SECONDS = 5 * 60

export const generate_webhook_signing_secret = () =>
  `${SECRET_PREFIX}${crypto.randomBytes(32).toString('base64')}`

// Resend's docs do not state the whsec_ prefix, so it is stripped only when
// present.
const decode_secret = (secret) =>
  Buffer.from(
    secret.startsWith(SECRET_PREFIX)
      ? secret.slice(SECRET_PREFIX.length)
      : secret,
    'base64'
  )

export const compute_standard_webhook_signature = ({
  secret,
  message_id,
  timestamp_seconds,
  payload
}) =>
  `v1,${crypto
    .createHmac('sha256', decode_secret(secret))
    .update(`${message_id}.${timestamp_seconds}.${payload}`)
    .digest('base64')}`

// Outbound headers. secrets is the current secret, then the previous one
// while a rotation overlaps, so a consumer holding either verifies.
export const sign_standard_webhook = ({
  secrets,
  message_id,
  timestamp_seconds,
  payload
}) => ({
  'webhook-id': message_id,
  'webhook-timestamp': String(timestamp_seconds),
  'webhook-signature': secrets
    .map((secret) =>
      compute_standard_webhook_signature({
        secret,
        message_id,
        timestamp_seconds,
        payload
      })
    )
    .join(' ')
})

// Verifies an inbound request over its raw body. header_prefix is 'webhook'
// for the spec's header names and 'svix' for Resend's. Header names are read
// lower-case, as Node delivers them.
export const verify_standard_webhook = ({
  secret,
  headers,
  payload,
  header_prefix = 'webhook',
  now_seconds = Math.floor(Date.now() / 1000),
  tolerance_seconds = TIMESTAMP_TOLERANCE_SECONDS
}) => {
  const message_id = headers[`${header_prefix}-id`]
  const timestamp = headers[`${header_prefix}-timestamp`]
  const signature_header = headers[`${header_prefix}-signature`]
  if (!message_id || !timestamp || !signature_header) return false
  if (!/^\d+$/.test(timestamp)) return false
  if (Math.abs(now_seconds - Number(timestamp)) > tolerance_seconds)
    return false

  const expected = Buffer.from(
    compute_standard_webhook_signature({
      secret,
      message_id,
      timestamp_seconds: timestamp,
      payload
    })
  )
  return signature_header.split(' ').some((signature) => {
    const received = Buffer.from(signature)
    return (
      received.length === expected.length &&
      crypto.timingSafeEqual(received, expected)
    )
  })
}
