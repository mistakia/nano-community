import { Map } from 'immutable'

import { Block } from './block'
import { blocksActions } from './actions'

export function blocksReducer(state = new Map(), { payload, type }) {
  switch (type) {
    case blocksActions.GET_BLOCK_FULFILLED:
      return state.set(
        payload.params,
        new Block({ isLoading: false, ...payload.data })
      )

    // A failed read ends the loading state, so the page stops showing its
    // progress bar instead of holding it for good.
    case blocksActions.GET_BLOCK_FAILED:
      return state.set(payload.params, new Block({ is_failed: true }))

    default:
      return state
  }
}
