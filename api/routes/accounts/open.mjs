import express from 'express'

import {
  fetch_nanodb_response,
  read_nanodb_json,
  send_nanodb_response,
  set_nanodb_server_timing
} from '#api/nanodb-response-cache.mjs'

const router = express.Router({ mergeParams: true })

router.get('/?', async (req, res) => {
  const { logger, db } = req.app.locals
  try {
    const { address } = req.params

    if (!address) {
      return res.status(401).send({ error: 'missing address' })
    }

    const re = /^(nano|xrb)_[13]{1}[13456789abcdefghijkmnopqrstuwxyz]{59}$/gi
    if (!re.test(address)) {
      return res.status(401).send({ error: 'invalid address' })
    }

    const result = await fetch_nanodb_response({
      path: `/accounts/${address}/open`
    })
    if (result.status < 200 || result.status >= 300) {
      await send_nanodb_response(req, res, result)
      return
    }
    set_nanodb_server_timing(res, result)
    const data = await read_nanodb_json(result)
    const fundingAddress = data.funding_account
    if (!fundingAddress) {
      return res.send(data)
    }

    const rows = await db('accounts')
      .select('alias')
      .where('account', fundingAddress)
    data.funding_alias = rows.length ? rows[0].alias : null
    res.send(data)
  } catch (error) {
    logger(error)
    res.status(500).send({ error: error.toString() })
  }
})

export default router
