import { List, Map } from 'immutable'

import { githubEventsActions } from './actions'

// is_pending is true only while the request is in flight, so the view shows
// placeholders for a pending read and its empty state after a failed one.
const initial_state = new Map({ items: new List(), is_pending: false })

export function githubEventsReducer(state = initial_state, { payload, type }) {
  switch (type) {
    case githubEventsActions.GET_GITHUB_EVENTS_PENDING:
      return state.set('is_pending', true)

    case githubEventsActions.GET_GITHUB_EVENTS_FAILED:
      return state.set('is_pending', false)

    case githubEventsActions.GET_GITHUB_EVENTS_FULFILLED:
      return state.merge({ items: new List(payload.data), is_pending: false })

    default:
      return state
  }
}
