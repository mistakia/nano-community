import { Record, Map } from 'immutable'

export const Block = new Record({
  isLoading: true,
  is_failed: false,
  blockInfo: new Map(),
  linkAccountAlias: null,
  blockAccountAlias: null,
  blockNote: null
})
