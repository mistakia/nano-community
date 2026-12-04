import express from 'express'

import { rpc } from '#common'
import config from '#config'
import { create_refreshed_value } from '#api/refreshed-value.mjs'

const { rpcAddresses } = config
const router = express.Router()

const load_telemetry = async () => {
  const url = rpcAddresses[0]
  const rpc_response = await rpc.telemetry({ url })
  if (!rpc_response) throw new Error('no response from node')
  if (rpc_response.error) throw new Error(rpc_response.error)
  return rpc_response
}

// Refreshed every minute off the request path: monitors poll this route a
// few minutes apart, so a request-driven 60 s cache missed nearly every poll
// and each miss waited 1-4 s on the home node. Shared read-only by every
// request; see refreshed-value.mjs.
export const node_telemetry = create_refreshed_value({
  name: 'node telemetry',
  load: load_telemetry,
  refresh_seconds: 60,
  max_age_seconds: 180
})

if (process.env.NODE_ENV !== 'test') {
  node_telemetry.start()
}

router.get('/telemetry', async (req, res) => {
  const { logger } = req.app.locals
  try {
    const telemetry = await node_telemetry.get()
    res.status(200).send(telemetry)
  } catch (error) {
    logger(error)
    res.status(500).send({ error: error.message })
  }
})

export default router
