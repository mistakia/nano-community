import express from 'express'

import {
  fetch_nanodb_response,
  read_nanodb_json,
  send_nanodb_response,
  set_nanodb_server_timing
} from '#api/nanodb-response-cache.mjs'

const router = express.Router({ mergeParams: true })

router.get('/:type/summary', async (req, res) => {
  const { logger, db } = req.app.locals
  try {
    const { address, type } = req.params

    if (!address) {
      return res.status(401).send({ error: 'missing address' })
    }

    const re = /^(nano|xrb)_[13]{1}[13456789abcdefghijkmnopqrstuwxyz]{59}$/gi
    if (!re.test(address)) {
      return res.status(401).send({ error: 'invalid address' })
    }

    if (!type) {
      return res.status(401).send({ error: 'missing type' })
    }

    const types = ['send', 'receive', 'change']
    if (!types.includes(type)) {
      return res.status(401).send({ error: 'invalid type' })
    }

    const limit = Math.min(parseInt(req.query.limit || 100, 0), 100)
    const offset = parseInt(req.query.offset, 0) || 0

    const result = await fetch_nanodb_response({
      path: `/accounts/${address}/blocks/${type}/summary`,
      query: { limit: String(limit), offset: String(offset) }
    })
    if (result.status < 200 || result.status >= 300) {
      await send_nanodb_response(req, res, result)
      return
    }
    set_nanodb_server_timing(res, result)
    const data = await read_nanodb_json(result)
    const addresses = data.map((d) => d.destination_account)
    const rows = await db('accounts')
      .select('account', 'alias')
      .whereIn('account', addresses)

    for (let i = 0; i < data.length; i++) {
      const item = rows.find((r) => r.account === data[i].destination_account)
      data[i].destination_alias = item ? item.alias : null
    }
    res.status(200).send(data)
  } catch (error) {
    logger(error)
    res.status(500).send({ error: error.toString() })
  }
})

export default router
