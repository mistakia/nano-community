import { all } from 'redux-saga/effects'

import { appSagas } from './app'
import { accountSagas } from './accounts'
import { blockSagas } from './blocks'
import { docSagas } from './docs'
import { githubDiscussionsSagas } from './github-discussions'
import { githubEventsSagas } from './github-events'
import { ledgerSagas } from './ledger'
import { networkSagas } from './network'
import { network_events_sagas } from './network-events'
import { postlistSagas } from './postlists'
import { nanodb_sagas } from './nanodb'
import { data_views_sagas } from './data-views'

export default function* rootSage() {
  yield all([
    ...appSagas,
    ...accountSagas,
    ...blockSagas,
    ...docSagas,
    ...githubDiscussionsSagas,
    ...githubEventsSagas,
    ...ledgerSagas,
    ...networkSagas,
    ...network_events_sagas,
    ...postlistSagas,
    ...nanodb_sagas,
    ...data_views_sagas
  ])
}
