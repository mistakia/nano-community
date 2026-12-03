import { useSyncExternalStore } from 'react'

// The colour theme. A reader's preference is `system`, `light` or `dark`, and
// the scheme it resolves to is written as `data-theme` on <html>, which the
// site's palette (src/styles/theme.styl) is keyed to. The pre-paint script in
// index.html reads the same storage key, so a reload never flashes.

export const COLOR_THEME_STORAGE_KEY = 'color-theme'
export const COLOR_THEME_PREFERENCES = ['system', 'light', 'dark']

const DARK_QUERY = '(prefers-color-scheme: dark)'
const listeners = new Set()

const read_preference = () => {
  try {
    const stored = window.localStorage.getItem(COLOR_THEME_STORAGE_KEY)
    return COLOR_THEME_PREFERENCES.includes(stored) ? stored : 'system'
  } catch (error) {
    return 'system'
  }
}

const resolve_scheme = (preference) => {
  if (preference !== 'system') return preference
  return window.matchMedia(DARK_QUERY).matches ? 'dark' : 'light'
}

let state = null

const current_state = () => {
  if (!state) {
    const preference = read_preference()
    state = { preference, scheme: resolve_scheme(preference) }
  }
  return state
}

const publish = (preference) => {
  state = { preference, scheme: resolve_scheme(preference) }
  document.documentElement.setAttribute('data-theme', state.scheme)
  listeners.forEach((listener) => listener())
}

const subscribe = (listener) => {
  listeners.add(listener)
  const media = window.matchMedia(DARK_QUERY)
  const on_system_change = () => {
    if (current_state().preference === 'system') publish('system')
  }
  media.addEventListener('change', on_system_change)
  return () => {
    listeners.delete(listener)
    media.removeEventListener('change', on_system_change)
  }
}

export function set_color_theme_preference(preference) {
  try {
    window.localStorage.setItem(COLOR_THEME_STORAGE_KEY, preference)
  } catch (error) {
    // Storage can be unavailable (private mode); the choice still applies
    // for this page view.
  }
  publish(preference)
}

// The reader's preference and the scheme it resolves to. Every caller renders
// again when either changes.
export function use_color_theme() {
  const snapshot = useSyncExternalStore(subscribe, current_state)
  return {
    preference: snapshot.preference,
    scheme: snapshot.scheme,
    set_preference: set_color_theme_preference
  }
}
