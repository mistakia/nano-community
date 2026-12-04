import { slowDown } from 'express-slow-down'

import visitor_address from '#api/visitor-address.mjs'

const NETWORK_READ_WINDOW_SECONDS = 10 * 60
const NETWORK_READ_DELAY_AFTER = 120

// Slows a heavy reader of the public network routes without refusing it:
// past 120 reads in 10 minutes per visitor, each read waits 500 ms more than
// the last, up to 20 s. The RateLimit headers tell a builder how close they
// are; `remaining` counts reads left before slowing, not before refusal.
//
// Requests without cf-connecting-ip come from the host itself (every
// tunneled request carries it), and all of them share the loopback address,
// so they are not counted.
export function create_network_read_limiter({ skip_in_test }) {
  const limiter = slowDown({
    keyGenerator: visitor_address,
    skip: (req) =>
      (skip_in_test && process.env.NODE_ENV === 'test') ||
      !req.headers['cf-connecting-ip'],
    windowMs: NETWORK_READ_WINDOW_SECONDS * 1000,
    delayAfter: NETWORK_READ_DELAY_AFTER,
    delayMs: (hits, req) => (hits - req.slowDown.limit) * 500,
    maxDelayMs: 20000
  })

  const set_rate_limit_headers = (req, res, next) => {
    const state = req.slowDown
    if (!state) return next()

    const reset_seconds = state.resetTime
      ? Math.max(0, Math.ceil((state.resetTime.getTime() - Date.now()) / 1000))
      : NETWORK_READ_WINDOW_SECONDS
    res.set(
      'RateLimit-Policy',
      `${state.limit};w=${NETWORK_READ_WINDOW_SECONDS}`
    )
    res.set(
      'RateLimit',
      `limit=${state.limit}, remaining=${state.remaining}, reset=${reset_seconds}`
    )
    next()
  }

  return [limiter, set_rate_limit_headers]
}
