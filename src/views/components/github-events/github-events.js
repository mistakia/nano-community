import React from 'react'
import PropTypes from 'prop-types'
import ImmutablePropTypes from 'react-immutable-proptypes'
import Skeleton from '@mui/material/Skeleton'

import { timeago } from '@core/utils'

import './github-events.styl'

const action = (item) => {
  switch (item.type) {
    case 'CommitCommentEvent':
      return 'commented on commit'

    case 'CreateEvent':
      return `created ${item.action}${item.ref ? ` ${item.ref}` : ''}`

    case 'DeleteEvent':
      return `deleted ${item.action}${item.ref ? ` ${item.ref}` : ''}`

    case 'ForkEvent':
      return 'forked'

    case 'IssueCommentEvent':
      return 'commented on issue'

    case 'IssuesEvent':
      return `${item.action} issue`

    case 'PublicEvent':
      return 'made public'

    case 'MemberEvent':
      return 'added member'

    case 'SponsorshipEvent':
      return 'sponshorship started'

    case 'PullRequestEvent':
      return `${item.action} pr`

    case 'PullRequestReviewEvent':
      return `pr review ${item.title}`

    case 'PullRequestReviewCommentEvent':
      return 'commented on pr review'

    case 'PushEvent':
      return `pushed commit to ${item.ref.slice(0, 15)}`

    case 'ReleaseEvent':
      return 'published release'

    case 'WatchEvent':
      return 'watching repo'
  }
}

const link = (item) => {
  switch (item.type) {
    case 'ForkEvent':
    case 'CommitCommentEvent':
    case 'ReleaseEvent':
      return item.ref.slice(0, 15)

    case 'IssueCommentEvent':
    case 'IssuesEvent':
    case 'PullRequestEvent':
    case 'PullRequestReviewEvent':
    case 'PullRequestReviewCommentEvent':
      return `#${item.ref}`
  }
}

const GithubEvent = (item, index) => {
  return (
    <div className='github__event' key={index}>
      <div className='github__event-author'>{item.actor_name}</div>
      <div className='github__event-action'>{action(item)}</div>
      {item.event_url && (
        <a href={item.event_url} target='_blank' rel='noreferrer'>
          {link(item)}
        </a>
      )}
      <div className='github__event-time'>
        {timeago.format(item.created_at * 1000, 'nano_short')}
      </div>
    </div>
  )
}

export default class GithubEvents extends React.Component {
  render() {
    const { events, is_pending } = this.props
    const items = events.map((i, idx) => GithubEvent(i, idx))
    // Placeholders only while the read is in flight; a failed read leaves the
    // list empty rather than holding content-ready at its cap.
    const skeletons = new Array(15).fill(undefined)

    return (
      <div className='github__container'>
        <div className='github__title'>Development</div>
        <div className='github__events'>
          {Boolean(items.size) && items}
          {!items.size &&
            is_pending &&
            skeletons.map((i, idx) => (
              <div className='github__event skeleton-block' key={idx}>
                <Skeleton animation='wave' width='100%' />
              </div>
            ))}
        </div>
      </div>
    )
  }
}

GithubEvents.propTypes = {
  events: ImmutablePropTypes.list,
  is_pending: PropTypes.bool
}
