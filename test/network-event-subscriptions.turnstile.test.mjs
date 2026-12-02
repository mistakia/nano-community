/* global describe it */
import chai from 'chai'

import verify_turnstile_token, {
  TURNSTILE_SITEVERIFY_URL
} from '#libs-server/network-event-subscriptions/verify-turnstile-token.mjs'

const expect = chai.expect

const json_response = (status, body) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' }
  })

describe('Turnstile verification', () => {
  it('posts a form body and accepts a success', async () => {
    let request = null
    const result = await verify_turnstile_token({
      turnstile_token: 'client-token',
      remote_ip: '203.0.113.5',
      fetch_function: async (url, options) => {
        request = { url, options }
        return json_response(200, { success: true, 'error-codes': [] })
      }
    })
    expect(result.success).to.equal(true)
    expect(request.url).to.equal(TURNSTILE_SITEVERIFY_URL)
    expect(request.options.body).to.be.instanceOf(URLSearchParams)
    expect(request.options.body.get('response')).to.equal('client-token')
    expect(request.options.body.get('remoteip')).to.equal('203.0.113.5')
    expect(request.options.body.get('idempotency_key')).to.match(
      /^[0-9a-f-]{36}$/
    )
    expect(request.options.body.get('secret').length).to.be.above(0)
  })

  it('refuses a failed check with its error codes', async () => {
    const result = await verify_turnstile_token({
      turnstile_token: 'client-token',
      fetch_function: async () =>
        json_response(200, {
          success: false,
          'error-codes': ['invalid-input-response']
        })
    })
    expect(result).to.deep.equal({
      success: false,
      error_codes: ['invalid-input-response']
    })
  })

  it('fails closed on a timeout, a server error and a missing token', async () => {
    const timed_out = await verify_turnstile_token({
      turnstile_token: 'client-token',
      timeout_ms: 50,
      fetch_function: (url, options) =>
        new Promise((resolve, reject) => {
          options.signal.addEventListener('abort', () =>
            reject(options.signal.reason)
          )
        })
    })
    expect(timed_out.success).to.equal(false)

    const server_error = await verify_turnstile_token({
      turnstile_token: 'client-token',
      fetch_function: async () => json_response(500, {})
    })
    expect(server_error.success).to.equal(false)

    let called = false
    const missing = await verify_turnstile_token({
      turnstile_token: '',
      fetch_function: async () => {
        called = true
      }
    })
    expect(missing.success).to.equal(false)
    expect(called).to.equal(false)
  })
})
