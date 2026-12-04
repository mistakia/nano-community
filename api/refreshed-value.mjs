import debug from 'debug'

const default_logger = debug('api:refreshed-value')

// A value every visitor shares, loaded on a timer rather than on a visitor's
// request, and held as-is: callers get the held object, never a clone, so
// they must treat it as read-only. (The shared NodeCache deep-clones on every
// read, which cost about 200 ms per representatives request.)
//
// get() answers the held value while it is younger than max_age_seconds,
// else waits on a load and rejects if that load fails. A failed timer refresh
// keeps the previous value until it ages out, so an outage still surfaces as
// an error once the value is max_age_seconds old. One load runs at a time.
export function create_refreshed_value({
  name,
  load,
  refresh_seconds,
  max_age_seconds,
  logger = default_logger,
  now = Date.now
}) {
  let held = null
  let load_in_flight = null

  const refresh = () => {
    if (load_in_flight) return load_in_flight
    const loading = Promise.resolve()
      .then(load)
      .then((value) => {
        held = { value, loaded_at: now() }
        return value
      })
    load_in_flight = loading.finally(() => {
      load_in_flight = null
    })
    return load_in_flight
  }

  const is_fresh = () =>
    held !== null && now() - held.loaded_at < max_age_seconds * 1000

  // The held value if it is within max_age_seconds, else undefined; never
  // loads. For callers that can do without the value.
  const peek = () => (is_fresh() ? held.value : undefined)

  const get = async () => (is_fresh() ? held.value : refresh())

  // Loads now and every refresh_seconds after; returns a stop function.
  const start = () => {
    const tick = () =>
      refresh().catch((error) =>
        logger(`refresh of ${name} failed: ${error.message}`)
      )
    tick()
    const timer = setInterval(tick, refresh_seconds * 1000)
    timer.unref()
    return () => clearInterval(timer)
  }

  return { get, peek, refresh, start }
}
