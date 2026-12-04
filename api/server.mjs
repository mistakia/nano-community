import http from 'http'
import url, { fileURLToPath } from 'url'
import path, { dirname } from 'path'

import WebSocket from 'ws'
import express from 'express'
import morgan from 'morgan'
import morganDebug from 'morgan-debug'
import bodyParser from 'body-parser'
import jwt from 'jsonwebtoken'
import { expressjwt } from 'express-jwt'
import compression from 'compression'
import debug from 'debug'
import serveStatic from 'serve-static'
import cors from 'cors'
import favicon from 'express-favicon'
import robots from 'express-robots-txt'
import { slowDown } from 'express-slow-down'
import on_headers from 'on-headers'

import config from '#config'
import * as routes from '#api/routes/index.mjs'
import cache from '#api/cache.mjs'
import db from '#db'
import { setupCron } from '#api/cron.mjs'
import serve_client from '#api/serve-client.mjs'
import visitor_address from '#api/visitor-address.mjs'
import { create_network_read_limiter } from '#api/rate-limit.mjs'
import {
  receive_email_events,
  redact_logged_url
} from '#api/routes/network/network-event-subscriptions.mjs'
// import sockets from './sockets'

setupCron()

const __dirname = dirname(fileURLToPath(import.meta.url))
const logger = debug('api')
const IS_DEV = process.env.NODE_ENV === 'development'
const speedLimiter = slowDown({
  keyGenerator: visitor_address,
  // the auth suites send more than 50 requests in one run
  skip: () => process.env.NODE_ENV === 'test',
  windowMs: 10 * 60 * 1000, // 10 minutes
  delayAfter: 50, // allow 50 requests per 10 minutes, then...
  delayMs: (hits, req) => (hits - req.slowDown.limit) * 500, // begin adding 500ms of delay per request above 50
  maxDelayMs: 20000 // maximum delay of 20 seconds
})
// Separate instance for the site-events collector so its traffic never exhausts
// (or is exhausted by) the auth limiter's in-memory counter
const siteEventsLimiter = slowDown({
  keyGenerator: visitor_address,
  windowMs: 10 * 60 * 1000,
  delayAfter: 50,
  delayMs: (hits, req) => (hits - req.slowDown.limit) * 500,
  maxDelayMs: 20000
})

// Stricter instance for the subscription routes that send email or reach
// out to a webhook: create, confirmation re-send, manage-link recovery and
// Send test.
const subscriptionSendLimiter = slowDown({
  keyGenerator: visitor_address,
  skip: () => process.env.NODE_ENV === 'test',
  windowMs: 10 * 60 * 1000,
  delayAfter: 10,
  delayMs: (hits, req) => (hits - req.slowDown.limit) * 1000,
  maxDelayMs: 20000
})

const network_read_limiter = create_network_read_limiter({ skip_in_test: true })

const api = express()

api.locals.db = db
api.locals.logger = logger
api.locals.cache = cache

morgan.token('remote-addr', (req) => visitor_address(req))
// The unsubscribe URL carries its token in the query string.
morgan.token('url', (req) => redact_logged_url(req.originalUrl || req.url))
// The combined format plus the response time in milliseconds, so a slow read
// can be placed at the origin or before it.
api.use(
  morganDebug(
    'api',
    ':remote-addr - :remote-user [:date[clf]] ":method :url HTTP/:http-version" :status :res[content-length] ":referrer" ":user-agent" :response-time'
  )
)

// Every API response carries its time in Express as Server-Timing `app`,
// after any entry a route set (the nanodb cache sets `nanodb`).
api.use('/api', (req, res, next) => {
  const started_at = process.hrtime.bigint()
  on_headers(res, () => {
    const app_milliseconds = Number(process.hrtime.bigint() - started_at) / 1e6
    const app_entry = `app;dur=${app_milliseconds.toFixed(1)}`
    const existing = res.getHeader('Server-Timing')
    res.setHeader(
      'Server-Timing',
      existing ? [existing, app_entry].flat().join(', ') : app_entry
    )
  })
  next()
})

api.enable('etag')
api.disable('x-powered-by')
// Resend's signed email events are verified over the raw body, so the route
// reads it before the JSON parser does.
api.post(
  '/api/network/subscriptions/email-events',
  express.raw({ type: 'application/json', limit: '256kb' }),
  receive_email_events
)
api.use(bodyParser.json())
// Only API and data responses compress per request and carry CORS. Client
// build responses are precompressed, and a reflected Access-Control-Allow-Origin
// must never reach a response Cloudflare caches.
api.use(
  ['/api', '/data'],
  compression(),
  cors({
    origin: true,
    credentials: true
  })
)

api.use(robots(path.join(__dirname, '..', 'static', 'robots.txt')))
api.use(favicon(path.join(__dirname, '..', 'static', 'favicon.ico')))
api.get('/llms.txt', (req, res) =>
  res
    .type('text/plain')
    .sendFile(path.join(__dirname, '..', 'static', 'llms.txt'))
)
api.use(['/api', '/data'], (req, res, next) => {
  res.set('Cache-Control', 'no-cache, must-revalidate, proxy-revalidate')
  next()
})

// Stable, externally linked URLs (social card, whitepapers, tools)
const static_path = path.join(__dirname, '..', 'static')
api.use('/static', serveStatic(static_path, { maxAge: '1d' }))

const dataPath = path.join(__dirname, '..', 'data')
api.use('/data', serveStatic(dataPath))

api.use('/api/*', expressjwt(config.jwt), (err, req, res, next) => {
  res.set('Expires', '0')
  res.set('Pragma', 'no-cache')
  res.set('Surrogate-Control', 'no-store')
  if (err.code === 'invalid_token') return next()
  return next(err)
})

// unprotected api routes
api.use('/api/node', routes.node)
api.use('/api/nanodb', routes.nanodb)
api.use('/api/nanodb-experimental', routes.nanodb_experimental)
api.use('/api/posts', routes.posts)
api.post(
  [
    '/api/network/subscriptions',
    '/api/network/subscriptions/manage-link-recovery',
    '/api/network/subscriptions/signed',
    '/api/network/subscriptions/:network_event_subscription_id/confirmation-resend',
    '/api/network/subscriptions/:network_event_subscription_id/destinations',
    '/api/network/subscriptions/:network_event_subscription_id/destinations/:network_event_subscription_destination_id/test'
  ],
  subscriptionSendLimiter
)
api.patch(
  '/api/network/subscriptions/:network_event_subscription_id',
  subscriptionSendLimiter
)
api.use('/api/network', network_read_limiter, routes.network)
api.use('/api/github', routes.github)
api.use('/api/auth', speedLimiter, routes.auth)
api.use('/api/accounts', routes.accounts)
api.use('/api/account-labels', routes.account_labels)
api.use('/api/blocks', routes.blocks)
api.use('/api/representatives', routes.representatives)
api.use('/api/weight', routes.weight)
api.use('/api/site-events', siteEventsLimiter, routes.site_events)

const docsPath = path.join(__dirname, '..', 'docs')

api.use('/api/docs', serveStatic(docsPath))
api.get('/api/docs/*', (req, res) => {
  res.status(404).send('Not found')
})

api.use('/api/*', (err, req, res, next) => {
  if (err.name === 'UnauthorizedError') {
    return res.status(401).send({ error: 'invalid token' })
  }
  next()
})

// protected api routes

if (IS_DEV) {
  api.get('*', (req, res) => {
    res.redirect(307, `http://localhost:8094${req.path}`)
  })
} else {
  // An API or data request no route answered is a 404 here, never the
  // edge-cacheable app shell carrying the CORS headers set above.
  api.use(['/api', '/data'], (req, res) =>
    res.status(404).type('text/plain').send('Not found')
  )
  api.use(serve_client({ build_path: path.join(__dirname, '..', 'build') }))
}

const server = http.createServer(api)
const wss = new WebSocket.Server({ noServer: true })

server.on('upgrade', async (request, socket, head) => {
  const parsed = new url.URL(request.url, config.url)
  try {
    const token = parsed.searchParams.get('token')
    const decoded = await jwt.verify(token, config.jwt.secret)
    request.user = decoded
  } catch (error) {
    logger(error)
    return socket.destroy()
  }

  wss.handleUpgrade(request, socket, head, function (ws) {
    ws.userId = request.user.userId
    wss.emit('connection', ws, request)
  })
})

// sockets(wss)

export default server
