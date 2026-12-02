// Human titles and evidence lines for a network event, shared by the
// /network-events page, alert emails and the feeds so each names an event the
// same way. Shared by the client and the server, so it must stay free of
// node-only imports.

import { get_network_event_type } from './network-event-types.mjs'

const PHASE_SUFFIXES = {
  began: 'began',
  ended: 'ended',
  occurred: ''
}

// Evidence times are Unix seconds, or milliseconds when the name ends in _ms.
const SECONDS_TIME_FIELDS = new Set(['observing_since'])

// "Offline began", "Offline ended", "Block fork". An unknown type falls back
// to its raw name, so a newer type still reads.
export const format_network_event_title = ({
  network_event_type,
  network_event_phase
}) => {
  const event_type = get_network_event_type(network_event_type)
  const label = event_type ? event_type.label : network_event_type
  const suffix = PHASE_SUFFIXES[network_event_phase] ?? network_event_phase
  return suffix ? `${label} ${suffix}` : label
}

// The representative an event is about, as an alert subject or feed title
// names it: its alias, else a shortened account. Null for a network-wide
// event.
export const format_network_event_representative_name = ({
  representative_account,
  alias
}) => {
  const account = representative_account?.trim()
  if (!account) return null
  return alias || `${account.slice(0, 11)}…${account.slice(-6)}`
}

const format_utc = (milliseconds) =>
  `${new Date(milliseconds).toISOString().slice(0, 19).replace('T', ' ')} UTC`

const format_evidence_value = ({ field, value }) => {
  if (value === null || value === undefined) return 'none'
  if (typeof value === 'number') {
    if (field.endsWith('_at_ms')) return format_utc(value)
    if (field.endsWith('_at') || SECONDS_TIME_FIELDS.has(field)) {
      return format_utc(value * 1000)
    }
    return String(value)
  }
  if (Array.isArray(value)) {
    return value.every((item) => typeof item !== 'object' || item === null)
      ? value.join(', ')
      : JSON.stringify(value)
  }
  if (typeof value === 'object') return JSON.stringify(value)
  return String(value)
}

// One "field: value" line per evidence field, in registry order, then any
// field the registry does not name. first_observation is left to the title's
// caller, which says it in words.
export const format_network_event_evidence_lines = ({
  network_event_type,
  evidence = {}
}) => {
  const known_fields = Object.keys(
    get_network_event_type(network_event_type)?.evidence_fields ?? {}
  )
  const fields = [
    ...known_fields.filter((field) => field in evidence),
    ...Object.keys(evidence).filter((field) => !known_fields.includes(field))
  ].filter((field) => field !== 'first_observation')
  return fields.map(
    (field) =>
      `${field}: ${format_evidence_value({ field, value: evidence[field] })}`
  )
}
