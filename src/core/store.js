import { fromJS } from 'immutable'
import { applyMiddleware, compose, createStore } from 'redux'
import { createReduxHistoryContext } from 'redux-first-history'
import createSagaMiddleware, { END } from 'redux-saga'
import { all } from 'redux-saga/effects'
import { createBrowserHistory } from 'history'

import rootSaga from './sagas'
import rootReducer from './reducers'

const sagaMiddleware = createSagaMiddleware()

const { createReduxHistory, routerMiddleware, routerReducer } =
  createReduxHistoryContext({
    history: createBrowserHistory(),
    selectRouterState: (state) => state.get('router')
  })

const composeEnhancers = window.__REDUX_DEVTOOLS_EXTENSION_COMPOSE__ || compose

// ======================================================
// Middleware Configuration
// ======================================================
const middlewares = [sagaMiddleware, routerMiddleware]

// ======================================================
// Store Enhancers
// ======================================================
const enhancers = [applyMiddleware(...middlewares)]

// ======================================================
// Store Instantiation and HMR Setup
// ======================================================
export const store = createStore(
  rootReducer(routerReducer),
  fromJS({}),
  composeEnhancers(...enhancers)
)

sagaMiddleware.run(rootSaga)
store.close = () => store.dispatch(END)

// Reducers and sagas a route chunk adds when it loads, so their dependencies
// stay out of every other page: the task board's nostr state is registered by
// src/views/pages/task-board/use-task-board-init.js. Each key registers once.
const route_reducers = {}

export const register_route_state = ({ reducers, sagas }) => {
  const new_keys = Object.keys(reducers).filter((key) => !route_reducers[key])
  if (!new_keys.length) return
  for (const key of new_keys) route_reducers[key] = reducers[key]
  store.replaceReducer(rootReducer(routerReducer, route_reducers))
  sagaMiddleware.run(function* () {
    yield all(sagas)
  })
}

if (module.hot) {
  // Enable webpack hot module replacement for reducers
  module.hot.accept('./reducers', () => {
    const nextReducers = rootReducer(routerReducer, route_reducers)
    store.replaceReducer(nextReducers)
  })
}

export const history = createReduxHistory(store)
