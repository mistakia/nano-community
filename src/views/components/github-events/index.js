import { connect } from 'react-redux'
import { createSelector } from 'reselect'

import {
  getGithubEvents,
  get_github_events_is_pending
} from '@core/github-events'

import GithubEvents from './github-events'

const mapStateToProps = createSelector(
  getGithubEvents,
  get_github_events_is_pending,
  // match the height of the network stats column beside it
  (events, is_pending) => ({ events: events.slice(0, 15), is_pending })
)

export default connect(mapStateToProps)(GithubEvents)
