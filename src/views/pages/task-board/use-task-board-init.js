import { useEffect } from 'react'
import { useDispatch, useSelector } from 'react-redux'

import { register_route_state } from '@core/store'
import {
  task_board_actions,
  task_board_reducer,
  task_board_sagas,
  get_task_board,
  resolve_board_config
} from '@core/task-board'
import {
  nostr_identity_actions,
  nostr_identity_reducer,
  nostr_identity_sagas
} from '@core/nostr-identity'

// The task board's state lives only in the task-board route chunks, which
// keeps nostr-tools off every other page. It registers when this module
// loads, before any task-board view renders and reads it.
register_route_state({
  reducers: {
    task_board: task_board_reducer,
    nostr_identity: nostr_identity_reducer
  },
  sagas: [...task_board_sagas, ...nostr_identity_sagas]
})

// Starts the relay subscription and signer detection once per page load.
export default function use_task_board_init() {
  const dispatch = useDispatch()
  const relays = useSelector(get_task_board).get('relays')
  useEffect(() => {
    if (relays.length) return
    dispatch(task_board_actions.init(resolve_board_config()))
    dispatch(nostr_identity_actions.init())
  }, [])
}
