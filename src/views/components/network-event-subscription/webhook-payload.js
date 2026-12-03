import React from 'react'

import {
  DELIVERY_RETRY_DELAYS_MINUTES,
  WEBHOOK_DISABLE_AFTER_FAILURE_DAYS
} from '#common/network-event-subscriptions.mjs'

const format_minutes = (minutes) =>
  minutes < 60
    ? `${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`
    : `${minutes / 60} ${minutes === 60 ? 'hour' : 'hours'}`

const SAMPLE_ENVELOPE = `{
  "type": "network_event",
  "network_event": {
    "network_event_sequence": 48211,
    "network_event_id": "6f1c…",
    "network_event_condition_id": "6f1c…",
    "network_event_type": "representative_offline",
    "network_event_phase": "began",
    "severity": "warning",
    "representative_account": "nano_3chartsi6ja…",
    "evidence": { "began_at": 1764370800 },
    "observed_at": 1764371100,
    "recorded_at": 1764371281
  }
}`

const VERIFICATION_SNIPPET = `// npm install standardwebhooks
import { Webhook } from 'standardwebhooks'

const webhook = new Webhook(process.env.NANO_COMMUNITY_WEBHOOK_SECRET)

// In your POST handler, with the raw request body as a string:
const message = webhook.verify(raw_body, {
  'webhook-id': request.headers['webhook-id'],
  'webhook-timestamp': request.headers['webhook-timestamp'],
  'webhook-signature': request.headers['webhook-signature']
}) // throws when the signature or timestamp is wrong

// webhook-id stays the same across retries, so skip one you have seen.
if (message.type === 'network_event') {
  handle(message.network_event)
} // "network_event_test" is a Send test delivery`

export const WebhookPayloadPreview = () => (
  <details className='event-subscription__details'>
    <summary>What a delivery looks like</summary>
    <div className='event-subscription__helper'>
      Each delivery is a POST of one event, signed with HMAC-SHA256 in the{' '}
      <code>webhook-signature</code> header (Standard Webhooks). The{' '}
      <code>network_event</code> object is the one{' '}
      <a href='/getting-started-devs/network-events-api'>
        the Network Events API
      </a>{' '}
      serves:
    </div>
    <pre className='event-subscription__code'>{SAMPLE_ENVELOPE}</pre>
    <div className='event-subscription__helper'>
      A failed delivery is retried {DELIVERY_RETRY_DELAYS_MINUTES.length} times
      ({DELIVERY_RETRY_DELAYS_MINUTES.map(format_minutes).join(', ')}). A
      webhook failing for {WEBHOOK_DISABLE_AFTER_FAILURE_DAYS} days is disabled,
      and your email gets a notice. The manage page re-enables it.
    </div>
  </details>
)

export const WebhookVerificationSnippet = () => (
  <details className='event-subscription__details'>
    <summary>Verify in Node</summary>
    <div className='event-subscription__helper'>
      Any Standard Webhooks library works. In Node:
    </div>
    <pre className='event-subscription__code'>{VERIFICATION_SNIPPET}</pre>
  </details>
)
