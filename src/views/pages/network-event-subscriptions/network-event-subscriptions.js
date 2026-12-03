/* global window */
import React, { useEffect, useState } from 'react'
import PropTypes from 'prop-types'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import Button from '@mui/material/Button'
import Checkbox from '@mui/material/Checkbox'
import FormControlLabel from '@mui/material/FormControlLabel'
import TextField from '@mui/material/TextField'
import ToggleButton from '@mui/material/ToggleButton'
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup'

import Seo from '@components/seo'
import PageNavigation from '@components/page-navigation'
import {
  EMAIL_CADENCE_LABELS,
  ResendConfirmation,
  SecretValue,
  SubscriptionFilters,
  Turnstile,
  WebhookPayloadPreview,
  WebhookTest,
  WebhookVerificationSnippet,
  describe_representatives,
  describe_types,
  filters_problem,
  to_api_filters,
  use_one_request,
  with_aliases
} from '@components/network-event-subscription'
import {
  are_subscriptions_open,
  create_subscription,
  update_subscription
} from '@core/network-event-subscriptions'
import {
  NETWORK_EVENT_SEVERITIES,
  PUBLIC_NETWORK_EVENT_TYPES,
  REPRESENTATIVE_ACCOUNT_RE,
  get_network_event_type
} from '#common/network-event-types.mjs'
import {
  CONFIRMATION_EXPIRY_HOURS,
  DAILY_DIGEST_UTC_HOUR,
  EACH_EVENT_EMAIL_INTERVAL_MINUTES,
  EMAIL_CADENCES,
  EMAIL_HOLD_DOWN_MINUTES,
  SUBSCRIPTION_STATUSES,
  build_manage_url
} from '#common/network-event-subscriptions.mjs'

export const FEED_ATOM_PATH = '/api/network/events-feed.atom'
export const FEED_JSON_PATH = '/api/network/events-feed.json'

const EMAIL_CADENCE_HELP = {
  [EMAIL_CADENCES.each_event]: `At most one email every ${EACH_EVENT_EMAIL_INTERVAL_MINUTES} minutes. A condition that ends within ${EMAIL_HOLD_DOWN_MINUTES} minutes sends nothing.`,
  [EMAIL_CADENCES.hourly_digest]: `One email at the top of each hour with what happened. A condition that ends within ${EMAIL_HOLD_DOWN_MINUTES} minutes sends nothing.`,
  [EMAIL_CADENCES.daily_digest]: `One email a day at ${DAILY_DIGEST_UTC_HOUR}:00 UTC with what happened. A condition that ends within ${EMAIL_HOLD_DOWN_MINUTES} minutes sends nothing.`
}

const DEFAULT_TYPE_GROUP = 'representative_health'

// The form opens with what the entry point carried: representative_account
// (repeatable), network_event_type and severity, as on /network-events.
const initial_types = (query) => {
  const type = query.get('network_event_type')
  if (type && PUBLIC_NETWORK_EVENT_TYPES.includes(type)) return [type]
  const severity = query.get('severity')
  if (severity && NETWORK_EVENT_SEVERITIES.includes(severity)) {
    const matching = PUBLIC_NETWORK_EVENT_TYPES.filter(
      (item) => get_network_event_type(item).severity === severity
    )
    if (matching.length) return matching
  }
  return PUBLIC_NETWORK_EVENT_TYPES.filter(
    (item) =>
      get_network_event_type(item).network_event_type_group ===
      DEFAULT_TYPE_GROUP
  )
}

const initial_accounts = (query) => [
  ...new Set(
    query
      .getAll('representative_account')
      .flatMap((value) => value.split(','))
      .map((value) => value.trim())
      .filter((value) => REPRESENTATIVE_ACCOUNT_RE.test(value))
  )
]

const site_url = () =>
  typeof window === 'undefined'
    ? 'https://nano.community'
    : window.location.origin

const CheckInbox = ({ created, contact_email_address, on_address_change }) => {
  const subscription = created.network_event_subscription
  const [sent_at, set_sent_at] = useState(Date.now())
  const [is_editing, set_is_editing] = useState(false)
  const [address, set_address] = useState(contact_email_address)
  const [message, set_message] = useState(null)
  const [turnstile_token, set_turnstile_token] = useState(null)
  const [turnstile_reset_key, set_turnstile_reset_key] = useState(0)
  const [is_saving, run_one] = use_one_request()

  const save_address = () =>
    run_one(async () => {
      set_message(null)
      try {
        await update_subscription({
          network_event_subscription_id:
            subscription.network_event_subscription_id,
          token: created.management_token,
          changes: { contact_email_address: address.trim(), turnstile_token }
        })
        on_address_change(address.trim())
        set_sent_at(Date.now())
        set_is_editing(false)
      } catch (error) {
        set_message(error.message)
      } finally {
        set_turnstile_reset_key((key) => key + 1)
      }
    })

  return (
    <>
      <h1>Check your inbox</h1>
      <p className='event-subscription__lede'>
        We sent a confirmation link to <strong>{contact_email_address}</strong>.
        Your alerts start once you click it. The link expires in{' '}
        {CONFIRMATION_EXPIRY_HOURS} hours.
      </p>
      <SubscriptionSummary created={created} />
      <div className='event-subscription__heading'>Nothing arrived?</div>
      <div className='event-subscription__panel event-subscription__panel--padded'>
        <div className='event-subscription__helper'>
          Check your spam folder, or send it again (once a minute).
        </div>
        <ResendConfirmation
          network_event_subscription_id={
            subscription.network_event_subscription_id
          }
          token={created.management_token}
          sent_at={sent_at}
        />
        {is_editing ? (
          <div className='event-subscription__inline'>
            <TextField
              size='small'
              type='email'
              label='Email address'
              value={address}
              onChange={(event) => set_address(event.target.value)}
            />
            <Button
              variant='outlined'
              disabled={is_saving || !turnstile_token}
              onClick={save_address}>
              Save and send
            </Button>
            <Button onClick={() => set_is_editing(false)}>Cancel</Button>
            <Turnstile
              on_token={set_turnstile_token}
              reset_key={turnstile_reset_key}
            />
          </div>
        ) : (
          <div className='event-subscription__helper'>
            Wrong address?{' '}
            <Button size='small' onClick={() => set_is_editing(true)}>
              Edit
            </Button>
          </div>
        )}
        {message && (
          <div className='event-subscription__error' role='alert'>
            {message}
          </div>
        )}
      </div>
    </>
  )
}

CheckInbox.propTypes = {
  created: PropTypes.object.isRequired,
  contact_email_address: PropTypes.string.isRequired,
  on_address_change: PropTypes.func.isRequired
}

const SubscriptionSummary = ({ created }) => {
  const subscription = created.network_event_subscription
  const email = subscription.destinations.find(
    (destination) => destination.delivery_channel === 'email'
  )
  const webhook_count = subscription.destinations.filter(
    (destination) => destination.delivery_channel === 'webhook'
  ).length
  const delivery = [
    email &&
      `Email, ${EMAIL_CADENCE_LABELS[email.email_cadence].toLowerCase()}`,
    webhook_count && 'Webhook'
  ]
    .filter(Boolean)
    .join(' and ')
  return (
    <div className='event-subscription__panel event-subscription__panel--padded'>
      <dl className='event-subscription__kv'>
        <dt>Representatives</dt>
        <dd>{describe_representatives(created.filters)}</dd>
        <dt>Events</dt>
        <dd>{describe_types(subscription)}</dd>
        <dt>Delivery</dt>
        <dd>{delivery}</dd>
      </dl>
    </div>
  )
}

SubscriptionSummary.propTypes = {
  created: PropTypes.object.isRequired
}

const WebhookCreated = ({ created, contact_email_address }) => {
  const navigate = useNavigate()
  const subscription = created.network_event_subscription
  const manage_url = build_manage_url({
    site_url: site_url(),
    network_event_subscription_id: subscription.network_event_subscription_id,
    management_token: created.management_token
  })
  const has_email = subscription.destinations.some(
    (destination) => destination.delivery_channel === 'email'
  )

  return (
    <>
      <h1>Webhook created</h1>
      <p className='event-subscription__lede'>
        Save the values below now. They are shown once.
      </p>
      <div className='event-subscription__notice'>
        Deliveries start once you click the confirmation link we sent to{' '}
        <strong>{contact_email_address}</strong>
        {has_email ? ', for email and webhook alike' : ''}.
      </div>
      {created.webhook_signing_secrets.map((secret) => {
        const destination = subscription.destinations.find(
          (item) =>
            item.network_event_subscription_destination_id ===
            secret.network_event_subscription_destination_id
        )
        return (
          <div key={secret.network_event_subscription_destination_id}>
            <div className='event-subscription__heading'>Signing secret</div>
            <div className='event-subscription__panel event-subscription__panel--padded'>
              <SecretValue value={secret.webhook_signing_secret} />
              <div className='event-subscription__helper'>
                Verify each delivery’s <code>webhook-signature</code> header
                with it.
              </div>
              <WebhookVerificationSnippet />
            </div>
            <div className='event-subscription__heading'>Test it</div>
            <div className='event-subscription__panel event-subscription__panel--padded'>
              <WebhookTest
                network_event_subscription_id={
                  subscription.network_event_subscription_id
                }
                network_event_subscription_destination_id={
                  secret.network_event_subscription_destination_id
                }
                token={created.management_token}
                webhook_url={destination?.webhook_url || ''}
                is_waiting_for_confirmation={
                  subscription.subscription_status ===
                  SUBSCRIPTION_STATUSES.pending_confirmation
                }
              />
            </div>
          </div>
        )
      })}
      <div className='event-subscription__heading'>Manage link</div>
      <div className='event-subscription__panel event-subscription__panel--padded'>
        <SecretValue value={manage_url} />
        <div className='event-subscription__helper'>
          Anyone with this link can change or delete the alert. The confirmation
          email carries it too. Lost it later?{' '}
          <Link to='/network-events/subscriptions/find'>
            Email me my manage links
          </Link>
          .
        </div>
      </div>
      <div className='event-subscription__submit'>
        <span />
        <Button
          variant='outlined'
          onClick={() => navigate(manage_url.slice(site_url().length))}>
          Done
        </Button>
      </div>
    </>
  )
}

WebhookCreated.propTypes = {
  created: PropTypes.object.isRequired,
  contact_email_address: PropTypes.string.isRequired
}

const SubscriptionForm = ({ on_created }) => {
  const location = useLocation()
  const [filters, set_filters] = useState(() => {
    const query = new URLSearchParams(location.search)
    return {
      is_all_representatives: query.get('representatives') === 'all',
      representatives: initial_accounts(query).map((account) => ({
        account,
        alias: null
      })),
      network_event_types: initial_types(query),
      include_condition_ended_events: true
    }
  })
  const [contact_email_address, set_contact_email_address] = useState('')
  const [use_email, set_use_email] = useState(true)
  const [email_cadence, set_email_cadence] = useState(EMAIL_CADENCES.each_event)
  const [use_webhook, set_use_webhook] = useState(false)
  const [webhook_url, set_webhook_url] = useState('')
  const [turnstile_token, set_turnstile_token] = useState(null)
  const [turnstile_reset_key, set_turnstile_reset_key] = useState(0)
  const [problem, set_problem] = useState(null)
  const [is_submitting, run_one] = use_one_request()

  // Pre-filled accounts read by alias once the labels arrive.
  useEffect(() => {
    const accounts = filters.representatives.map(({ account }) => account)
    if (!accounts.length) return
    with_aliases(accounts).then((representatives) =>
      set_filters((current) => ({
        ...current,
        representatives: current.representatives.map(
          (item) =>
            representatives.find(({ account }) => account === item.account) ||
            item
        )
      }))
    )
  }, [])

  const form_problem = () => {
    const filter_problem = filters_problem(filters)
    if (filter_problem) return filter_problem
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contact_email_address.trim())) {
      return 'Enter your email address.'
    }
    if (!use_email && !use_webhook) {
      return 'Pick at least one way to receive alerts.'
    }
    if (use_webhook && !/^https:\/\/[^\s]+$/.test(webhook_url.trim())) {
      return 'The webhook URL must start with https://.'
    }
    if (!turnstile_token) return 'Wait for the human check to finish.'
    return null
  }

  const submit = () =>
    run_one(async () => {
      const current_problem = form_problem()
      set_problem(current_problem)
      if (current_problem) return
      const destinations = []
      if (use_email)
        destinations.push({ delivery_channel: 'email', email_cadence })
      if (use_webhook) {
        destinations.push({
          delivery_channel: 'webhook',
          webhook_url: webhook_url.trim()
        })
      }
      try {
        const created = await create_subscription({
          ...to_api_filters(filters),
          contact_email_address: contact_email_address.trim(),
          destinations,
          turnstile_token
        })
        on_created({
          ...created,
          filters,
          contact_email_address: contact_email_address.trim()
        })
      } catch (error) {
        set_problem(error.message)
        set_turnstile_reset_key((key) => key + 1)
      }
    })

  return (
    <>
      <div className='event-subscription__crumb'>
        <Link to='/network-events'>← Network Events</Link>
      </div>
      <h1>Get alerts</h1>
      <p className='event-subscription__lede'>
        Receive network events by email or webhook as they are recorded. No
        account needed: your email is your key. Every alert email carries a link
        to change or stop it.
      </p>
      {new URLSearchParams(location.search).get('deleted') && (
        <div className='event-subscription__notice'>The alert was deleted.</div>
      )}
      <div className='event-subscription__notice'>
        Already have alerts?{' '}
        <Link to='/network-events/subscriptions/find'>
          Email me my manage links
        </Link>
      </div>
      <SubscriptionFilters filters={filters} on_change={set_filters} numbered />
      <div className='event-subscription__heading'>
        <span className='event-subscription__step'>3</span>
        Where to send
      </div>
      <div className='event-subscription__panel event-subscription__panel--padded'>
        <TextField
          size='small'
          type='email'
          label='Your email: confirms the alert and receives its manage link'
          placeholder='you@example.com'
          value={contact_email_address}
          onChange={(event) => set_contact_email_address(event.target.value)}
        />
        <div className='event-subscription__helper'>
          Pick one or both. Both get the same events.
        </div>
        <div className='event-subscription__panel'>
          <div className='event-subscription__row'>
            <FormControlLabel
              control={
                <Checkbox
                  size='small'
                  checked={use_email}
                  onChange={(event) => set_use_email(event.target.checked)}
                />
              }
              label='Email me'
            />
          </div>
          {use_email && (
            <div className='event-subscription__panel--padded'>
              <ToggleButtonGroup
                size='small'
                exclusive
                value={email_cadence}
                onChange={(event, value) => value && set_email_cadence(value)}>
                {Object.values(EMAIL_CADENCES).map((cadence) => (
                  <ToggleButton key={cadence} value={cadence}>
                    {EMAIL_CADENCE_LABELS[cadence]}
                  </ToggleButton>
                ))}
              </ToggleButtonGroup>
              <div className='event-subscription__helper'>
                {EMAIL_CADENCE_HELP[email_cadence]}
              </div>
            </div>
          )}
          <div className='event-subscription__row'>
            <FormControlLabel
              control={
                <Checkbox
                  size='small'
                  checked={use_webhook}
                  onChange={(event) => set_use_webhook(event.target.checked)}
                />
              }
              label={
                <span>
                  Send to a webhook
                  <span className='event-subscription__note'>
                    {' '}
                    · for bots, Discord or Slack relays, your own monitoring
                  </span>
                </span>
              }
            />
          </div>
          {use_webhook && (
            <div className='event-subscription__panel--padded'>
              <TextField
                size='small'
                label='Endpoint URL (https only)'
                placeholder='https://example.org/hooks/nano'
                value={webhook_url}
                onChange={(event) => set_webhook_url(event.target.value)}
              />
              <WebhookPayloadPreview />
            </div>
          )}
        </div>
        <div className='event-subscription__helper'>
          We send one confirmation email first. Nothing is delivered, by email
          or webhook, until you click it.
        </div>
      </div>
      <div className='event-subscription__submit'>
        {are_subscriptions_open ? (
          <Turnstile
            on_token={set_turnstile_token}
            reset_key={turnstile_reset_key}
          />
        ) : (
          <span className='event-subscription__helper'>
            Alert sign-up is not open yet.
          </span>
        )}
        <Button
          variant='contained'
          disableElevation
          disabled={is_submitting || !are_subscriptions_open}
          onClick={submit}>
          {is_submitting ? 'Creating…' : 'Create alert subscription'}
        </Button>
      </div>
      {problem && (
        <div className='event-subscription__notice error' role='alert'>
          {problem}
        </div>
      )}
      <div className='event-subscription__heading'>Other ways to follow</div>
      <div className='event-subscription__helper'>
        Or follow a feed (<a href={FEED_ATOM_PATH}>Atom</a> ·{' '}
        <a href={FEED_JSON_PATH}>JSON</a>). Building a bot?{' '}
        <a href='/getting-started-devs/network-events-api'>
          Sign requests with your Nano key
        </a>
        .
      </div>
    </>
  )
}

SubscriptionForm.propTypes = {
  on_created: PropTypes.func.isRequired
}

export default function NetworkEventSubscriptionsPage() {
  const [created, set_created] = useState(null)

  useEffect(() => {
    if (created && typeof window !== 'undefined') window.scrollTo(0, 0)
  }, [Boolean(created)])

  let content
  if (!created) {
    content = <SubscriptionForm on_created={set_created} />
  } else if (created.webhook_signing_secrets.length) {
    content = (
      <WebhookCreated
        created={created}
        contact_email_address={created.contact_email_address}
      />
    )
  } else {
    content = (
      <CheckInbox
        created={created}
        contact_email_address={created.contact_email_address}
        on_address_change={(contact_email_address) =>
          set_created((current) => ({ ...current, contact_email_address }))
        }
      />
    )
  }

  return (
    <>
      <Seo
        title='Get Alerts for Nano Network Events'
        description='Get Nano representative network events by email or webhook: offline, not voting, falling behind, version and node changes'
        tags={['nano', 'network', 'events', 'alerts', 'webhook', 'email']}
      />
      <div className='event-subscription'>{content}</div>
      <PageNavigation />
    </>
  )
}
