import express from 'express'

import network_events from './network-events.mjs'
import network_conditions from './network-conditions.mjs'
import network_events_feed from './network-events-feed.mjs'
import network_stats from './network-stats.mjs'
import network_event_subscriptions from './network-event-subscriptions.mjs'

const router = express.Router()

router.use('/events', network_events)
router.use('/conditions', network_conditions)
router.use('/subscriptions', network_event_subscriptions)
router.use('/', network_events_feed)
router.use('/', network_stats)

export default router
