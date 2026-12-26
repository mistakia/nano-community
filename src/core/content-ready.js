/* global window, document, performance, MutationObserver */

// When the landing page's content is ready: the first moment, measured from
// navigation start, after which the page column has rendered and holds no
// loading placeholder for SETTLE_MS. Ported from base's
// client/core/content-ready.js with its selectors and constants unchanged, so
// both sites report the same thing (user:text/analytics/product-analytics.md).
//
// The page column is the `page-content-container` wrapper around the routes
// (src/views/components/app/app.js). Every loading state inside it carries
// `skeleton-block` while a request it waits on is in flight, and never for an
// empty or failed result or inside a collapsed section. A loading state
// without the marker reads as ready too early; an empty state with it holds
// the page at the cap. The menu and notifications sit outside the column.
//
// Reported once per page load, for the landing view only. The readyState gate
// keeps a prerendered page, or the 404.html shell before its route chunk
// renders a placeholder, from reading ready before the app can show its data.

const PAGE_COLUMN_SELECTOR = '.page-content-container'
const SKELETON_SELECTOR = '.skeleton-block'
// A page that drops its placeholders for a frame before its next read starts
// would otherwise read as ready at that frame.
const SETTLE_MS = 1000
// A page still loading at this point reports this, so a stuck page is seen.
export const CONTENT_READY_MAX_MS = 60000

export const is_page_content_ready = (page_column) =>
  Boolean(
    page_column &&
    page_column.childElementCount > 0 &&
    !page_column.querySelector(SKELETON_SELECTOR)
  )

// Watch the landing page until its content is ready, then call
// on_ready(milliseconds_since_navigation_start) once. A tab hidden before then
// reports nothing, since a background tab's timing is not a visitor's wait.
export const watch_landing_content_ready = ({ on_ready }) => {
  if (typeof MutationObserver === 'undefined' || !document.body) return
  let ready_since = null
  let settle_timer = null
  let finished = false

  const finish = (milliseconds) => {
    if (finished) return
    finished = true
    observer.disconnect()
    clearTimeout(settle_timer)
    clearTimeout(cap_timer)
    document.removeEventListener('visibilitychange', on_visibility)
    window.removeEventListener('load', check)
    if (milliseconds != null) on_ready(Math.round(milliseconds))
  }

  const check = () => {
    if (finished) return
    const ready =
      document.readyState === 'complete' &&
      is_page_content_ready(document.querySelector(PAGE_COLUMN_SELECTOR))
    if (!ready) {
      ready_since = null
      clearTimeout(settle_timer)
      return
    }
    if (ready_since != null) return
    ready_since = performance.now()
    settle_timer = setTimeout(() => finish(ready_since), SETTLE_MS)
  }

  const on_visibility = () => {
    if (document.visibilityState === 'hidden') finish(null)
  }

  const observer = new MutationObserver(check)
  observer.observe(document.body, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['class']
  })
  const cap_timer = setTimeout(
    () => finish(CONTENT_READY_MAX_MS),
    Math.max(CONTENT_READY_MAX_MS - performance.now(), 0)
  )
  document.addEventListener('visibilitychange', on_visibility)
  window.addEventListener('load', check)
  if (document.visibilityState === 'hidden') finish(null)
  else check()
}
