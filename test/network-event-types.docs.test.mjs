/* global describe it before */
import chai from 'chai'
import fs from 'fs/promises'
import path, { dirname } from 'path'
import { fileURLToPath } from 'url'

import {
  NETWORK_EVENT_TYPES,
  PUBLIC_NETWORK_EVENT_TYPES
} from '#common/network-event-types.mjs'

const expect = chai.expect
const __dirname = dirname(fileURLToPath(import.meta.url))
const DOCS_PATH = path.resolve(
  __dirname,
  '../docs/getting-started-devs/network-events-api.md'
)

// The lines between a "## <title>" heading and the next "## " heading.
const read_section = ({ lines, title }) => {
  const start = lines.indexOf(`## ${title}`)
  if (start === -1) throw new Error(`docs have no "## ${title}" section`)
  const end = lines.findIndex(
    (line, index) => index > start && line.startsWith('## ')
  )
  return lines.slice(start + 1, end === -1 ? undefined : end)
}

// | `type` | kind | severity | meaning |
const parse_public_type_table = (lines) =>
  read_section({ lines, title: 'Public Event Types' })
    .map((line) => line.match(/^\|\s*`([a-z_]+)`\s*\|([^|]*)\|([^|]*)\|/))
    .filter(Boolean)
    .map(([, network_event_type, kind, severity]) => ({
      network_event_type,
      kind: kind.trim(),
      severity: severity.trim()
    }))

// ### `type` followed by "- `field`: meaning" lines.
const parse_evidence_fields = (lines) => {
  const evidence_fields_by_type = {}
  let current = null
  for (const line of read_section({ lines, title: 'Evidence Fields' })) {
    const heading = line.match(/^### `([a-z_]+)`$/)
    if (heading) {
      current = {}
      evidence_fields_by_type[heading[1]] = current
      continue
    }
    const field = line.match(/^- `([a-z_]+)`: (.+)$/)
    if (field && current) current[field[1]] = field[2]
  }
  return evidence_fields_by_type
}

describe('network events docs match the registry', () => {
  let lines

  before(async () => {
    lines = (await fs.readFile(DOCS_PATH, 'utf8')).split('\n')
  })

  it('lists exactly the public types in the type table', () => {
    const table_types = parse_public_type_table(lines).map(
      (row) => row.network_event_type
    )
    expect(table_types).to.have.members(PUBLIC_NETWORK_EVENT_TYPES)
    expect(table_types).to.have.lengthOf(PUBLIC_NETWORK_EVENT_TYPES.length)
  })

  it('gives each table row the registry kind and severity', () => {
    for (const row of parse_public_type_table(lines)) {
      const event_type = NETWORK_EVENT_TYPES[row.network_event_type]
      expect(row.kind, row.network_event_type).to.equal(event_type.kind)
      expect(row.severity.split(',')[0], row.network_event_type).to.equal(
        event_type.severity
      )
    }
  })

  it('lists every public type evidence field with its registry meaning', () => {
    const evidence_fields_by_type = parse_evidence_fields(lines)
    expect(Object.keys(evidence_fields_by_type)).to.have.members(
      PUBLIC_NETWORK_EVENT_TYPES
    )
    for (const network_event_type of PUBLIC_NETWORK_EVENT_TYPES) {
      expect(
        evidence_fields_by_type[network_event_type],
        network_event_type
      ).to.deep.equal(NETWORK_EVENT_TYPES[network_event_type].evidence_fields)
    }
  })

  it('never names an operator-only type', () => {
    const source = lines.join('\n')
    for (const [network_event_type, event_type] of Object.entries(
      NETWORK_EVENT_TYPES
    )) {
      if (event_type.public) continue
      expect(source, network_event_type).to.not.include(network_event_type)
    }
  })
})
