import React, { useEffect, useState } from 'react'
import PropTypes from 'prop-types'
import { Link } from 'react-router-dom'
import Button from '@mui/material/Button'
import Checkbox from '@mui/material/Checkbox'
import Chip from '@mui/material/Chip'
import FormControlLabel from '@mui/material/FormControlLabel'
import TextField from '@mui/material/TextField'
import ToggleButton from '@mui/material/ToggleButton'
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup'

import {
  NETWORK_EVENT_TYPE_GROUPS,
  PUBLIC_NETWORK_EVENT_TYPES,
  get_network_event_type
} from '#common/network-event-types.mjs'
import { MAX_REPRESENTATIVE_ACCOUNTS_PER_SUBSCRIPTION } from '#common/network-event-subscriptions.mjs'
import {
  find_accounts_by_name,
  get_estimate,
  resolve_account_aliases
} from '@core/network-event-subscriptions'

export const ACCOUNT_RE = /^nano_[13][13456789abcdefghijkmnopqrstuwxyz]{59}$/
const ESTIMATE_DELAY_MS = 400

export const short_account = (account) =>
  `${account.slice(0, 12)}…${account.slice(-4)}`

export const representative_name = ({ account, alias }) =>
  alias || short_account(account)

// Filter state shared by the form and the manage page:
// { is_all_representatives, representatives: [{ account, alias }],
//   network_event_types, include_condition_ended_events }
export const to_api_filters = (filters) => ({
  representative_accounts: filters.is_all_representatives
    ? null
    : filters.representatives.map(({ account }) => account),
  network_event_types: filters.network_event_types,
  include_condition_ended_events: filters.include_condition_ended_events
})

export const filters_problem = (filters) => {
  if (!filters.is_all_representatives && !filters.representatives.length) {
    return 'Add a representative, or choose all representatives.'
  }
  if (!filters.network_event_types.length) return 'Pick at least one event.'
  return null
}

// Aliases for accounts, so a pre-filled or saved filter reads by name.
export const with_aliases = async (accounts) => {
  if (!accounts.length) return []
  try {
    const aliases = await resolve_account_aliases(accounts)
    return accounts.map((account) => ({
      account,
      alias: aliases[account]?.alias || null
    }))
  } catch {
    return accounts.map((account) => ({ account, alias: null }))
  }
}

export const describe_types = ({
  network_event_types,
  include_condition_ended_events
}) =>
  `${network_event_types
    .map((type) => get_network_event_type(type)?.label || type)
    .join(', ')}${include_condition_ended_events ? ' · with “ended”' : ''}`

export const describe_representatives = ({
  is_all_representatives,
  representatives
}) =>
  is_all_representatives
    ? 'All representatives'
    : representatives.map(representative_name).join(', ')

const RepresentativePicker = ({ representatives, on_change }) => {
  const [input, set_input] = useState('')
  const [choices, set_choices] = useState([])
  const [problem, set_problem] = useState(null)
  const [is_searching, set_is_searching] = useState(false)

  const add_representative = ({ account, alias }) => {
    set_input('')
    set_choices([])
    set_problem(null)
    if (representatives.some((item) => item.account === account)) return
    on_change([...representatives, { account, alias: alias || null }])
  }

  const add = async () => {
    const value = input.trim()
    if (!value) return
    if (
      representatives.length >= MAX_REPRESENTATIVE_ACCOUNTS_PER_SUBSCRIPTION
    ) {
      set_problem(
        `Up to ${MAX_REPRESENTATIVE_ACCOUNTS_PER_SUBSCRIPTION} representatives.`
      )
      return
    }
    const address = value.replace(/^xrb_/, 'nano_')
    if (ACCOUNT_RE.test(address)) {
      const [resolved] = await with_aliases([address])
      add_representative(resolved)
      return
    }
    set_is_searching(true)
    try {
      const found = await find_accounts_by_name(value)
      const representative_matches = found.filter((item) => item.representative)
      const matches = representative_matches.length
        ? representative_matches
        : found
      if (!matches.length) {
        set_problem('No account has that name. Paste its nano_ address.')
      } else if (matches.length === 1) {
        add_representative(matches[0])
      } else {
        set_choices(matches.slice(0, 10))
      }
    } catch {
      set_problem('The name lookup failed. Paste the nano_ address instead.')
    } finally {
      set_is_searching(false)
    }
  }

  return (
    <div className='event-subscription__stack'>
      <div className='event-subscription__inline'>
        <TextField
          size='small'
          fullWidth
          label='Representative account or alias'
          placeholder='nano_… or a name like Nano Charts'
          value={input}
          disabled={is_searching}
          onChange={(event) => set_input(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault()
              add()
            }
          }}
        />
        <Button variant='outlined' onClick={add} disabled={is_searching}>
          Add
        </Button>
      </div>
      <div
        className={`event-subscription__helper ${problem ? 'event-subscription__error' : ''}`}>
        {problem ||
          `Press Enter to add. Up to ${MAX_REPRESENTATIVE_ACCOUNTS_PER_SUBSCRIPTION}.`}
      </div>
      {Boolean(choices.length) && (
        <div className='event-subscription__choices'>
          <div className='event-subscription__helper'>
            Several accounts have that name. Pick one:
          </div>
          {choices.map((choice) => (
            <Button
              key={choice.account}
              size='small'
              onClick={() => add_representative(choice)}>
              {choice.alias} · {short_account(choice.account)}
            </Button>
          ))}
        </div>
      )}
      <div className='event-subscription__pills'>
        {representatives.map((representative) => (
          <Chip
            key={representative.account}
            label={
              representative.alias
                ? `${representative.alias} · ${short_account(representative.account)}`
                : short_account(representative.account)
            }
            title={representative.account}
            onDelete={() =>
              on_change(
                representatives.filter(
                  (item) => item.account !== representative.account
                )
              )
            }
          />
        ))}
      </div>
    </div>
  )
}

RepresentativePicker.propTypes = {
  representatives: PropTypes.array.isRequired,
  on_change: PropTypes.func.isRequired
}

const TYPES_BY_GROUP = Object.keys(NETWORK_EVENT_TYPE_GROUPS).map((group) => ({
  group,
  types: PUBLIC_NETWORK_EVENT_TYPES.filter(
    (type) => get_network_event_type(type).network_event_type_group === group
  )
}))

const EventTypePicker = ({
  network_event_types,
  include_condition_ended_events,
  on_change
}) => {
  const toggle = (type) =>
    on_change({
      network_event_types: network_event_types.includes(type)
        ? network_event_types.filter((item) => item !== type)
        : [...network_event_types, type]
    })

  return (
    <div className='event-subscription__panel'>
      {TYPES_BY_GROUP.filter(({ types }) => types.length).map(
        ({ group, types }) => (
          <div key={group}>
            <div className='event-subscription__group-label'>
              {NETWORK_EVENT_TYPE_GROUPS[group]}
              {group === 'network_wide' && (
                <span className='event-subscription__note'>
                  {' '}
                  · not tied to one representative, so sent whatever you picked
                  above
                </span>
              )}
            </div>
            {types.map((type) => {
              const event_type = get_network_event_type(type)
              return (
                <div key={type} className='event-subscription__row'>
                  <FormControlLabel
                    control={
                      <Checkbox
                        size='small'
                        checked={network_event_types.includes(type)}
                        onChange={() => toggle(type)}
                      />
                    }
                    label={event_type.label}
                  />
                  <Chip
                    size='small'
                    className={`event-subscription__severity ${event_type.severity}`}
                    label={event_type.severity}
                  />
                </div>
              )
            })}
          </div>
        )
      )}
      <div className='event-subscription__row'>
        <FormControlLabel
          control={
            <Checkbox
              size='small'
              checked={include_condition_ended_events}
              onChange={(event) =>
                on_change({
                  include_condition_ended_events: event.target.checked
                })
              }
            />
          }
          label={
            <span>
              Also tell me when a condition ends
              <span className='event-subscription__note'>
                {' '}
                · for example “Offline ended”, so you know it recovered
              </span>
            </span>
          }
        />
      </div>
    </div>
  )
}

EventTypePicker.propTypes = {
  network_event_types: PropTypes.array.isRequired,
  include_condition_ended_events: PropTypes.bool.isRequired,
  on_change: PropTypes.func.isRequired
}

// "See them" opens /network-events with the filters it can express: one
// type and one representative.
const see_them_path = (filters) => {
  const query = new URLSearchParams()
  if (filters.network_event_types.length === 1) {
    query.set('network_event_type', filters.network_event_types[0])
  }
  if (!filters.is_all_representatives && filters.representatives.length === 1) {
    query.set('representative_account', filters.representatives[0].account)
  }
  const search = query.toString()
  return search ? `/network-events?${search}` : '/network-events'
}

const SubscriptionEstimate = ({ filters }) => {
  const [estimate, set_estimate] = useState(null)
  const [is_failed, set_is_failed] = useState(false)
  const problem = filters_problem(filters)
  const key = JSON.stringify(to_api_filters(filters))

  useEffect(() => {
    if (problem) {
      set_estimate(null)
      return undefined
    }
    let is_cancelled = false
    const timer = setTimeout(async () => {
      try {
        const result = await get_estimate(to_api_filters(filters))
        if (!is_cancelled) {
          set_estimate(result)
          set_is_failed(false)
        }
      } catch {
        if (!is_cancelled) set_is_failed(true)
      }
    }, ESTIMATE_DELAY_MS)
    return () => {
      is_cancelled = true
      clearTimeout(timer)
    }
  }, [key, problem])

  if (problem) {
    return <div className='event-subscription__estimate'>{problem}</div>
  }
  if (is_failed || !estimate) {
    return (
      <div className='event-subscription__estimate'>
        {is_failed ? 'The estimate could not load.' : 'Estimating…'}
      </div>
    )
  }
  const per_week = Math.round(estimate.alerts_per_week)
  return (
    <div className='event-subscription__estimate'>
      <span>
        In the last 30 days, these choices would have sent{' '}
        <strong>
          {estimate.alert_count}{' '}
          {estimate.alert_count === 1 ? 'alert' : 'alerts'}
        </strong>{' '}
        (about {per_week} a week).
      </span>{' '}
      <Link to={see_them_path(filters)}>See them</Link>
    </div>
  )
}

SubscriptionEstimate.propTypes = {
  filters: PropTypes.object.isRequired
}

// Steps one and two of the form, reused by the manage page's filter editor.
export default function SubscriptionFilters({ filters, on_change, numbered }) {
  const update = (changes) => on_change({ ...filters, ...changes })
  return (
    <>
      <div className='event-subscription__heading'>
        {numbered && <span className='event-subscription__step'>1</span>}
        Which representatives
      </div>
      <div className='event-subscription__panel event-subscription__panel--padded'>
        <ToggleButtonGroup
          size='small'
          exclusive
          value={filters.is_all_representatives ? 'all' : 'some'}
          onChange={(event, value) =>
            value && update({ is_all_representatives: value === 'all' })
          }>
          <ToggleButton value='some'>Specific representatives</ToggleButton>
          <ToggleButton value='all'>All representatives</ToggleButton>
        </ToggleButtonGroup>
        {filters.is_all_representatives ? (
          <div className='event-subscription__helper'>
            Every representative, including ones that start voting later. Expect
            more alerts: see the estimate below.
          </div>
        ) : (
          <RepresentativePicker
            representatives={filters.representatives}
            on_change={(representatives) => update({ representatives })}
          />
        )}
      </div>
      <div className='event-subscription__heading'>
        {numbered && <span className='event-subscription__step'>2</span>}
        Which events
      </div>
      <EventTypePicker
        network_event_types={filters.network_event_types}
        include_condition_ended_events={filters.include_condition_ended_events}
        on_change={update}
      />
      <SubscriptionEstimate filters={filters} />
    </>
  )
}

SubscriptionFilters.propTypes = {
  filters: PropTypes.object.isRequired,
  on_change: PropTypes.func.isRequired,
  numbered: PropTypes.bool
}
