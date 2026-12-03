/* global window, document, navigator */
import React, { useEffect, useRef, useState } from 'react'
import PropTypes from 'prop-types'

import { turnstile_site_key } from '@core/network-event-subscriptions'

const TURNSTILE_SCRIPT_URL =
  'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit'

let turnstile_script_promise = null

// Cloudflare's hosted script, loaded only by the pages that render this
// widget, once per page load.
const load_turnstile = () => {
  if (window.turnstile) return Promise.resolve(window.turnstile)
  if (!turnstile_script_promise) {
    turnstile_script_promise = new Promise((resolve, reject) => {
      const script = document.createElement('script')
      script.src = TURNSTILE_SCRIPT_URL
      script.async = true
      script.onload = () => resolve(window.turnstile)
      script.onerror = () => {
        turnstile_script_promise = null
        reject(new Error('Turnstile failed to load'))
      }
      document.head.appendChild(script)
    })
  }
  return turnstile_script_promise
}

// The human check. on_token receives a token, or null when it expires or is
// reset. A token is single use, so the parent bumps reset_key after each
// request that spent one.
export default function Turnstile({ on_token, reset_key }) {
  const container_ref = useRef(null)
  const widget_id_ref = useRef(null)
  const on_token_ref = useRef(on_token)
  const [load_error, set_load_error] = useState(false)
  on_token_ref.current = on_token

  useEffect(() => {
    // The react-snap prerender must not bake a widget into the static page.
    if (/reactsnap/i.test(navigator.userAgent || '')) return undefined
    let is_cancelled = false
    load_turnstile()
      .then((turnstile) => {
        if (is_cancelled || !container_ref.current) return
        widget_id_ref.current = turnstile.render(container_ref.current, {
          sitekey: turnstile_site_key,
          callback: (token) => on_token_ref.current(token),
          'expired-callback': () => on_token_ref.current(null),
          'error-callback': () => on_token_ref.current(null)
        })
      })
      .catch(() => set_load_error(true))
    return () => {
      is_cancelled = true
      if (widget_id_ref.current !== null && window.turnstile) {
        window.turnstile.remove(widget_id_ref.current)
      }
      widget_id_ref.current = null
    }
  }, [])

  useEffect(() => {
    if (!reset_key || widget_id_ref.current === null || !window.turnstile)
      return
    window.turnstile.reset(widget_id_ref.current)
    on_token_ref.current(null)
  }, [reset_key])

  return (
    <div className='event-subscription__turnstile'>
      <div ref={container_ref} />
      {load_error && (
        <div className='event-subscription__error' role='alert'>
          The human check could not load. Reload the page to try again.
        </div>
      )}
    </div>
  )
}

Turnstile.propTypes = {
  on_token: PropTypes.func.isRequired,
  reset_key: PropTypes.number
}
