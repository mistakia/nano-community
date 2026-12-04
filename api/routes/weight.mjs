import express from 'express'
import dayjs from 'dayjs'

import db from '#db'
import { create_refreshed_value } from '#api/refreshed-value.mjs'

import { VOTING_WEIGHT_SELECT_SQL } from '#libs-server/epoch-response-columns.mjs'

const router = express.Router()

const median = (arr) => {
  const mid = Math.floor(arr.length / 2)
  const nums = [...arr].sort((a, b) => a - b)
  return arr.length % 2 !== 0 ? nums[mid] : (nums[mid - 1] + nums[mid]) / 2
}

const summary = (arr) => {
  let max = 0
  let min = Infinity
  for (let i = 0; i < arr.length; i++) {
    const item = arr[i]
    max = Math.max(item, max)
    min = Math.min(item, min)
  }

  return {
    min,
    max,
    median: median(arr)
  }
}

const load_weight_summary = async () => {
  const weights = await db('voting_weight')
    .where('observed_at', '>', dayjs().subtract(15, 'minutes').toDate())
    .orderBy('observed_at', 'asc')

  const onlineWeight = []
  const trendedWeight = []

  for (let i = 0; i < weights.length; i++) {
    const item = weights[i]
    onlineWeight.push(item.online_stake_total)
    trendedWeight.push(item.trended_stake_total)
  }

  return {
    onlineWeight: summary(onlineWeight),
    trendedWeight: summary(trendedWeight)
  }
}

// Shared read-only by every request; see refreshed-value.mjs.
export const weight_summary = create_refreshed_value({
  name: 'weight',
  load: load_weight_summary,
  refresh_seconds: 60,
  max_age_seconds: 180
})

if (process.env.NODE_ENV !== 'test') {
  weight_summary.start()
}

router.get('/', async (req, res) => {
  const { logger } = req.app.locals
  try {
    const weight = await weight_summary.get()
    res.status(200).send(weight)
  } catch (error) {
    logger(error)
    res.status(500).send({ error: error.toString() })
  }
})

router.get('/history', async (req, res) => {
  const { logger, cache, db } = req.app.locals
  try {
    const cachedHistory = cache.get('weightHistory')
    if (cachedHistory) {
      return res.status(200).send(cachedHistory)
    }

    const weights = await db('voting_weight')
      .select(db.raw(VOTING_WEIGHT_SELECT_SQL))
      .where('observed_at', '>', dayjs().subtract(3, 'days').toDate())
      .orderBy('observed_at', 'asc')

    cache.set('weightHistory', weights, 120)
    res.status(200).send(weights)
  } catch (error) {
    logger(error)
    res.status(500).send({ error: error.toString() })
  }
})

export default router
