/* global window, navigator */
import React, { useEffect, useRef, useState } from 'react'
import PropTypes from 'prop-types'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import dayjs from 'dayjs'
import Button from '@mui/material/Button'
import MenuItem from '@mui/material/MenuItem'
import Select from '@mui/material/Select'
import TextField from '@mui/material/TextField'

import Seo from '@components/seo'
import PageNavigation from '@components/page-navigation'
import {
  EMAIL_CADENCE_LABELS,
  ResendConfirmation,
  SecretValue,
  SubscriptionFilters,
  Turnstile,
  WebhookTest,
  describe_representatives,
  describe_types,
  filters_problem,
  to_api_filters,
  use_one_request,
  with_aliases
} from '@components/network-event-subscription'
import {
  are_subscriptions_open,
  add_destination,
  confirm_email,
  delete_subscription,
  get_subscription,
  remove_destination,
  rotate_destination_secret,
  unsubscribe_email,
  update_destination,
  update_subscription
} from '@core/network-event-subscriptions'
import { format_network_event_title } from '#common/format-network-event-title.mjs'
import { get_network_event_type } from '#common/network-event-types.mjs'
import {
  DELIVERY_CHANNELS,
  DESTINATION_STATUSES,
  EMAIL_HOLD_DOWN_MINUTES,
  EMAIL_CADENCES,
  MAX_WEBHOOK_DESTINATIONS_PER_SUBSCRIPTION,
  SUBSCRIPTION_STATUSES,
  CONFIRMATION_EXPIRY_HOURS,
  TIMED_PAUSE_HOURS,
  WEBHOOK_DISABLE_AFTER_FAILURE_DAYS,
  WEBHOOK_SECRET_ROTATION_OVERLAP_HOURS,
  parse_manage_fragment
} from '#common/network-event-subscriptions.mjs'

const PAUSE_ACTION = 'pause-24h'
const FIND_PATH = '/network-events/subscriptions/find'
// Where the page goes once the alert no longer exists.
const DELETED_PATH = '/network-events/subscriptions/new?deleted=1'
const CONFIRMATION_EXPIRY_MS = CONFIRMATION_EXPIRY_HOURS * 60 * 60 * 1000

const format_time = (value) =>
  value ? dayjs(value).format('YYYY-MM-DD HH:mm') : ''

const DESTINATION_STATUS_TEXT = {
  [DESTINATION_STATUSES.active]: 'Active',
  [DESTINATION_STATUSES.paused]: 'Paused',
  [DESTINATION_STATUSES.disabled_after_failures]: `Disabled after ${WEBHOOK_DISABLE_AFTER_FAILURE_DAYS} days of failures`,
  [DESTINATION_STATUSES.disabled_after_email_rejection]:
    'Stopped: the address bounced or reported spam. Change the contact email to resume.'
}

const DELIVERY_STATUS_TEXT = {
  pending: 'Pending',
  delivered: 'Delivered',
  cancelled_by_pause: 'Dropped while paused',
  suppressed_by_hold_down: `Held back: ended within ${EMAIL_HOLD_DOWN_MINUTES} minutes`,
  abandoned: 'Gave up after retries'
}

const status_dot_class = (status) => {
  if (status === 'active') return ''
  if (status === 'paused' || status === 'pending_confirmation') return 'paused'
  return 'stopped'
}

// The fragment carries the id and token, so it never reaches a server log.
const read_fragment = () =>
  typeof window === 'undefined'
    ? {}
    : parse_manage_fragment(window.location.hash)

// Once read, the one-time parts (confirmation, action, unsubscribe) leave the
// address bar through the router, so neither a reload, a bookmark nor the
// router state in the store keeps them.
const kept_fragment = (fragment) =>
  fragment.subscription && fragment.token
    ? `#${new URLSearchParams({
        subscription: fragment.subscription,
        token: fragment.token
      })}`
    : ''

const ConfirmAddress = ({ confirmation_token }) => {
  const [state, set_state] = useState('working')
  const has_started = useRef(false)
  useEffect(() => {
    if (has_started.current) return
    has_started.current = true
    confirm_email({ confirmation_token })
      .then(() => set_state('done'))
      .catch((error) =>
        set_state(
          error.status === 404
            ? 'This confirmation link has expired or was already used.'
            : error.message
        )
      )
  }, [])
  return (
    <>
      <h1>Confirm your address</h1>
      {state === 'working' && (
        <p className='event-subscription__helper'>Confirming…</p>
      )}
      {state === 'done' && (
        <p className='event-subscription__lede'>
          Confirmed. Alerts for this subscription now go to this address. Its
          manage link is in the subscription’s earlier emails, or{' '}
          <Link to={FIND_PATH}>email yourself new manage links</Link>.
        </p>
      )}
      {!['working', 'done'].includes(state) && (
        <div className='event-subscription__notice error' role='alert'>
          {state}
        </div>
      )}
    </>
  )
}

ConfirmAddress.propTypes = {
  confirmation_token: PropTypes.string.isRequired
}

const Unsubscribe = ({ unsubscribe_token }) => {
  const [state, set_state] = useState('asking')
  const [is_working, run_one] = use_one_request()
  const unsubscribe = () =>
    run_one(async () => {
      try {
        await unsubscribe_email({ unsubscribe_token })
        set_state('done')
      } catch (error) {
        set_state(error.message)
      }
    })
  return (
    <>
      <h1>Unsubscribe</h1>
      {state === 'done' ? (
        <p className='event-subscription__lede'>
          You will get no more alert emails for this subscription. Any webhook
          on it keeps running; with no webhook, the alert is deleted.
        </p>
      ) : (
        <>
          <p className='event-subscription__lede'>
            Stop the alert emails for this subscription? Any webhook on it keeps
            running. If email is its only destination, the alert is deleted.
          </p>
          <Button
            variant='contained'
            disableElevation
            disabled={is_working}
            onClick={unsubscribe}>
            Unsubscribe
          </Button>
          {state !== 'asking' && !is_working && (
            <div className='event-subscription__notice error' role='alert'>
              {state}
            </div>
          )}
        </>
      )}
    </>
  )
}

Unsubscribe.propTypes = {
  unsubscribe_token: PropTypes.string.isRequired
}

const LinkProblem = ({ text, confirmation, is_dead_link = true }) => (
  <>
    <h1>Your alert</h1>
    {confirmation === 'confirmed' && (
      <div className='event-subscription__notice'>
        Confirmed. Alerts start with the next matching event.
      </div>
    )}
    <div className='event-subscription__notice error' role='alert'>
      {text}
    </div>
    {is_dead_link && (
      <p className='event-subscription__helper'>
        Manage links are replaced when you ask for new ones.{' '}
        <Link to={FIND_PATH}>Email me my manage links</Link>.
      </p>
    )}
  </>
)

LinkProblem.propTypes = {
  text: PropTypes.string.isRequired,
  confirmation: PropTypes.string,
  is_dead_link: PropTypes.bool
}

const Destination = ({ destination, auth, subscription, on_changed }) => {
  const navigate = useNavigate()
  const [problem, set_problem] = useState(null)
  const [is_rotating, set_is_rotating] = useState(false)
  const [rotation, set_rotation] = useState(null)
  const [is_removing, set_is_removing] = useState(false)
  const [is_busy, run_one] = use_one_request()
  const is_webhook = destination.delivery_channel === DELIVERY_CHANNELS.webhook
  const ids = {
    ...auth,
    network_event_subscription_destination_id:
      destination.network_event_subscription_destination_id
  }

  const run = (action) =>
    run_one(async () => {
      set_problem(null)
      try {
        await action()
      } catch (error) {
        set_problem(error.message)
      }
    })

  const set_status = (destination_status) =>
    run(async () => {
      await update_destination({ ...ids, changes: { destination_status } })
      await on_changed()
    })

  const rotate = () =>
    run(async () => {
      set_rotation(await rotate_destination_secret(ids))
      set_is_rotating(false)
      await on_changed()
    })

  const remove = () =>
    run(async () => {
      const result = await remove_destination(ids)
      if (result?.is_subscription_deleted) {
        navigate(DELETED_PATH, { replace: true })
      } else {
        await on_changed()
      }
    })

  const is_last = subscription.destinations.length === 1
  const status = destination.destination_status
  const previous_expires_at =
    destination.previous_webhook_signing_secret_expires_at &&
    new Date(destination.previous_webhook_signing_secret_expires_at) >
      new Date()
      ? destination.previous_webhook_signing_secret_expires_at
      : null

  return (
    <div className='event-subscription__destination'>
      <div className='event-subscription__destination-head'>
        <div className='event-subscription__destination-name'>
          <span
            className={`event-subscription__status-dot ${status_dot_class(status)}`}
          />
          <strong>{is_webhook ? 'Webhook' : 'Email'}</strong>{' '}
          {is_webhook ? (
            <code>{destination.webhook_url}</code>
          ) : (
            subscription.contact_email_address
          )}
        </div>
        <div className='event-subscription__actions'>
          {!is_webhook && (
            <Select
              variant='standard'
              disableUnderline
              className='event-subscription__select'
              inputProps={{ 'aria-label': 'Email frequency' }}
              value={destination.email_cadence}
              disabled={is_busy}
              onChange={(event) =>
                run(async () => {
                  await update_destination({
                    ...ids,
                    changes: { email_cadence: event.target.value }
                  })
                  await on_changed()
                })
              }>
              {Object.values(EMAIL_CADENCES).map((cadence) => (
                <MenuItem key={cadence} value={cadence}>
                  {EMAIL_CADENCE_LABELS[cadence]}
                </MenuItem>
              ))}
            </Select>
          )}
          {status === DESTINATION_STATUSES.active && (
            <Button
              size='small'
              disabled={is_busy}
              onClick={() => set_status('paused')}>
              Pause
            </Button>
          )}
          {status === DESTINATION_STATUSES.paused && (
            <Button
              size='small'
              disabled={is_busy}
              onClick={() => set_status('active')}>
              Resume
            </Button>
          )}
          {status === DESTINATION_STATUSES.disabled_after_failures && (
            <Button
              size='small'
              disabled={is_busy}
              onClick={() => set_status('active')}>
              Re-enable
            </Button>
          )}
          {is_webhook && !previous_expires_at && (
            <Button size='small' onClick={() => set_is_rotating(true)}>
              Rotate secret
            </Button>
          )}
          <Button
            size='small'
            color='error'
            onClick={() => set_is_removing(true)}>
            Remove
          </Button>
        </div>
      </div>
      <div className='event-subscription__helper'>
        {DESTINATION_STATUS_TEXT[status] || status}
        {destination.last_delivered_at &&
          ` · last delivered ${format_time(destination.last_delivered_at)}`}
        {destination.last_response_status_code &&
          ` · last response ${destination.last_response_status_code}`}
      </div>
      {is_removing && (
        <div className='event-subscription__notice warning'>
          {is_last
            ? 'This is the last destination, so removing it deletes the whole alert.'
            : 'Remove this destination?'}
          <div className='event-subscription__inline'>
            <Button
              size='small'
              color='error'
              disabled={is_busy}
              onClick={remove}>
              Remove
            </Button>
            <Button size='small' onClick={() => set_is_removing(false)}>
              Cancel
            </Button>
          </div>
        </div>
      )}
      {is_webhook && (
        <WebhookTest
          network_event_subscription_id={auth.network_event_subscription_id}
          network_event_subscription_destination_id={
            destination.network_event_subscription_destination_id
          }
          token={auth.token}
          webhook_url={destination.webhook_url}
          is_waiting_for_confirmation={
            subscription.subscription_status ===
            SUBSCRIPTION_STATUSES.pending_confirmation
          }
        />
      )}
      {is_rotating && (
        <div className='event-subscription__notice warning'>
          Create a new signing secret? The current one keeps working for{' '}
          {WEBHOOK_SECRET_ROTATION_OVERLAP_HOURS} hours, and each delivery is
          signed with both until then, so you can deploy the new one without
          missing events.
          <div className='event-subscription__inline'>
            <Button
              size='small'
              variant='contained'
              disabled={is_busy}
              onClick={rotate}>
              Rotate
            </Button>
            <Button size='small' onClick={() => set_is_rotating(false)}>
              Cancel
            </Button>
          </div>
        </div>
      )}
      {rotation && (
        <div className='event-subscription__stack'>
          <div className='event-subscription__helper'>
            New secret, shown once. The old secret expires{' '}
            {format_time(rotation.previous_webhook_signing_secret_expires_at)}.
          </div>
          <SecretValue value={rotation.webhook_signing_secret} />
        </div>
      )}
      {!rotation && previous_expires_at && (
        <div className='event-subscription__helper'>
          Signed with the old and new secrets until{' '}
          {format_time(previous_expires_at)}.
        </div>
      )}
      {problem && (
        <div className='event-subscription__error' role='alert'>
          {problem}
        </div>
      )}
    </div>
  )
}

Destination.propTypes = {
  destination: PropTypes.object.isRequired,
  auth: PropTypes.object.isRequired,
  subscription: PropTypes.object.isRequired,
  on_changed: PropTypes.func.isRequired
}

const AddDestination = ({ subscription, auth, on_changed }) => {
  const [webhook_url, set_webhook_url] = useState('')
  const [is_adding, set_is_adding] = useState(false)
  const [created_secret, set_created_secret] = useState(null)
  const [problem, set_problem] = useState(null)
  const [is_busy, run_one] = use_one_request()
  const webhook_count = subscription.destinations.filter(
    (destination) => destination.delivery_channel === DELIVERY_CHANNELS.webhook
  ).length
  const has_email = subscription.destinations.some(
    (destination) => destination.delivery_channel === DELIVERY_CHANNELS.email
  )

  // A second click while a webhook is being added would create a second
  // webhook whose secret is never shown, so one request runs at a time.
  const add = (destination) =>
    run_one(async () => {
      set_problem(null)
      try {
        const result = await add_destination({ ...auth, destination })
        if (result.webhook_signing_secret) {
          set_created_secret(result.webhook_signing_secret)
          set_webhook_url('')
          set_is_adding(false)
        }
        await on_changed()
      } catch (error) {
        set_problem(error.message)
      }
    })

  return (
    <div className='event-subscription__destination'>
      {created_secret && (
        <div className='event-subscription__stack'>
          <div className='event-subscription__helper'>
            The new webhook’s signing secret, shown once:
          </div>
          <SecretValue value={created_secret} />
        </div>
      )}
      {is_adding ? (
        <div className='event-subscription__inline'>
          <TextField
            size='small'
            label='Endpoint URL (https only)'
            placeholder='https://example.org/hooks/nano'
            value={webhook_url}
            onChange={(event) => set_webhook_url(event.target.value)}
          />
          <Button
            variant='outlined'
            disabled={is_busy}
            onClick={() =>
              add({
                delivery_channel: DELIVERY_CHANNELS.webhook,
                webhook_url: webhook_url.trim()
              })
            }>
            Add
          </Button>
          <Button onClick={() => set_is_adding(false)}>Cancel</Button>
        </div>
      ) : (
        <div className='event-subscription__inline'>
          {webhook_count < MAX_WEBHOOK_DESTINATIONS_PER_SUBSCRIPTION && (
            <Button size='small' onClick={() => set_is_adding(true)}>
              Add webhook
            </Button>
          )}
          {!has_email && subscription.contact_email_address && (
            <Button
              size='small'
              disabled={is_busy}
              onClick={() =>
                add({
                  delivery_channel: DELIVERY_CHANNELS.email,
                  email_cadence: EMAIL_CADENCES.each_event
                })
              }>
              Add email
            </Button>
          )}
          <span className='event-subscription__helper'>
            Up to {MAX_WEBHOOK_DESTINATIONS_PER_SUBSCRIPTION} webhooks. Removing
            the last destination deletes the alert.
          </span>
        </div>
      )}
      {problem && (
        <div className='event-subscription__error' role='alert'>
          {problem}
        </div>
      )}
    </div>
  )
}

AddDestination.propTypes = {
  subscription: PropTypes.object.isRequired,
  auth: PropTypes.object.isRequired,
  on_changed: PropTypes.func.isRequired
}

const Settings = ({ subscription, representatives, auth, on_changed }) => {
  const [is_editing_filters, set_is_editing_filters] = useState(false)
  const [filters, set_filters] = useState(null)
  const [is_editing_email, set_is_editing_email] = useState(false)
  const [email_address, set_email_address] = useState('')
  const [turnstile_token, set_turnstile_token] = useState(null)
  const [turnstile_reset_key, set_turnstile_reset_key] = useState(0)
  const [problem, set_problem] = useState(null)
  const [is_saving, run_one] = use_one_request()
  const is_pending =
    subscription.subscription_status ===
    SUBSCRIPTION_STATUSES.pending_confirmation
  const saved_filters = {
    is_all_representatives: subscription.representative_accounts === null,
    representatives,
    network_event_types: subscription.network_event_types,
    include_condition_ended_events: subscription.include_condition_ended_events
  }

  const save = (changes, after) =>
    run_one(async () => {
      set_problem(null)
      try {
        await update_subscription({ ...auth, changes })
        after()
        await on_changed()
      } catch (error) {
        set_problem(error.message)
      }
    })

  const start_filter_edit = () => {
    set_filters(saved_filters)
    set_is_editing_filters(true)
  }

  return (
    <div className='event-subscription__panel event-subscription__panel--padded'>
      {is_editing_filters ? (
        <>
          <SubscriptionFilters filters={filters} on_change={set_filters} />
          <div className='event-subscription__helper'>
            Changes apply to events recorded from now on.
          </div>
          <div className='event-subscription__inline'>
            <Button
              variant='contained'
              disableElevation
              disabled={is_saving || Boolean(filters_problem(filters))}
              onClick={() =>
                save(to_api_filters(filters), () =>
                  set_is_editing_filters(false)
                )
              }>
              Save filters
            </Button>
            <Button onClick={() => set_is_editing_filters(false)}>
              Cancel
            </Button>
          </div>
        </>
      ) : (
        <>
          <dl className='event-subscription__kv event-subscription__kv--actions'>
            <dt>Representatives</dt>
            <dd>{describe_representatives(saved_filters)}</dd>
            <dd>
              <Button size='small' onClick={start_filter_edit}>
                Edit
              </Button>
            </dd>
            <dt>Events</dt>
            <dd>{describe_types(subscription)}</dd>
            <dd>
              <Button size='small' onClick={start_filter_edit}>
                Edit
              </Button>
            </dd>
            {subscription.contact_email_address && (
              <>
                <dt>Contact email</dt>
                <dd>{subscription.contact_email_address}</dd>
                <dd>
                  <Button
                    size='small'
                    onClick={() => {
                      set_email_address(subscription.contact_email_address)
                      set_is_editing_email(true)
                    }}>
                    Change
                  </Button>
                </dd>
              </>
            )}
          </dl>
          <div className='event-subscription__helper'>
            Created {format_time(subscription.created_at)}
            {subscription.confirmed_at &&
              ` · confirmed ${format_time(subscription.confirmed_at)}`}
          </div>
        </>
      )}
      {is_editing_email && (
        <div className='event-subscription__inline'>
          <TextField
            id='event-subscription-new-email'
            size='small'
            type='email'
            label='New contact email'
            value={email_address}
            onChange={(event) => set_email_address(event.target.value)}
          />
          <Button
            variant='outlined'
            disabled={is_saving || !turnstile_token}
            onClick={async () => {
              await save(
                {
                  contact_email_address: email_address.trim(),
                  turnstile_token
                },
                () => set_is_editing_email(false)
              )
              set_turnstile_reset_key((key) => key + 1)
            }}>
            Save and confirm
          </Button>
          <Button onClick={() => set_is_editing_email(false)}>Cancel</Button>
          <Turnstile
            on_token={set_turnstile_token}
            reset_key={turnstile_reset_key}
          />
          <div className='event-subscription__helper'>
            {is_pending
              ? 'We send a new confirmation link to this address, replacing the old one.'
              : 'We send a confirmation link to the new address. Alerts keep going to the current one until you click it.'}
          </div>
        </div>
      )}
      {problem && (
        <div className='event-subscription__error' role='alert'>
          {problem}
        </div>
      )}
    </div>
  )
}

Settings.propTypes = {
  subscription: PropTypes.object.isRequired,
  representatives: PropTypes.array.isRequired,
  auth: PropTypes.object.isRequired,
  on_changed: PropTypes.func.isRequired
}

const RecentDeliveries = ({ subscription, recent_deliveries }) => {
  const destination_label = (id) => {
    const destination = subscription.destinations.find(
      (item) => item.network_event_subscription_destination_id === id
    )
    if (!destination) return ''
    if (destination.delivery_channel === DELIVERY_CHANNELS.email) return 'Email'
    try {
      return `Webhook ${new URL(destination.webhook_url).host}`
    } catch {
      return 'Webhook'
    }
  }
  // Newest event first, across every destination.
  const rows = [...recent_deliveries].sort(
    (a, b) => b.observed_at - a.observed_at
  )
  if (!rows.length) {
    return (
      <div className='event-subscription__panel event-subscription__panel--padded'>
        <span className='event-subscription__helper'>No deliveries yet.</span>
      </div>
    )
  }
  return (
    <div className='event-subscription__panel event-subscription__table-wrap'>
      <table className='event-subscription__table'>
        <thead>
          <tr>
            <th>Event</th>
            <th>Destination</th>
            <th>Observed</th>
            <th>Result</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr
              key={`${row.network_event_subscription_destination_id}:${row.network_event_id}`}>
              <td>
                {format_network_event_title(row)}
                <span className='event-subscription__note'>
                  {' '}
                  · {get_network_event_type(row.network_event_type)?.severity}
                </span>
              </td>
              <td>
                {destination_label(
                  row.network_event_subscription_destination_id
                )}
              </td>
              <td>{format_time(row.observed_at * 1000)}</td>
              <td>
                {DELIVERY_STATUS_TEXT[row.delivery_status] ||
                  row.delivery_status}
                {row.last_response_status_code
                  ? ` · ${row.last_response_status_code}`
                  : ''}
                {row.attempt_count
                  ? ` · ${row.attempt_count} ${row.attempt_count === 1 ? 'attempt' : 'attempts'}`
                  : ''}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

RecentDeliveries.propTypes = {
  subscription: PropTypes.object.isRequired,
  recent_deliveries: PropTypes.array.isRequired
}

const ManageSubscription = ({ fragment }) => {
  const navigate = useNavigate()
  const auth = {
    network_event_subscription_id: fragment.subscription,
    token: fragment.token
  }
  const [subscription, set_subscription] = useState(null)
  const [representatives, set_representatives] = useState([])
  const [load_problem, set_load_problem] = useState(null)
  const [confirmation, set_confirmation] = useState(null)
  const [is_asking_pause, set_is_asking_pause] = useState(
    fragment.action === PAUSE_ACTION
  )
  const [is_asking_delete, set_is_asking_delete] = useState(false)
  const [problem, set_problem] = useState(null)
  const [is_busy, run_one] = use_one_request()
  const has_started = useRef(false)

  const load = async () => {
    try {
      const result = await get_subscription(auth)
      set_representatives(
        await with_aliases(result.representative_accounts || [])
      )
      set_subscription(result)
      set_load_problem(null)
    } catch (error) {
      set_load_problem({
        text:
          error.status === 404
            ? 'This manage link no longer works. The alert was deleted, or newer links replaced it.'
            : `The alert could not be loaded: ${error.message}`,
        is_dead_link: error.status === 404
      })
    }
  }

  useEffect(() => {
    // Guards the one-time confirmation against a repeated effect.
    if (has_started.current) return
    has_started.current = true
    const start = async () => {
      if (fragment.confirmation) {
        try {
          await confirm_email({ confirmation_token: fragment.confirmation })
          set_confirmation('confirmed')
        } catch (error) {
          set_confirmation(
            error.status === 404
              ? 'This confirmation link has expired or was already used.'
              : error.message
          )
        }
      }
      await load()
    }
    start()
  }, [])

  const run = (action) =>
    run_one(async () => {
      set_problem(null)
      try {
        await action()
        // The confirmation notice belongs to the link just opened, not to
        // what the visitor does next.
        set_confirmation((current) =>
          current === 'confirmed' ? null : current
        )
        await load()
      } catch (error) {
        set_problem(error.message)
      }
    })

  const pause = (pause_hours = null) =>
    run(async () => {
      await update_subscription({
        ...auth,
        changes: { subscription_status: 'paused', pause_hours }
      })
      set_is_asking_pause(false)
    })

  const resume = () =>
    run(() =>
      update_subscription({
        ...auth,
        changes: { subscription_status: 'active' }
      })
    )

  const remove = () =>
    run(async () => {
      await delete_subscription(auth)
      navigate(DELETED_PATH, { replace: true })
    })

  // A failed reload keeps the page; only a page that never loaded, or a link
  // that stopped working, is replaced by the problem.
  if (load_problem && (!subscription || load_problem.is_dead_link)) {
    return (
      <LinkProblem
        text={load_problem.text}
        confirmation={confirmation}
        is_dead_link={load_problem.is_dead_link}
      />
    )
  }
  if (!subscription) {
    return (
      <>
        <h1>Your alert</h1>
        <p className='event-subscription__helper'>Loading…</p>
      </>
    )
  }

  // The last confirmation went out when its link's 24 hours began.
  const confirmation_sent_at = subscription.confirmation_expires_at
    ? new Date(subscription.confirmation_expires_at).getTime() -
      CONFIRMATION_EXPIRY_MS
    : undefined
  const status = subscription.subscription_status
  const is_pending = status === SUBSCRIPTION_STATUSES.pending_confirmation
  const owner = subscription.owner_account || subscription.contact_email_address
  let status_text = 'Active'
  if (is_pending) status_text = 'Waiting for confirmation'
  else if (status === SUBSCRIPTION_STATUSES.paused) {
    status_text = subscription.pause_ends_at
      ? `Paused until ${format_time(subscription.pause_ends_at)}`
      : 'Paused'
  }

  return (
    <>
      <div className='event-subscription__crumb'>
        <Link to='/network-events'>← Network Events</Link>
      </div>
      <div className='event-subscription__head'>
        <h1>Your alert</h1>
        <div className='event-subscription__inline'>
          {status === SUBSCRIPTION_STATUSES.active && (
            <Button disabled={is_busy} onClick={() => pause()}>
              Pause
            </Button>
          )}
          {status === SUBSCRIPTION_STATUSES.paused && (
            <Button disabled={is_busy} onClick={resume}>
              Resume
            </Button>
          )}
          <Button color='error' onClick={() => set_is_asking_delete(true)}>
            Delete
          </Button>
        </div>
      </div>
      <p className='event-subscription__lede'>
        <span
          className={`event-subscription__status-dot ${status_dot_class(status)}`}
        />
        {status_text}
        {owner && ` · owned by ${owner}`}
      </p>
      {confirmation === 'confirmed' && (
        <div className='event-subscription__notice'>
          Confirmed. Alerts start with the next matching event.
        </div>
      )}
      {confirmation && confirmation !== 'confirmed' && (
        <div className='event-subscription__notice warning'>{confirmation}</div>
      )}
      {is_pending && (
        <div className='event-subscription__notice warning'>
          Nothing is delivered until you click the confirmation link we sent to{' '}
          <strong>{subscription.contact_email_address}</strong>
          {subscription.confirmation_expires_at &&
            `. It expires ${format_time(subscription.confirmation_expires_at)}`}
          .
          {are_subscriptions_open && (
            <ResendConfirmation
              network_event_subscription_id={auth.network_event_subscription_id}
              token={auth.token}
              sent_at={confirmation_sent_at}
            />
          )}
        </div>
      )}
      {!is_pending && subscription.pending_contact_email_address && (
        <div className='event-subscription__notice warning'>
          Waiting for you to confirm{' '}
          <strong>{subscription.pending_contact_email_address}</strong>. Emails
          keep going to {subscription.contact_email_address} until then.
          {are_subscriptions_open && (
            <ResendConfirmation
              network_event_subscription_id={auth.network_event_subscription_id}
              token={auth.token}
              sent_at={confirmation_sent_at}
            />
          )}
        </div>
      )}
      {is_asking_pause && status !== SUBSCRIPTION_STATUSES.active && (
        <div className='event-subscription__notice warning'>
          {is_pending
            ? 'Confirm the subscription first; there is nothing to pause yet.'
            : 'This alert is already paused.'}
        </div>
      )}
      {is_asking_pause && status === SUBSCRIPTION_STATUSES.active && (
        <div className='event-subscription__notice warning'>
          Pause this alert for {TIMED_PAUSE_HOURS} hours? Alerts due meanwhile
          are dropped, and resuming does not send them.
          <div className='event-subscription__inline'>
            <Button
              size='small'
              variant='contained'
              disableElevation
              disabled={is_busy}
              onClick={() => pause(TIMED_PAUSE_HOURS)}>
              Pause for {TIMED_PAUSE_HOURS} h
            </Button>
            <Button size='small' onClick={() => set_is_asking_pause(false)}>
              Cancel
            </Button>
          </div>
        </div>
      )}
      {is_asking_delete && (
        <div className='event-subscription__notice error'>
          Delete this alert and every destination on it? This cannot be undone.
          <div className='event-subscription__inline'>
            <Button
              size='small'
              color='error'
              disabled={is_busy}
              onClick={remove}>
              Delete
            </Button>
            <Button size='small' onClick={() => set_is_asking_delete(false)}>
              Cancel
            </Button>
          </div>
        </div>
      )}
      {load_problem && (
        <div className='event-subscription__notice error' role='alert'>
          {load_problem.text}{' '}
          <Button size='small' onClick={load}>
            Retry
          </Button>
        </div>
      )}
      {problem && (
        <div className='event-subscription__notice error' role='alert'>
          {problem}
        </div>
      )}
      <div className='event-subscription__heading'>Destinations</div>
      <div className='event-subscription__panel'>
        {subscription.destinations.map((destination) => (
          <Destination
            key={destination.network_event_subscription_destination_id}
            destination={destination}
            auth={auth}
            subscription={subscription}
            on_changed={load}
          />
        ))}
        <AddDestination
          subscription={subscription}
          auth={auth}
          on_changed={load}
        />
      </div>
      <div className='event-subscription__heading'>Settings</div>
      <Settings
        subscription={subscription}
        representatives={representatives}
        auth={auth}
        on_changed={load}
      />
      <div className='event-subscription__heading'>Recent deliveries</div>
      <RecentDeliveries
        subscription={subscription}
        recent_deliveries={subscription.recent_deliveries || []}
      />
      <div className='event-subscription__footnote'>
        Pausing drops the alerts due meanwhile, and resuming sends nothing
        missed; the table above shows what was dropped. A webhook failing for{' '}
        {WEBHOOK_DISABLE_AFTER_FAILURE_DAYS} days in a row is disabled, and the
        contact email gets a notice.
      </div>
    </>
  )
}

ManageSubscription.propTypes = {
  fragment: PropTypes.object.isRequired
}

export default function NetworkEventSubscriptionsManagePage() {
  const navigate = useNavigate()
  const location = useLocation()
  const [fragment, set_fragment] = useState(read_fragment)
  const [link_count, set_link_count] = useState(0)
  const opening_hash = useRef(
    typeof window === 'undefined' ? null : window.location.hash
  )

  // A manage link opened in a tab already on this page changes only the
  // fragment, so the page re-reads it whenever it differs from the part this
  // page keeps in the address bar.
  useEffect(() => {
    if (!location.hash || location.hash === kept_fragment(fragment)) return
    // The link the page opened with is already read and mounted: only its
    // one-time parts leave the address bar. A remount here would send its
    // confirmation a second time and report the link as used.
    if (location.hash === opening_hash.current) {
      opening_hash.current = null
      navigate(`${location.pathname}${kept_fragment(fragment)}`, {
        replace: true
      })
      return
    }
    opening_hash.current = null
    const next_fragment = parse_manage_fragment(location.hash)
    set_fragment(next_fragment)
    set_link_count((count) => count + 1)
    navigate(`${location.pathname}${kept_fragment(next_fragment)}`, {
      replace: true
    })
  }, [location.hash])

  let content
  if (
    typeof navigator !== 'undefined' &&
    /reactsnap/i.test(navigator.userAgent || '')
  ) {
    // A prerendered copy must not bake in a link error for real visitors.
    content = <p className='event-subscription__helper'>Loading…</p>
  } else if (fragment.subscription && fragment.token) {
    content = <ManageSubscription fragment={fragment} />
  } else if (fragment.confirmation) {
    content = <ConfirmAddress confirmation_token={fragment.confirmation} />
  } else if (fragment.unsubscribe) {
    content = <Unsubscribe unsubscribe_token={fragment.unsubscribe} />
  } else {
    content = (
      <LinkProblem text='This page needs the manage link from your alert email.' />
    )
  }

  return (
    <>
      <Seo
        title='Manage a Nano Alert Subscription'
        description='Manage a nano.community alert subscription for network events'
        tags={['nano', 'network', 'events', 'alerts']}
      />
      <div
        className='event-subscription'
        // Every link opened here remounts the page, so its one-time
        // confirmation or pause action runs, even when it is the same link
        // as the one before.
        key={link_count}>
        {content}
      </div>
      <PageNavigation />
    </>
  )
}
