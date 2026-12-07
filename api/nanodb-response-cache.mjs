import crypto from 'crypto'
import zlib from 'zlib'
import { promisify } from 'util'

import fetch from 'node-fetch'
import NodeCache from 'node-cache'
import debug from 'debug'

import config from '#config'
import { nanodb_keep_alive_agent } from '#common'

// Origin cache for nanodb reads. nanodb sits on the home network, behind a
// link that can take seconds per response, so every cacheable read is served
// from here: one upstream fetch per key at a time, stale copies served while
// a refresh runs, and nanodb's own gzip bytes stored and sent as they arrived.

const gunzip = promisify(zlib.gunzip)
const logger = debug('api:nanodb-cache')

const NANO_ACCOUNT = '(?:nano|xrb)_[13][13456789abcdefghijkmnopqrstuwxyz]{59}'

// Closed set of policies, named by how fast the data changes. A path matches
// one exactly; a query parameter outside the policy's allowlist makes the
// read uncached, so junk keys cannot fill the cache.
//
// warm_reads are filled at boot, so the first visitor after a deploy does not
// wait on the home link. A policy with refresh_ahead_seconds also re-fills
// them on that timer whatever the traffic: visits are too sparse to keep a
// key inside stale_seconds, so without it nearly every visitor waits on a
// synchronous fill.
export const NANODB_CACHE_POLICIES = {
  daily_rollup: {
    fresh_seconds: 3600,
    stale_seconds: 259200,
    paths: [/^\/ledger\/daily$/, /^\/price_history$/],
    allowed_query: [],
    warm_reads: [{ path: '/ledger/daily' }, { path: '/price_history' }]
  },
  account_history: {
    fresh_seconds: 60,
    stale_seconds: 3600,
    paths: [
      new RegExp(
        `^/accounts/${NANO_ACCOUNT}/(?:stats|balance_history|blocks_per_day|open)$`
      ),
      new RegExp(
        `^/accounts/${NANO_ACCOUNT}/blocks/(?:send|receive|change)/summary$`
      )
    ],
    allowed_query: ['limit', 'offset']
  },
  live_summary: {
    fresh_seconds: 60,
    stale_seconds: 600,
    paths: [
      /^\/blocks\/confirmed\/summary$/,
      /^\/blocks\/unconfirmed\/summary$/,
      /^\/accounts\/unconfirmed\/summary$/
    ],
    allowed_query: ['period'],
    // The periods the homepage and the live page request.
    warm_reads: [
      { path: '/blocks/confirmed/summary', query: { period: '10m' } },
      { path: '/blocks/confirmed/summary', query: { period: '24h' } },
      { path: '/blocks/unconfirmed/summary' },
      { path: '/accounts/unconfirmed/summary' }
    ],
    refresh_ahead_seconds: 300
  }
}

const UNAVAILABLE_BODY = Buffer.from(
  JSON.stringify({ error: 'Nanodb API unavailable' })
)

const match_policy = ({ path, query }) => {
  const policy_name = Object.keys(NANODB_CACHE_POLICIES).find((name) =>
    NANODB_CACHE_POLICIES[name].paths.some((pattern) => pattern.test(path))
  )
  if (!policy_name) return null

  const policy = NANODB_CACHE_POLICIES[policy_name]
  const query_keys = Object.keys(query).sort()
  const cacheable = query_keys.every(
    (key) =>
      policy.allowed_query.includes(key) && typeof query[key] === 'string'
  )
  if (!cacheable) return null

  const query_string = new URLSearchParams(
    query_keys.map((key) => [key, query[key]])
  ).toString()
  return {
    policy,
    key: query_string ? `${path}?${query_string}` : path
  }
}

const build_query_string = (query) => {
  const query_string = new URLSearchParams(query).toString()
  return query_string ? `?${query_string}` : ''
}

// base_url is a string or a function returning one, read on every fetch.
export function create_nanodb_response_cache({
  base_url,
  timeout_milliseconds = 90000,
  max_keys = 2000,
  max_bytes = 256 * 1024 * 1024,
  refresh_retry_seconds = 30,
  now = Date.now,
  set_interval = setInterval
}) {
  // Entries outlive their stale window by one more window, so a nanodb
  // outage can still be answered from the last copy.
  const entries = new NodeCache({
    useClones: false,
    maxKeys: max_keys,
    checkperiod: 600
  })
  const fills_in_flight = new Map()
  // Summed on admission only: at most max_keys entries, so the walk is cheap.
  const held_bytes = () =>
    Object.values(entries.mget(entries.keys())).reduce(
      (sum, entry) => sum + entry.body_buffer.length,
      0
    )
  const resolve_base_url = () =>
    typeof base_url === 'function' ? base_url() : base_url

  // One upstream read. Resolves, never rejects, to { kind, ... }:
  // 'ok' (2xx JSON), 'client_error' (4xx) or 'failure' (anything else).
  // One deadline covers headers and body: node-fetch's own `timeout` restarts
  // for the body, which would double it.
  const fetch_upstream = async (url) => {
    const started_at = now()
    const controller = new AbortController()
    const deadline = setTimeout(() => controller.abort(), timeout_milliseconds)
    try {
      const response = await fetch(url, {
        compress: false,
        agent: nanodb_keep_alive_agent,
        signal: controller.signal,
        headers: { 'Accept-Encoding': 'gzip' }
      })
      const body_buffer = await response.buffer()
      const upstream_milliseconds = now() - started_at
      const content_type = response.headers.get('content-type') || ''
      const content_encoding =
        response.headers.get('content-encoding') === 'gzip' ? 'gzip' : null
      const upstream = {
        status: response.status,
        content_type,
        content_encoding,
        body_buffer,
        upstream_milliseconds
      }

      if (response.status >= 200 && response.status < 300) {
        if (!content_type.includes('json')) {
          return {
            kind: 'failure',
            message: `non-JSON ${response.status} (${content_type})`,
            upstream_milliseconds
          }
        }
        return { kind: 'ok', ...upstream }
      }
      if (response.status >= 400 && response.status < 500) {
        return { kind: 'client_error', ...upstream }
      }
      return {
        kind: 'failure',
        message: `HTTP ${response.status}`,
        upstream_milliseconds
      }
    } catch (error) {
      return {
        kind: 'failure',
        message: error.message,
        upstream_milliseconds: now() - started_at
      }
    } finally {
      clearTimeout(deadline)
    }
  }

  const store_entry = ({ key, policy, upstream }) => {
    const entry = {
      status: upstream.status,
      content_type: upstream.content_type,
      content_encoding: upstream.content_encoding,
      body_buffer: upstream.body_buffer,
      etag: `W/"${crypto
        .createHash('sha1')
        .update(upstream.body_buffer)
        .digest('base64url')}"`,
      fetched_at: now(),
      last_failure_at: null,
      last_failure_message: null,
      last_refresh_attempt_at: now()
    }
    const ttl_seconds = policy.stale_seconds * 2
    // A held entry is refreshed in place: node-cache refuses even an
    // overwrite once it holds max_keys.
    const existing = entries.get(key)
    if (existing) {
      Object.assign(existing, entry)
      entries.ttl(key, ttl_seconds)
      return existing
    }
    // Past max_keys or max_bytes a new read is served but not kept.
    if (held_bytes() + entry.body_buffer.length > max_bytes) {
      logger(`not caching ${key}: cache holds max_bytes`)
      return entry
    }
    try {
      entries.set(key, entry, ttl_seconds)
    } catch (error) {
      logger(`not caching ${key}: ${error.message}`)
    }
    return entry
  }

  // Single-flight fill: every waiting caller shares one upstream read, and
  // the read runs to completion and fills the cache even if they all leave.
  const fill = ({ key, policy, url }) => {
    const in_flight = fills_in_flight.get(key)
    if (in_flight) return in_flight

    const previous = entries.get(key)
    if (previous) previous.last_refresh_attempt_at = now()

    const promise = fetch_upstream(url).then((upstream) => {
      if (upstream.kind === 'ok') {
        return { upstream, entry: store_entry({ key, policy, upstream }) }
      }
      if (upstream.kind === 'failure') {
        logger(`refresh of ${key} failed: ${upstream.message}`)
        const current = entries.get(key)
        if (current) {
          current.last_failure_at = now()
          current.last_failure_message = upstream.message
        }
      }
      return { upstream, entry: null }
    })
    // finally runs before any caller sees the result, so a caller that comes
    // back on settling never finds the finished fill still in flight.
    const tracked = promise.finally(() => fills_in_flight.delete(key))
    fills_in_flight.set(key, tracked)
    return tracked
  }

  const result_from_entry = ({
    entry,
    cache_state,
    upstream_milliseconds
  }) => ({
    status: entry.status,
    content_type: entry.content_type,
    content_encoding: entry.content_encoding,
    body_buffer: entry.body_buffer,
    etag: entry.etag,
    cache_state,
    upstream_milliseconds,
    age_seconds: Math.max(0, Math.floor((now() - entry.fetched_at) / 1000))
  })

  const result_from_upstream = ({ upstream, cache_state }) => {
    if (upstream.kind === 'failure') {
      return {
        status: 502,
        content_type: 'application/json; charset=utf-8',
        content_encoding: null,
        body_buffer: UNAVAILABLE_BODY,
        etag: null,
        cache_state,
        upstream_milliseconds: upstream.upstream_milliseconds,
        age_seconds: null
      }
    }
    return {
      status: upstream.status,
      content_type: upstream.content_type,
      content_encoding: upstream.content_encoding,
      body_buffer: upstream.body_buffer,
      etag: null,
      cache_state,
      upstream_milliseconds: upstream.upstream_milliseconds,
      age_seconds: null
    }
  }

  // Returns { status, content_type, content_encoding, body_buffer, etag,
  // cache_state, upstream_milliseconds, age_seconds }. cache_state is one of
  // fresh, stale, miss, stale_after_error or uncached; upstream_milliseconds
  // is how long this call waited on nanodb (0 when served from the cache).
  const fetch_nanodb_response = async ({ path, query = {} }) => {
    const match = match_policy({ path, query })
    if (!match) {
      const upstream = await fetch_upstream(
        `${resolve_base_url()}${path}${build_query_string(query)}`
      )
      return result_from_upstream({ upstream, cache_state: 'uncached' })
    }

    const { key, policy } = match
    const url = `${resolve_base_url()}${key}`
    const entry = entries.get(key)
    const age_seconds = entry ? (now() - entry.fetched_at) / 1000 : null

    if (entry && age_seconds <= policy.fresh_seconds) {
      return result_from_entry({
        entry,
        cache_state: 'fresh',
        upstream_milliseconds: 0
      })
    }

    // At most one refresh per refresh_retry_seconds per key, so a failing or
    // 4xx-answering nanodb is not read back to back.
    const retry_due =
      entry &&
      now() - entry.last_refresh_attempt_at >= refresh_retry_seconds * 1000

    if (entry && age_seconds <= policy.stale_seconds) {
      if (retry_due) {
        fill({ key, policy, url }).catch((error) =>
          logger(`background refresh of ${key}: ${error.message}`)
        )
      }
      return result_from_entry({
        entry,
        cache_state: entry.last_failure_at ? 'stale_after_error' : 'stale',
        upstream_milliseconds: 0
      })
    }

    if (
      entry &&
      entry.last_failure_at &&
      !retry_due &&
      !fills_in_flight.has(key)
    ) {
      return result_from_entry({
        entry,
        cache_state: 'stale_after_error',
        upstream_milliseconds: 0
      })
    }

    const { upstream, entry: filled } = await fill({ key, policy, url })
    if (filled) {
      return result_from_entry({
        entry: filled,
        cache_state: 'miss',
        upstream_milliseconds: upstream.upstream_milliseconds
      })
    }
    const copy = entries.get(key)
    if (upstream.kind === 'failure' && copy) {
      return result_from_entry({
        entry: copy,
        cache_state: 'stale_after_error',
        upstream_milliseconds: upstream.upstream_milliseconds
      })
    }
    return result_from_upstream({ upstream, cache_state: 'miss' })
  }

  // Fills a warm read unless it is still fresh. Resolves, never rejects, to
  // { key, kind }, kind being 'fresh' or the upstream read's kind.
  const warm_read = async ({ path, query = {} }) => {
    const { key, policy } = match_policy({ path, query })
    const entry = entries.get(key)
    if (entry && (now() - entry.fetched_at) / 1000 <= policy.fresh_seconds) {
      return { key, kind: 'fresh' }
    }
    const { upstream } = await fill({
      key,
      policy,
      url: `${resolve_base_url()}${key}`
    })
    return { key, kind: upstream.kind }
  }

  const warm_policy = (policy) => Promise.all(policy.warm_reads.map(warm_read))

  // Warms every policy's warm_reads now and re-warms each policy with
  // refresh_ahead_seconds on its timer. A failed refresh keeps the last copy,
  // served as stale_after_error, and the next tick tries again. Returns the
  // boot warm's results and a stop function.
  const keep_warm = () => {
    const policies = Object.values(NANODB_CACHE_POLICIES).filter(
      (policy) => policy.warm_reads
    )
    const timers = policies
      .filter((policy) => policy.refresh_ahead_seconds)
      .map((policy) => {
        const timer = set_interval(
          () => warm_policy(policy),
          policy.refresh_ahead_seconds * 1000
        )
        timer.unref?.()
        return timer
      })
    return {
      booted: Promise.all(policies.map(warm_policy)).then((results) =>
        results.flat()
      ),
      stop: () => timers.forEach((timer) => clearInterval(timer))
    }
  }

  return {
    fetch_nanodb_response,
    keep_warm,
    key_count: () => entries.keys().length
  }
}

const set_nanodb_server_timing = (res, result) => {
  res.setHeader(
    'Server-Timing',
    `nanodb;dur=${result.upstream_milliseconds};desc=${result.cache_state}`
  )
  if (result.age_seconds !== null) res.setHeader('Age', result.age_seconds)
}

// Sends a result as it came from nanodb: gzip bytes to a client that accepts
// gzip, untouched by compression() or Express's ETag hashing, and gunzipped
// bytes to any other client.
export async function send_nanodb_response(req, res, result) {
  set_nanodb_server_timing(res, result)
  res.status(result.status)
  if (result.content_type) res.setHeader('Content-Type', result.content_type)
  res.setHeader('Vary', 'Accept-Encoding')
  if (result.etag) {
    res.setHeader('ETag', result.etag)
    if (req.fresh) return res.status(304).end()
  }

  let body_buffer = result.body_buffer
  if (result.content_encoding === 'gzip') {
    if (req.acceptsEncodings('gzip', 'identity') === 'gzip') {
      res.setHeader('Content-Encoding', 'gzip')
    } else {
      body_buffer = await gunzip(body_buffer)
    }
  }
  res.setHeader('Content-Length', body_buffer.length)
  res.end(body_buffer)
}

// Parses a result's body, for routes that decorate nanodb data.
export async function read_nanodb_json(result) {
  const body_buffer =
    result.content_encoding === 'gzip'
      ? await gunzip(result.body_buffer)
      : result.body_buffer
  return JSON.parse(body_buffer.toString('utf8'))
}

// Routes that decorate nanodb data still report the upstream part.
export { set_nanodb_server_timing }

const default_cache = create_nanodb_response_cache({
  base_url: () => config.nanodbAPI
})

export const fetch_nanodb_response = default_cache.fetch_nanodb_response
export const keep_nanodb_cache_warm = default_cache.keep_warm
