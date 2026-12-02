import crypto from 'crypto'

import config from '#config'

// Cloudflare Turnstile's server check: a form-body POST of the secret and the
// client token, with the visitor IP and an idempotency key so a retry is
// safe. A token is valid for 300 seconds and single use is best effort, so
// callers never rely on it alone against a double submit. Fails closed: a
// missing secret, a timeout or any error refuses.

export const TURNSTILE_SITEVERIFY_URL =
  'https://challenges.cloudflare.com/turnstile/v0/siteverify'
const TURNSTILE_TIMEOUT_MS = 10 * 1000
const MAX_TOKEN_LENGTH = 2048

const verify_turnstile_token = async ({
  turnstile_token,
  remote_ip,
  fetch_function = fetch,
  timeout_ms = TURNSTILE_TIMEOUT_MS
}) => {
  const secret = config.network_event_delivery?.turnstile_secret_key
  if (!secret) return { success: false, error_codes: ['not-configured'] }
  if (
    typeof turnstile_token !== 'string' ||
    !turnstile_token ||
    turnstile_token.length > MAX_TOKEN_LENGTH
  ) {
    return { success: false, error_codes: ['missing-input-response'] }
  }

  const form = new URLSearchParams({
    secret,
    response: turnstile_token,
    idempotency_key: crypto.randomUUID()
  })
  if (remote_ip) form.set('remoteip', remote_ip)

  try {
    const response = await fetch_function(TURNSTILE_SITEVERIFY_URL, {
      method: 'POST',
      body: form,
      signal: AbortSignal.timeout(timeout_ms)
    })
    if (!response.ok) {
      return { success: false, error_codes: [`http-${response.status}`] }
    }
    const result = await response.json()
    return {
      success: result.success === true,
      error_codes: result['error-codes'] ?? []
    }
  } catch (error) {
    return { success: false, error_codes: [`request-failed: ${error.name}`] }
  }
}

export default verify_turnstile_token
