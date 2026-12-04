import express from 'express'

import {
  fetch_nanodb_response,
  send_nanodb_response
} from '#api/nanodb-response-cache.mjs'

const router = express.Router()

router.get(/^(.*)$/, async (req, res) => {
  const { logger } = req.app.locals
  try {
    const result = await fetch_nanodb_response({
      path: req.params[0],
      query: req.query
    })
    await send_nanodb_response(req, res, result)
  } catch (error) {
    logger(error)
    res.status(500).send({ error: 'Nanodb API unavailable' })
  }
})

export default router
