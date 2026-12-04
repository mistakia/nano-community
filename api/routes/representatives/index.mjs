import express from 'express'

import { representatives_list } from './representatives-list.mjs'
import top from './top.mjs'
import data_view_route from './data-view.mjs'

const router = express.Router()

router.get('/', async (req, res) => {
  const { logger } = req.app.locals
  try {
    const representatives = await representatives_list.get()
    res.status(200).send(representatives)
  } catch (error) {
    logger(error)
    res.status(500).send({ error: error.toString() })
  }
})

router.use('/top', top)
router.use('/data-view', data_view_route)

export default router
