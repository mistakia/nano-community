import express from 'express'

import config from '#config'
import select_public_network_events from '#libs-server/network-events/select-public-network-events.mjs'
import load_alias_by_account from '#libs-server/network-events/load-alias-by-account.mjs'

import {
  NETWORK_EVENT_SEVERITIES,
  PUBLIC_NETWORK_EVENT_TYPES
} from '#common/network-event-types.mjs'
import {
  format_network_event_title,
  format_network_event_evidence_lines,
  format_network_event_representative_name
} from '#common/format-network-event-title.mjs'

const router = express.Router()

const FEED_LIMIT = 50
const CACHE_SECONDS = 60
const ACCOUNT_RE = /^nano_[13][13456789abcdefghijkmnopqrstuwxyz]{59}$/
const FEED_TITLE = 'Nano network events'
const FEED_ID = 'urn:nano-community:network-events'
const ATOM_CONTENT_TYPE = 'application/atom+xml; charset=utf-8'
const JSON_FEED_CONTENT_TYPE = 'application/feed+json; charset=utf-8'

const get_site_url = () =>
  config.network_event_delivery?.site_url || 'https://nano.community'

const XML_ESCAPES = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&apos;'
}

// XML 1.0 forbids most control characters even escaped, so drop them first.
const xml_text = (value) =>
  String(value)
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
    .replace(/[&<>"']/g, (character) => XML_ESCAPES[character])

const to_rfc3339 = (epoch_seconds) =>
  new Date(epoch_seconds * 1000).toISOString().replace('.000Z', 'Z')

const item_id = ({ network_event_id }) =>
  `urn:nano-community:network-event:${network_event_id}`

// "Nano Charts — Offline began", so a feed reader's list names the
// representative. A network-wide event keeps the bare title.
const item_title = ({ network_event, alias_by_account }) => {
  const title = format_network_event_title(network_event)
  const name = format_network_event_representative_name({
    representative_account: network_event.representative_account,
    alias: alias_by_account[network_event.representative_account?.trim()]
  })
  return name ? `${name} — ${title}` : title
}

const item_text = (network_event) =>
  [
    ...(network_event.representative_account
      ? [`representative_account: ${network_event.representative_account}`]
      : []),
    ...format_network_event_evidence_lines(network_event)
  ].join('\n')

const render_atom = ({
  network_events,
  alias_by_account,
  self_url,
  site_url
}) => {
  const updated = network_events.length
    ? to_rfc3339(network_events[0].observed_at)
    : new Date().toISOString().replace(/\.\d+Z$/, 'Z')
  const page_url = xml_text(`${site_url}/network-events`)
  const entries = network_events.map(
    (network_event) => `  <entry>
    <id>${xml_text(item_id(network_event))}</id>
    <title>${xml_text(item_title({ network_event, alias_by_account }))}</title>
    <link rel="alternate" href="${page_url}"/>
    <updated>${to_rfc3339(network_event.observed_at)}</updated>
    <category term="${xml_text(network_event.network_event_type)}"/>
    <summary type="text">${xml_text(item_text(network_event))}</summary>
  </entry>`
  )
  return `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <id>${FEED_ID}</id>
  <title>${FEED_TITLE}</title>
  <updated>${updated}</updated>
  <author><name>nano.community</name></author>
  <link rel="self" type="application/atom+xml" href="${xml_text(self_url)}"/>
  <link rel="alternate" href="${page_url}"/>
${entries.join('\n')}${entries.length ? '\n' : ''}</feed>
`
}

const render_json_feed = ({
  network_events,
  alias_by_account,
  self_url,
  site_url
}) => ({
  version: 'https://jsonfeed.org/version/1.1',
  title: FEED_TITLE,
  home_page_url: `${site_url}/network-events`,
  feed_url: self_url,
  items: network_events.map((network_event) => ({
    id: item_id(network_event),
    url: `${site_url}/network-events`,
    title: item_title({ network_event, alias_by_account }),
    content_text: item_text(network_event),
    date_published: to_rfc3339(network_event.observed_at),
    date_modified: to_rfc3339(network_event.observed_at),
    tags: [network_event.network_event_type, network_event.severity].filter(
      Boolean
    )
  }))
})

const handle_feed = (format) => async (req, res) => {
  const { logger, cache, db } = req.app.locals
  try {
    const { network_event_type, representative_account, severity } = req.query

    if (
      network_event_type !== undefined &&
      !PUBLIC_NETWORK_EVENT_TYPES.includes(network_event_type)
    ) {
      return res.status(400).send({ error: 'invalid network_event_type' })
    }
    if (
      representative_account !== undefined &&
      (typeof representative_account !== 'string' ||
        !ACCOUNT_RE.test(representative_account))
    ) {
      return res.status(400).send({ error: 'invalid representative_account' })
    }
    if (
      severity !== undefined &&
      !NETWORK_EVENT_SEVERITIES.includes(severity)
    ) {
      return res.status(400).send({ error: 'invalid severity' })
    }

    const filters = new URLSearchParams()
    if (network_event_type) {
      filters.set('network_event_type', network_event_type)
    }
    if (representative_account) {
      filters.set('representative_account', representative_account)
    }
    if (severity) filters.set('severity', severity)
    const query_string = filters.toString()

    const site_url = get_site_url()
    const self_url = `${site_url}/api/network/events-feed.${format}${
      query_string ? `?${query_string}` : ''
    }`

    const cache_key = `/api/network/events-feed.${format}/${query_string}`
    let body = cache.get(cache_key)
    if (!body) {
      const query = select_public_network_events(db)
        .orderBy('network_events.network_event_sequence', 'desc')
        .limit(FEED_LIMIT)
      if (network_event_type) {
        query.where('network_events.network_event_type', network_event_type)
      }
      if (representative_account) {
        query.where(
          'network_events.representative_account',
          representative_account
        )
      }
      if (severity) query.where('network_events.severity', severity)

      const network_events = await query
      const alias_by_account = await load_alias_by_account({
        db,
        network_events
      })
      body =
        format === 'atom'
          ? render_atom({
              network_events,
              alias_by_account,
              self_url,
              site_url
            })
          : JSON.stringify(
              render_json_feed({
                network_events,
                alias_by_account,
                self_url,
                site_url
              })
            )
      cache.set(cache_key, body, CACHE_SECONDS)
    }

    res
      .status(200)
      .type(format === 'atom' ? ATOM_CONTENT_TYPE : JSON_FEED_CONTENT_TYPE)
      .send(body)
  } catch (error) {
    logger(error)
    res.status(500).send({ error: 'internal error' })
  }
}

router.get('/events-feed.atom', handle_feed('atom'))
router.get('/events-feed.json', handle_feed('json'))

export default router
