import React, { useEffect, useState } from 'react'
import PropTypes from 'prop-types'
import Button from '@mui/material/Button'

import { resend_confirmation } from '@core/network-event-subscriptions'
import Turnstile from './turnstile'
import use_one_request from './use-one-request'

const RESEND_INTERVAL_SECONDS = 60

// "Send it again", at most once a minute. sent_at is when the last
// confirmation was queued, so the wait starts from it.
export default function ResendConfirmation({
  network_event_subscription_id,
  token,
  sent_at
}) {
  const [turnstile_token, set_turnstile_token] = useState(null)
  const [turnstile_reset_key, set_turnstile_reset_key] = useState(0)
  const [last_sent_at, set_last_sent_at] = useState(sent_at)
  const [now, set_now] = useState(Date.now())
  const [message, set_message] = useState(null)
  const [is_sending, run_one] = use_one_request()

  useEffect(() => set_last_sent_at(sent_at), [sent_at])

  useEffect(() => {
    const timer = setInterval(() => set_now(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])

  const wait_seconds = last_sent_at
    ? Math.max(
        0,
        Math.ceil(RESEND_INTERVAL_SECONDS - (now - last_sent_at) / 1000)
      )
    : 0

  const send = () =>
    run_one(async () => {
      set_message(null)
      try {
        await resend_confirmation({
          network_event_subscription_id,
          token,
          turnstile_token
        })
        set_last_sent_at(Date.now())
        set_message('Sent again.')
      } catch (error) {
        set_message(error.message)
      } finally {
        set_turnstile_reset_key((key) => key + 1)
      }
    })

  return (
    <div className='event-subscription__stack'>
      <Turnstile
        on_token={set_turnstile_token}
        reset_key={turnstile_reset_key}
      />
      <div className='event-subscription__inline'>
        <Button
          size='small'
          variant='outlined'
          disabled={Boolean(wait_seconds) || !turnstile_token || is_sending}
          onClick={send}>
          {wait_seconds
            ? `Send it again in ${wait_seconds} s`
            : 'Send it again'}
        </Button>
        {message && (
          <span className='event-subscription__helper'>{message}</span>
        )}
      </div>
    </div>
  )
}

ResendConfirmation.propTypes = {
  network_event_subscription_id: PropTypes.string.isRequired,
  token: PropTypes.string.isRequired,
  sent_at: PropTypes.number
}
