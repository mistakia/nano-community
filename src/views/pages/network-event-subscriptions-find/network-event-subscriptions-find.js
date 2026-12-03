import React, { useState } from 'react'
import { Link } from 'react-router-dom'
import Button from '@mui/material/Button'
import TextField from '@mui/material/TextField'

import Seo from '@components/seo'
import PageNavigation from '@components/page-navigation'
import {
  Turnstile,
  use_one_request
} from '@components/network-event-subscription'
import {
  are_subscriptions_open,
  recover_manage_links
} from '@core/network-event-subscriptions'

// The answer is the same whether or not the address has subscriptions, so
// the page never reveals who is subscribed.
export default function NetworkEventSubscriptionsFindPage() {
  const [email_address, set_email_address] = useState('')
  const [turnstile_token, set_turnstile_token] = useState(null)
  const [turnstile_reset_key, set_turnstile_reset_key] = useState(0)
  const [answer, set_answer] = useState(null)
  const [problem, set_problem] = useState(null)
  const [is_sending, run_one] = use_one_request()

  const send = () =>
    run_one(async () => {
      set_problem(null)
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email_address.trim())) {
        set_problem('Enter the email address you registered with.')
        return
      }
      try {
        const response = await recover_manage_links({
          email_address: email_address.trim(),
          turnstile_token
        })
        set_answer(response.message)
      } catch (error) {
        set_problem(error.message)
      } finally {
        set_turnstile_reset_key((key) => key + 1)
      }
    })

  return (
    <>
      <Seo
        title='Find My Nano Alert Subscriptions'
        description='Email yourself the manage links for your nano.community alert subscriptions'
        tags={['nano', 'network', 'events', 'alerts']}
      />
      <div className='event-subscription'>
        <div className='event-subscription__crumb'>
          <Link to='/network-events/subscriptions/new'>← Get alerts</Link>
        </div>
        <h1>Find my alerts</h1>
        <p className='event-subscription__lede'>
          Enter the email you registered with. We send one email listing every
          alert on it, each with a new manage link. Older manage links stop
          working; unsubscribe links in older emails keep working.
        </p>
        <div className='event-subscription__panel event-subscription__panel--padded'>
          <TextField
            id='event-subscription-find-email'
            size='small'
            type='email'
            label='Email address'
            value={email_address}
            disabled={Boolean(answer)}
            onChange={(event) => set_email_address(event.target.value)}
          />
          {answer ? (
            <div className='event-subscription__notice'>{answer}</div>
          ) : (
            <div className='event-subscription__submit'>
              {are_subscriptions_open ? (
                <Turnstile
                  on_token={set_turnstile_token}
                  reset_key={turnstile_reset_key}
                />
              ) : (
                <span className='event-subscription__helper'>
                  Link recovery is not open yet.
                </span>
              )}
              <Button
                variant='contained'
                disableElevation
                disabled={!turnstile_token || is_sending}
                onClick={send}>
                {is_sending ? 'Sending…' : 'Email my links'}
              </Button>
            </div>
          )}
          {problem && (
            <div className='event-subscription__error' role='alert'>
              {problem}
            </div>
          )}
        </div>
      </div>
      <PageNavigation />
    </>
  )
}
