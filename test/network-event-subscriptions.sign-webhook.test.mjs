/* global describe it */
import chai from 'chai'

import {
  generate_webhook_signing_secret,
  sign_standard_webhook,
  verify_standard_webhook
} from '#libs-server/network-event-subscriptions/sign-standard-webhook.mjs'

const expect = chai.expect

// The test vector published with the Standard Webhooks reference libraries.
// base-secret-scan: declared-fixture
const VECTOR = {
  secret: 'whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw',
  message_id: 'msg_p5jXN8AQM9LWM0D4loKWxJek',
  timestamp_seconds: 1614265330,
  payload: '{"test": 2432232314}',
  signature: 'v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE='
}

describe('Standard Webhooks signing', () => {
  it('signs and verifies the published test vector', () => {
    const headers = sign_standard_webhook({
      secrets: [VECTOR.secret],
      message_id: VECTOR.message_id,
      timestamp_seconds: VECTOR.timestamp_seconds,
      payload: VECTOR.payload
    })
    expect(headers['webhook-signature']).to.equal(VECTOR.signature)
    expect(
      verify_standard_webhook({
        secret: VECTOR.secret,
        headers,
        payload: VECTOR.payload,
        now_seconds: VECTOR.timestamp_seconds
      })
    ).to.equal(true)
  })

  it('verifies a dual-signed header with either secret', () => {
    const current = generate_webhook_signing_secret()
    const previous = generate_webhook_signing_secret()
    const headers = sign_standard_webhook({
      secrets: [current, previous],
      message_id: 'delivery-1',
      timestamp_seconds: 1_800_000_000,
      payload: '{}'
    })
    expect(headers['webhook-signature'].split(' ')).to.have.length(2)
    for (const secret of [current, previous]) {
      expect(
        verify_standard_webhook({
          secret,
          headers,
          payload: '{}',
          now_seconds: 1_800_000_000
        })
      ).to.equal(true)
    }
    expect(
      verify_standard_webhook({
        secret: generate_webhook_signing_secret(),
        headers,
        payload: '{}',
        now_seconds: 1_800_000_000
      })
    ).to.equal(false)
  })

  it('refuses a changed body, a stale timestamp and missing headers', () => {
    const secret = generate_webhook_signing_secret()
    const headers = sign_standard_webhook({
      secrets: [secret],
      message_id: 'delivery-1',
      timestamp_seconds: 1_800_000_000,
      payload: '{"a":1}'
    })
    const verify = (overrides) =>
      verify_standard_webhook({
        secret,
        headers,
        payload: '{"a":1}',
        now_seconds: 1_800_000_000,
        ...overrides
      })
    expect(verify({ payload: '{"a":2}' })).to.equal(false)
    expect(verify({ now_seconds: 1_800_000_000 + 301 })).to.equal(false)
    expect(
      verify({ headers: { ...headers, 'webhook-id': undefined } })
    ).to.equal(false)
  })

  it('reads svix-prefixed headers and an unprefixed secret for Resend', () => {
    const secret = Buffer.alloc(32, 9).toString('base64')
    const signed = sign_standard_webhook({
      secrets: [secret],
      message_id: 'msg_1',
      timestamp_seconds: 1_800_000_000,
      payload: '{}'
    })
    const headers = {
      'svix-id': signed['webhook-id'],
      'svix-timestamp': signed['webhook-timestamp'],
      'svix-signature': signed['webhook-signature']
    }
    expect(
      verify_standard_webhook({
        secret: `whsec_${secret}`,
        headers,
        payload: '{}',
        header_prefix: 'svix',
        now_seconds: 1_800_000_000
      })
    ).to.equal(true)
  })
})
