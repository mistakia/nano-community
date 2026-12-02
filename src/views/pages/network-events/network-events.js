import React, { useEffect, useState } from 'react'
import PropTypes from 'prop-types'
import { Link, useLocation } from 'react-router-dom'
import dayjs from 'dayjs'
import Button from '@mui/material/Button'
import Chip from '@mui/material/Chip'
import MenuItem from '@mui/material/MenuItem'
import IconButton from '@mui/material/IconButton'
import TextField from '@mui/material/TextField'
import Tooltip from '@mui/material/Tooltip'
import NotificationsNoneIcon from '@mui/icons-material/NotificationsNone'

import Seo from '@components/seo'
import PageNavigation from '@components/page-navigation'
import { timeago } from '@core/utils'
import {
  are_subscriptions_open,
  subscription_form_path
} from '@core/network-event-subscriptions'
import {
  NETWORK_EVENT_SEVERITIES,
  PUBLIC_NETWORK_EVENT_TYPES,
  get_network_event_type
} from '#common/network-event-types.mjs'
import { format_network_event_title } from '#common/format-network-event-title.mjs'

import './network-events.styl'

const PAGE_SIZE = 25
const ACCOUNT_RE = /^nano_[13][13456789abcdefghijkmnopqrstuwxyz]{59}$/

const NetworkEventRow = ({ network_event }) => {
  const [expanded, set_expanded] = useState(false)
  const account = network_event.representative_account
  const is_first_observation = Boolean(
    network_event.evidence?.first_observation
  )

  return (
    <div className={`network-event severity-${network_event.severity}`}>
      <div
        className='network-event__summary'
        onClick={() => set_expanded(!expanded)}>
        <Chip
          className={`network-event__severity ${network_event.severity}`}
          size='small'
          label={network_event.severity}
        />
        <div className='network-event__title'>
          {format_network_event_title(network_event)}
          {is_first_observation && (
            <span className='network-event__first-observation'>
              present when monitoring began
            </span>
          )}
        </div>
        {account && are_subscriptions_open && (
          <Tooltip title='Get alerts for this representative'>
            <IconButton
              size='small'
              className='network-event__bell'
              component={Link}
              to={subscription_form_path({ representative_account: account })}
              onClick={(event) => event.stopPropagation()}>
              <NotificationsNoneIcon fontSize='small' />
            </IconButton>
          </Tooltip>
        )}
        {account && (
          <Link
            className='network-event__account'
            to={`/${account}`}
            onClick={(event) => event.stopPropagation()}>
            {`${account.slice(0, 15)}...`}
          </Link>
        )}
        <div
          className='network-event__time'
          title={dayjs
            .unix(network_event.observed_at)
            .format('YYYY-MM-DD HH:mm')}>
          {timeago.format(network_event.observed_at * 1000, 'nano_short')}
        </div>
      </div>
      {expanded && (
        <div className='network-event__evidence'>
          <div>
            Observed{' '}
            {dayjs
              .unix(network_event.observed_at)
              .format('YYYY-MM-DD HH:mm:ss')}
            {network_event.peer_address &&
              ` · peer ${network_event.peer_address}`}
            {network_event.node_id && ` · node ${network_event.node_id}`}
          </div>
          <pre>{JSON.stringify(network_event.evidence, null, 2)}</pre>
        </div>
      )}
    </div>
  )
}

NetworkEventRow.propTypes = {
  network_event: PropTypes.object.isRequired
}

export default function NetworkEventsPage({
  network_events,
  is_loading,
  error,
  get_network_events
}) {
  // Filters open from the URL, so a link such as the subscription form's
  // "See them" lands filtered.
  const location = useLocation()
  const [query] = useState(() => new URLSearchParams(location.search))
  const [network_event_type, set_network_event_type] = useState(() =>
    PUBLIC_NETWORK_EVENT_TYPES.includes(query.get('network_event_type'))
      ? query.get('network_event_type')
      : ''
  )
  const [severity, set_severity] = useState(() =>
    NETWORK_EVENT_SEVERITIES.includes(query.get('severity'))
      ? query.get('severity')
      : ''
  )
  const [account_input, set_account_input] = useState(
    () => query.get('representative_account') || ''
  )
  // {} is the newest page; { before } and { after } are network_event_sequence
  // cursors from the last and first row on screen.
  const [cursor, set_cursor] = useState({})

  const representative_account = ACCOUNT_RE.test(account_input.trim())
    ? account_input.trim()
    : ''
  const is_account_invalid =
    Boolean(account_input.trim()) && !representative_account

  useEffect(() => {
    const params = { limit: PAGE_SIZE, ...cursor }
    if (network_event_type) params.network_event_type = network_event_type
    if (severity) params.severity = severity
    if (representative_account) {
      params.representative_account = representative_account
    }
    get_network_events(params)
  }, [network_event_type, severity, representative_account, cursor])

  const on_filter_change = (setter) => (event) => {
    setter(event.target.value)
    set_cursor({})
  }

  const is_full_page = network_events.length === PAGE_SIZE
  const has_newer =
    cursor.after !== undefined ? is_full_page : Boolean(cursor.before)
  const has_older = cursor.after !== undefined || is_full_page
  const first_row = network_events[0]
  const last_row = network_events[network_events.length - 1]

  return (
    <>
      <Seo
        title='Nano Network Events'
        description='Dated history of Nano representative network events: address, node and version changes, and representatives falling behind'
        tags={[
          'nano',
          'network',
          'events',
          'representatives',
          'telemetry',
          'crypto',
          'currency',
          'cryptocurrency'
        ]}
      />
      <div className='network-events'>
        <div className='network-events__head'>
          <h1>Network Events</h1>
          {are_subscriptions_open && (
            <Button
              variant='outlined'
              component={Link}
              to={subscription_form_path({
                network_event_type,
                severity,
                representative_account,
                representatives: representative_account ? '' : 'all'
              })}
              startIcon={<NotificationsNoneIcon />}>
              Get alerts
            </Button>
          )}
        </div>
        <div className='network-events__filters'>
          <TextField
            select
            size='small'
            label='Event'
            value={network_event_type}
            onChange={on_filter_change(set_network_event_type)}>
            <MenuItem value=''>All events</MenuItem>
            {PUBLIC_NETWORK_EVENT_TYPES.map((type) => (
              <MenuItem key={type} value={type}>
                {get_network_event_type(type).label}
              </MenuItem>
            ))}
          </TextField>
          <TextField
            select
            size='small'
            label='Severity'
            value={severity}
            onChange={on_filter_change(set_severity)}>
            <MenuItem value=''>All severities</MenuItem>
            {NETWORK_EVENT_SEVERITIES.map((value) => (
              <MenuItem key={value} value={value}>
                {value}
              </MenuItem>
            ))}
          </TextField>
          <TextField
            size='small'
            label='Representative'
            placeholder='nano_...'
            value={account_input}
            error={is_account_invalid}
            helperText={is_account_invalid ? 'Not a nano address' : ''}
            onChange={on_filter_change(set_account_input)}
          />
        </div>
        <div className='network-events__list'>
          {error && (
            <div className='network-events__empty'>
              Network events could not be loaded.
            </div>
          )}
          {!error && !is_loading && !network_events.length && (
            <div className='network-events__empty'>
              No network events match these filters.
            </div>
          )}
          {network_events.map((network_event) => (
            <NetworkEventRow
              key={network_event.network_event_id}
              network_event={network_event}
            />
          ))}
        </div>
        <div className='network-events__paging'>
          <Button
            size='small'
            disabled={!has_newer || is_loading}
            onClick={() =>
              set_cursor(
                first_row ? { after: first_row.network_event_sequence } : {}
              )
            }>
            Newer
          </Button>
          <Button
            size='small'
            disabled={!has_older || is_loading}
            onClick={() =>
              // an empty after page reads back from its own cursor
              set_cursor({
                before: last_row
                  ? last_row.network_event_sequence
                  : cursor.after + 1
              })
            }>
            Older
          </Button>
        </div>
      </div>
      <PageNavigation />
    </>
  )
}

NetworkEventsPage.propTypes = {
  network_events: PropTypes.array.isRequired,
  is_loading: PropTypes.bool,
  error: PropTypes.string,
  get_network_events: PropTypes.func.isRequired
}
