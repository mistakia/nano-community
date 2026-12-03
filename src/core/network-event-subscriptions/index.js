/* global fetch, IS_DEV */

// Requests for the network event subscription pages. They call fetch
// directly rather than through the redux store, so responses carrying
// management tokens and signing secrets stay in the page that shows them.
// The manage page's own token still sits in the router's location state.

import { API_URL } from '@core/constants'
import {
  TURNSTILE_SITE_KEY,
  TURNSTILE_TEST_SITE_KEY
} from '#common/network-event-subscriptions.mjs'

export const MANAGEMENT_TOKEN_HEADER = 'Network-Event-Subscription-Token'
const SUBSCRIPTIONS_PATH = '/network/subscriptions'

export const turnstile_site_key = IS_DEV
  ? TURNSTILE_TEST_SITE_KEY
  : TURNSTILE_SITE_KEY

// The entry points and forms open once a Turnstile site key exists, because
// every unsigned create needs one.
export const are_subscriptions_open = Boolean(turnstile_site_key)

const SUBSCRIPTION_FORM_PATH = '/network-events/subscriptions/new'

// The subscription form opened with these filters carried over.
export const subscription_form_path = (filters = {}) => {
  const query = new URLSearchParams()
  for (const [key, value] of Object.entries(filters)) {
    if (value) query.set(key, value)
  }
  const search = query.toString()
  return search ? `${SUBSCRIPTION_FORM_PATH}?${search}` : SUBSCRIPTION_FORM_PATH
}

const request = async ({ method = 'GET', path, body, token }) => {
  const headers = {}
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  if (token) headers[MANAGEMENT_TOKEN_HEADER] = token
  const response = await fetch(`${API_URL}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body)
  })
  if (response.status === 204) return null
  let data = null
  try {
    data = await response.json()
  } catch {
    data = null
  }
  if (!response.ok) {
    const error = new Error(
      data?.error || `request failed with ${response.status}`
    )
    error.status = response.status
    throw error
  }
  return data
}

const subscription_path = (network_event_subscription_id, suffix = '') =>
  `${SUBSCRIPTIONS_PATH}/${encodeURIComponent(network_event_subscription_id)}${suffix}`

const destination_path = (
  network_event_subscription_id,
  network_event_subscription_destination_id,
  suffix = ''
) =>
  subscription_path(
    network_event_subscription_id,
    `/destinations/${encodeURIComponent(network_event_subscription_destination_id)}${suffix}`
  )

export const create_subscription = (body) =>
  request({ method: 'POST', path: SUBSCRIPTIONS_PATH, body })

export const get_subscription = ({ network_event_subscription_id, token }) =>
  request({ path: subscription_path(network_event_subscription_id), token })

export const update_subscription = ({
  network_event_subscription_id,
  token,
  changes
}) =>
  request({
    method: 'PATCH',
    path: subscription_path(network_event_subscription_id),
    token,
    body: changes
  })

export const delete_subscription = ({ network_event_subscription_id, token }) =>
  request({
    method: 'DELETE',
    path: subscription_path(network_event_subscription_id),
    token
  })

export const resend_confirmation = ({
  network_event_subscription_id,
  token,
  turnstile_token
}) =>
  request({
    method: 'POST',
    path: subscription_path(
      network_event_subscription_id,
      '/confirmation-resend'
    ),
    token,
    body: { turnstile_token }
  })

export const add_destination = ({
  network_event_subscription_id,
  token,
  destination
}) =>
  request({
    method: 'POST',
    path: subscription_path(network_event_subscription_id, '/destinations'),
    token,
    body: destination
  })

export const update_destination = ({
  network_event_subscription_id,
  network_event_subscription_destination_id,
  token,
  changes
}) =>
  request({
    method: 'PATCH',
    path: destination_path(
      network_event_subscription_id,
      network_event_subscription_destination_id
    ),
    token,
    body: changes
  })

export const remove_destination = ({
  network_event_subscription_id,
  network_event_subscription_destination_id,
  token
}) =>
  request({
    method: 'DELETE',
    path: destination_path(
      network_event_subscription_id,
      network_event_subscription_destination_id
    ),
    token
  })

export const test_destination = ({
  network_event_subscription_id,
  network_event_subscription_destination_id,
  token
}) =>
  request({
    method: 'POST',
    path: destination_path(
      network_event_subscription_id,
      network_event_subscription_destination_id,
      '/test'
    ),
    token
  })

export const rotate_destination_secret = ({
  network_event_subscription_id,
  network_event_subscription_destination_id,
  token
}) =>
  request({
    method: 'POST',
    path: destination_path(
      network_event_subscription_id,
      network_event_subscription_destination_id,
      '/secret-rotation'
    ),
    token
  })

export const confirm_email = ({ confirmation_token }) =>
  request({
    method: 'POST',
    path: `${SUBSCRIPTIONS_PATH}/email-confirmation`,
    body: { confirmation_token }
  })

export const unsubscribe_email = ({ unsubscribe_token }) =>
  request({
    method: 'POST',
    path: `${SUBSCRIPTIONS_PATH}/email-unsubscribe`,
    body: { unsubscribe_token }
  })

export const recover_manage_links = ({ email_address, turnstile_token }) =>
  request({
    method: 'POST',
    path: `${SUBSCRIPTIONS_PATH}/manage-link-recovery`,
    body: { email_address, turnstile_token }
  })

export const get_estimate = ({
  representative_accounts,
  network_event_types,
  include_condition_ended_events
}) => {
  const query = new URLSearchParams({
    network_event_types: network_event_types.join(','),
    include_condition_ended_events: String(include_condition_ended_events)
  })
  if (representative_accounts) {
    query.set('representative_accounts', representative_accounts.join(','))
  }
  return request({ path: `${SUBSCRIPTIONS_PATH}/estimate?${query}` })
}

// Accounts whose alias matches a name, each { account, alias, representative }.
export const find_accounts_by_name = (name) =>
  request({ path: `/account-labels?${new URLSearchParams({ name })}` })

// Aliases for addresses: { [address]: { alias, tags } }.
export const resolve_account_aliases = (addresses) =>
  request({
    method: 'POST',
    path: '/account-labels/resolve',
    body: { addresses }
  })
