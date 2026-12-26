import { combineReducers } from 'redux-immutable'

import { appReducer } from './app'
import { accounts_reducer } from './accounts'
import { blocksReducer } from './blocks'
import { docsReducer } from './docs'
import { githubDiscussionsReducer } from './github-discussions'
import { githubEventsReducer } from './github-events'
import { ledgerReducer } from './ledger'
import { networkReducer } from './network'
import { network_events_reducer } from './network-events'
import { notificationReducer } from './notifications'
import { postsReducer } from './posts'
import { postlistsReducer } from './postlists'
import { nanodb_reducer } from './nanodb'
import { api_reducer } from './api'
import { data_views_reducer } from './data-views'
import { data_view_request_reducer } from './data-view-request/reducer'

// route_reducers are those a route chunk registers when it loads
// (register_route_state in ./store.js), kept out of every other page's bundle.
const rootReducer = (router, route_reducers = {}) =>
  combineReducers({
    router,
    app: appReducer,
    blocks: blocksReducer,
    accounts: accounts_reducer,
    docs: docsReducer,
    githubDiscussions: githubDiscussionsReducer,
    githubEvents: githubEventsReducer,
    ledger: ledgerReducer,
    network: networkReducer,
    network_events: network_events_reducer,
    notification: notificationReducer,
    posts: postsReducer,
    postlists: postlistsReducer,
    nanodb: nanodb_reducer,
    api: api_reducer,
    data_views: data_views_reducer,
    data_view_request: data_view_request_reducer,
    ...route_reducers
  })

export default rootReducer
