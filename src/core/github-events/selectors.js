export function getGithubEvents(state) {
  return state.getIn(['githubEvents', 'items'])
}

export function get_github_events_is_pending(state) {
  return state.getIn(['githubEvents', 'is_pending'])
}
