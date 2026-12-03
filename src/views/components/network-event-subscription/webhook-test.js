import React, { useState } from 'react'
import PropTypes from 'prop-types'
import Button from '@mui/material/Button'

import use_one_request from './use-one-request'
import { test_destination } from '@core/network-event-subscriptions'
import { EMAIL_CADENCES } from '#common/network-event-subscriptions.mjs'

export const EMAIL_CADENCE_LABELS = {
  [EMAIL_CADENCES.each_event]: 'Each event',
  [EMAIL_CADENCES.hourly_digest]: 'Hourly digest',
  [EMAIL_CADENCES.daily_digest]: 'Daily digest'
}

// Send test: a sample event under type network_event_test, with the status
// code and duration it got back. The API refuses a test until the
// subscription is confirmed, so the button waits for that.
export const WebhookTest = ({
  network_event_subscription_id,
  network_event_subscription_destination_id,
  token,
  webhook_url,
  is_waiting_for_confirmation = false
}) => {
  const [result, set_result] = useState(null)
  const [is_sending, run_one] = use_one_request()

  const send = () =>
    run_one(async () => {
      try {
        const response = await test_destination({
          network_event_subscription_id,
          network_event_subscription_destination_id,
          token
        })
        set_result({ ...response, tested_at: Date.now() })
      } catch (error) {
        set_result({ error: error.message, tested_at: Date.now() })
      }
    })

  const is_ok =
    result &&
    !result.error &&
    result.response_status_code >= 200 &&
    result.response_status_code < 300

  return (
    <div className='event-subscription__stack'>
      <div className='event-subscription__inline'>
        <Button
          size='small'
          onClick={send}
          disabled={is_sending || is_waiting_for_confirmation}>
          {is_sending ? 'Sending…' : 'Send test'}
        </Button>
        <span className='event-subscription__helper'>
          A sample <code>representative_offline</code> event to{' '}
          <code>{webhook_url}</code>
        </span>
      </div>
      {is_waiting_for_confirmation && (
        <div className='event-subscription__helper'>
          Send test works once you click the confirmation link in your email.
        </div>
      )}
      {result && (
        <div className='event-subscription__helper'>
          <span
            className={`event-subscription__status-dot ${is_ok ? '' : 'stopped'}`}
          />
          {is_ok
            ? `Delivered · ${result.response_status_code} in ${result.duration_ms} ms`
            : `Failed · ${
                result.response_status_code
                  ? `${result.response_status_code}${result.duration_ms !== null && result.duration_ms !== undefined ? ` in ${result.duration_ms} ms` : ''}`
                  : result.error
              }`}
        </div>
      )}
    </div>
  )
}

WebhookTest.propTypes = {
  network_event_subscription_id: PropTypes.string.isRequired,
  network_event_subscription_destination_id: PropTypes.string.isRequired,
  token: PropTypes.string.isRequired,
  webhook_url: PropTypes.string.isRequired,
  is_waiting_for_confirmation: PropTypes.bool
}
