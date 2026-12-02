/* global describe it */
import chai from 'chai'
import fs from 'fs/promises'
import path, { dirname } from 'path'
import { fileURLToPath } from 'url'

import {
  NETWORK_EVENT_TYPES,
  NETWORK_EVENT_KINDS,
  REPRESENTATIVE_NOT_VOTING_MINUTES,
  REPRESENTATIVE_OFFLINE_CONFIRMATION_SAMPLE_COUNT,
  BLOCK_FORK_INDEX_RETENTION_MINUTES,
  PEER_SIGNATURE_INVALID_WINDOW_MINUTES,
  NETWORK_OBSERVER_MINIMUM_PEER_COUNT,
  NETWORK_EVENT_SEVERITIES,
  NETWORK_EVENT_TYPE_GROUPS,
  PUBLIC_NETWORK_EVENT_TYPES,
  is_valid_network_event_phase,
  resolve_network_event_severity
} from '#common/network-event-types.mjs'
import {
  get_representative_uptime_share,
  is_representative_low_uptime,
  is_representative_cemented_behind
} from '#common/representative-alert-rules.mjs'
import {
  format_network_event_title,
  format_network_event_evidence_lines
} from '#common/format-network-event-title.mjs'

const expect = chai.expect
const __dirname = dirname(fileURLToPath(import.meta.url))

describe('network event types registry', () => {
  it('gives every type a label, kind, severity, public flag and identity keys', () => {
    for (const [network_event_type, event_type] of Object.entries(
      NETWORK_EVENT_TYPES
    )) {
      expect(event_type.label, network_event_type).to.be.a('string')
      expect(event_type.label.length, network_event_type).to.be.above(0)
      expect(Object.values(NETWORK_EVENT_KINDS)).to.include(event_type.kind)
      expect(NETWORK_EVENT_SEVERITIES).to.include(event_type.severity)
      expect(event_type.public, network_event_type).to.be.a('boolean')
      expect(event_type.network_event_id_keys, network_event_type).to.be.an(
        'array'
      )
      expect(
        event_type.network_event_id_keys.length,
        network_event_type
      ).to.be.above(0)
    }
  })

  it('gives every type a group and a meaning for each evidence field', () => {
    for (const [network_event_type, event_type] of Object.entries(
      NETWORK_EVENT_TYPES
    )) {
      expect(Object.keys(NETWORK_EVENT_TYPE_GROUPS)).to.include(
        event_type.network_event_type_group
      )
      const fields = Object.entries(event_type.evidence_fields)
      expect(fields.length, network_event_type).to.be.above(0)
      for (const [field, meaning] of fields) {
        expect(field, network_event_type).to.match(/^[a-z_]+$/)
        expect(meaning, `${network_event_type}.${field}`).to.match(/^\S.*\.$/)
        expect(meaning, `${network_event_type}.${field}`).to.not.include('\n')
      }
    }
  })

  it('groups network-wide only the types that carry no representative', () => {
    for (const network_event_type of [
      'block_fork_detected',
      'node_hosts_multiple_representatives',
      'peer_signature_invalid'
    ]) {
      expect(
        NETWORK_EVENT_TYPES[network_event_type].network_event_type_group
      ).to.equal('network_wide')
      expect(
        NETWORK_EVENT_TYPES[network_event_type].network_event_id_keys
      ).to.not.include('representative_account')
    }
  })

  it('accepts only began and ended for conditions and occurred for occurrences', () => {
    for (const [network_event_type, event_type] of Object.entries(
      NETWORK_EVENT_TYPES
    )) {
      const accepted = ['began', 'ended', 'occurred', 'bogus'].filter(
        (network_event_phase) =>
          is_valid_network_event_phase({
            network_event_type,
            network_event_phase
          })
      )
      expect(accepted, network_event_type).to.deep.equal(
        event_type.kind === 'condition' ? ['began', 'ended'] : ['occurred']
      )
    }
    expect(
      is_valid_network_event_phase({
        network_event_type: 'not_a_type',
        network_event_phase: 'began'
      })
    ).to.equal(false)
  })

  it('keeps operator-only types out of the public list', () => {
    expect(PUBLIC_NETWORK_EVENT_TYPES).to.not.include(
      'representative_rpc_control_enabled'
    )
    expect(PUBLIC_NETWORK_EVENT_TYPES).to.include(
      'representative_cemented_behind'
    )
  })

  it('registers the network observer types', () => {
    expect(NETWORK_EVENT_TYPES.representative_not_voting.kind).to.equal(
      'condition'
    )
    expect(
      NETWORK_EVENT_TYPES.node_hosts_multiple_representatives.kind
    ).to.equal('condition')
    expect(NETWORK_EVENT_TYPES.block_fork_detected.kind).to.equal('occurrence')
    expect(NETWORK_EVENT_TYPES.representative_votes_conflicting.kind).to.equal(
      'occurrence'
    )
    expect(NETWORK_EVENT_TYPES.peer_signature_invalid.kind).to.equal(
      'occurrence'
    )
    expect(PUBLIC_NETWORK_EVENT_TYPES).to.include('representative_not_voting')
    expect(PUBLIC_NETWORK_EVENT_TYPES).to.not.include('peer_signature_invalid')
    expect(REPRESENTATIVE_NOT_VOTING_MINUTES).to.equal(5)
    expect(BLOCK_FORK_INDEX_RETENTION_MINUTES).to.equal(60)
    expect(PEER_SIGNATURE_INVALID_WINDOW_MINUTES).to.equal(60)
    expect(NETWORK_OBSERVER_MINIMUM_PEER_COUNT).to.equal(20)
  })

  it('registers the public offline condition', () => {
    const event_type = NETWORK_EVENT_TYPES.representative_offline
    expect(event_type.kind).to.equal('condition')
    expect(event_type.severity).to.equal('warning')
    expect(PUBLIC_NETWORK_EVENT_TYPES).to.include('representative_offline')
    expect(event_type.network_event_id_keys).to.deep.equal([
      'representative_account',
      'began_at'
    ])
    expect(REPRESENTATIVE_OFFLINE_CONFIRMATION_SAMPLE_COUNT).to.equal(2)
  })

  it('resolves severity from the registry unless one is given', () => {
    expect(
      resolve_network_event_severity({
        network_event_type: 'representative_rpc_control_enabled'
      })
    ).to.equal('critical')
    expect(
      resolve_network_event_severity({
        network_event_type: 'representative_node_changed',
        severity: 'warning'
      })
    ).to.equal('warning')
  })
})

describe('representative alert rules', () => {
  it('computes the low-uptime share from counts', () => {
    expect(
      get_representative_uptime_share({ online_count: 2, total_count: 4 })
    ).to.equal(0.5)
    expect(
      is_representative_low_uptime({ online_count: 2, total_count: 4 })
    ).to.equal(true)
    expect(
      is_representative_low_uptime({ online_count: 3, total_count: 4 })
    ).to.equal(false)
    expect(
      is_representative_low_uptime({ online_count: 0, total_count: 0 })
    ).to.equal(false)
  })

  it('flags cemented behind above the threshold only', () => {
    expect(is_representative_cemented_behind(1001)).to.equal(true)
    expect(is_representative_cemented_behind(1000)).to.equal(false)
  })

  it('keeps the shared files free of node-only imports', async () => {
    for (const file of [
      'network-event-types.mjs',
      'representative-alert-rules.mjs',
      'format-network-event-title.mjs'
    ]) {
      const source = await fs.readFile(
        path.resolve(__dirname, '../common', file),
        'utf8'
      )
      expect(source, file).to.not.match(/from 'node:|require\(/)
    }
  })
})

describe('network event titles', () => {
  it('names each phase after the type label', () => {
    expect(
      format_network_event_title({
        network_event_type: 'representative_offline',
        network_event_phase: 'began'
      })
    ).to.equal('Offline began')
    expect(
      format_network_event_title({
        network_event_type: 'representative_offline',
        network_event_phase: 'ended'
      })
    ).to.equal('Offline ended')
    expect(
      format_network_event_title({
        network_event_type: 'block_fork_detected',
        network_event_phase: 'occurred'
      })
    ).to.equal('Block fork')
  })

  it('falls back to the raw name for an unknown type', () => {
    expect(
      format_network_event_title({
        network_event_type: 'some_future_type',
        network_event_phase: 'began'
      })
    ).to.equal('some_future_type began')
  })

  it('writes evidence lines in registry order with readable times', () => {
    expect(
      format_network_event_evidence_lines({
        network_event_type: 'representative_not_voting',
        evidence: {
          threshold_minutes: 5,
          last_vote_at: null,
          began_at: 1764370800,
          first_observation: true,
          extra_field: ['a', 'b']
        }
      })
    ).to.deep.equal([
      'began_at: 2025-11-28 23:00:00 UTC',
      'last_vote_at: none',
      'threshold_minutes: 5',
      'extra_field: a, b'
    ])
    expect(
      format_network_event_evidence_lines({
        network_event_type: 'block_fork_detected',
        evidence: { received_at_ms: 1764370800123, is_epoch: false }
      })
    ).to.deep.equal([
      'is_epoch: false',
      'received_at_ms: 2025-11-28 23:00:00 UTC'
    ])
  })
})
