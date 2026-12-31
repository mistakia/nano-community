// Registry of network event types served by /api/network/events and written
// by the detectors. Shared by the client and the server, so it must stay free
// of node-only imports. Each type is added by the task that produces it, so
// the registry never holds a type nothing can emit.

// A telemetry field is settled when one value holds in every snapshot of this
// window. A field that alternates or changes inside it emits nothing.
export const REPRESENTATIVE_TELEMETRY_SETTLE_MINUTES = 60

// A representative is behind when its cemented_behind exceeds this. Shared
// with the Alerts tab through common/representative-alert-rules.mjs.
export const REPRESENTATIVE_CEMENTED_BEHIND_BLOCKS = 1000

// A representative is offline once this many consecutive uptime samples
// (5 minutes apart) show it offline, so a single missed sample emits nothing.
export const REPRESENTATIVE_OFFLINE_CONFIRMATION_SAMPLE_COUNT = 2

// Network observer thresholds. A principal representative whose last vote is
// older than this is not voting.
export const REPRESENTATIVE_NOT_VOTING_MINUTES = 5

// How long the fork index keeps a published block's root.
export const BLOCK_FORK_INDEX_RETENTION_MINUTES = 60

// Invalid signatures from one peer are grouped into one event per window.
export const PEER_SIGNATURE_INVALID_WINDOW_MINUTES = 60

// Below this many handshaken peers the observer is degraded.
export const NETWORK_OBSERVER_MINIMUM_PEER_COUNT = 20

export const NETWORK_EVENT_KINDS = {
  condition: 'condition',
  occurrence: 'occurrence'
}

export const NETWORK_EVENT_PHASES = {
  began: 'began',
  ended: 'ended',
  occurred: 'occurred'
}

export const NETWORK_EVENT_SEVERITIES = ['info', 'warning', 'critical']

// A representative account as events, filters and subscriptions name it: the
// nano_ form only.
export const REPRESENTATIVE_ACCOUNT_RE =
  /^nano_[13][13456789abcdefghijkmnopqrstuwxyz]{59}$/

const PHASES_BY_KIND = {
  [NETWORK_EVENT_KINDS.condition]: [
    NETWORK_EVENT_PHASES.began,
    NETWORK_EVENT_PHASES.ended
  ],
  [NETWORK_EVENT_KINDS.occurrence]: [NETWORK_EVENT_PHASES.occurred]
}

// The groups the subscription form lists types under. A network-wide type is
// not tied to one representative.
export const NETWORK_EVENT_TYPE_GROUPS = {
  representative_health: 'Representative health',
  representative_changes: 'Representative changes',
  network_wide: 'Network-wide'
}

// evidence_fields maps each field a type may write to its evidence to a
// one-line meaning, published in docs/getting-started-devs/network-events-api.md
// (a spec keeps the two equal). Times are Unix seconds unless a name ends in
// _ms. A field marked "Ended rows only" appears only on a condition's ended row.
const BEGAN_AT_FIELD = {
  began_at: 'When the condition began.'
}
const FIRST_OBSERVATION_FIELD = {
  first_observation:
    'True when the condition already held as monitoring of the type started. Not news, so skip it when alerting.'
}
const TELEMETRY_WINDOW_FIELDS = {
  window_start: 'Start of the telemetry window the detector judged.',
  window_end: 'End of that window.',
  snapshot_count: 'Telemetry snapshots in the window.'
}

// network_event_id_keys name the subject fields that make up an event's
// identity. A key is read from the event's columns first, then its evidence.
// An ended event reuses its began keys, so each pair is linked.
export const NETWORK_EVENT_TYPES = {
  representative_multiple_peer_addresses: {
    label: 'Multiple peer addresses',
    kind: NETWORK_EVENT_KINDS.condition,
    severity: 'info',
    public: true,
    network_event_type_group: 'representative_changes',
    network_event_id_keys: ['representative_account', 'began_at'],
    evidence_fields: {
      ...BEGAN_AT_FIELD,
      ...TELEMETRY_WINDOW_FIELDS,
      peer_addresses: 'Addresses the representative was seen at in the window.',
      node_ids: 'Node ids the representative was seen on in the window.',
      ...FIRST_OBSERVATION_FIELD
    }
  },
  representative_peer_address_changed: {
    label: 'Peer address changed',
    kind: NETWORK_EVENT_KINDS.occurrence,
    severity: 'info',
    public: true,
    network_event_type_group: 'representative_changes',
    network_event_id_keys: [
      'representative_account',
      'peer_address',
      'observed_at'
    ],
    evidence_fields: {
      ...TELEMETRY_WINDOW_FIELDS,
      previous_peer_address: 'The address the representative moved from.'
    }
  },
  representative_node_changed: {
    label: 'Node changed',
    kind: NETWORK_EVENT_KINDS.occurrence,
    severity: 'info',
    public: true,
    network_event_type_group: 'representative_changes',
    network_event_id_keys: ['representative_account', 'node_id', 'observed_at'],
    evidence_fields: {
      ...TELEMETRY_WINDOW_FIELDS,
      previous_node_id: 'The node id the representative moved from.'
    }
  },
  representative_version_outdated: {
    label: 'Outdated node version',
    kind: NETWORK_EVENT_KINDS.condition,
    severity: 'warning',
    public: true,
    network_event_type_group: 'representative_health',
    network_event_id_keys: [
      'representative_account',
      'maker',
      'major_version',
      'began_at'
    ],
    evidence_fields: {
      ...BEGAN_AT_FIELD,
      maker:
        'Telemetry maker of the node software, whose versions are compared.',
      major_version: 'Major version the node ran when the condition began.',
      ...TELEMETRY_WINDOW_FIELDS,
      settled_major_version:
        'Major version the node ran throughout the window.',
      majority_major_version: 'Major version most nodes of the same maker run.',
      ...FIRST_OBSERVATION_FIELD
    }
  },
  representative_cemented_behind: {
    label: 'Cemented behind',
    kind: NETWORK_EVENT_KINDS.condition,
    severity: 'warning',
    public: true,
    network_event_type_group: 'representative_health',
    network_event_id_keys: ['representative_account', 'began_at'],
    evidence_fields: {
      ...BEGAN_AT_FIELD,
      ...TELEMETRY_WINDOW_FIELDS,
      cemented_behind:
        'Blocks the node was behind on cementing, one value per snapshot in the window.',
      ...FIRST_OBSERVATION_FIELD
    }
  },
  // From the uptime detector: no RPC node lists the representative online.
  representative_offline: {
    label: 'Offline',
    kind: NETWORK_EVENT_KINDS.condition,
    severity: 'warning',
    public: true,
    network_event_type_group: 'representative_health',
    network_event_id_keys: ['representative_account', 'began_at'],
    evidence_fields: {
      began_at: 'The first sample that showed the representative offline.',
      ended_at:
        'Ended rows only. The first sample that showed it online again.',
      ...FIRST_OBSERVATION_FIELD
    }
  },
  // Operator-only: the API never serves this type.
  representative_rpc_control_enabled: {
    label: 'RPC control enabled',
    kind: NETWORK_EVENT_KINDS.condition,
    severity: 'critical',
    public: false,
    network_event_type_group: 'representative_health',
    network_event_id_keys: ['representative_account', 'began_at'],
    evidence_fields: {
      ...BEGAN_AT_FIELD,
      probed_at: 'When the addresses were probed.',
      addresses: 'Each probed address with its probe result.',
      ...FIRST_OBSERVATION_FIELD
    }
  },
  // The remaining types come from the network observer, which sees them on
  // the wire: no table or RPC call shows them.
  representative_not_voting: {
    label: 'Not voting',
    kind: NETWORK_EVENT_KINDS.condition,
    severity: 'warning',
    public: true,
    network_event_type_group: 'representative_health',
    network_event_id_keys: ['representative_account', 'began_at'],
    evidence_fields: {
      began_at:
        'Start of the silence: the last vote, or when observation began if no vote was seen.',
      last_vote_at:
        'The last vote seen before the silence, null when none was seen.',
      observing_since: 'When the observer started watching.',
      threshold_minutes: 'Minutes of silence that begin the condition.',
      reason: 'Ended rows only. voted, left_principal_set or fell_behind.',
      not_voting_seconds:
        'Ended rows only, when reason is voted. How long the silence lasted.',
      confirmed_at:
        'Ended rows only, when reason is voted. When sustained voting confirmed the recovery.'
    }
  },
  node_hosts_multiple_representatives: {
    label: 'Node hosts several representatives',
    kind: NETWORK_EVENT_KINDS.condition,
    severity: 'info',
    public: true,
    network_event_type_group: 'network_wide',
    network_event_id_keys: ['node_id', 'began_at'],
    evidence_fields: {
      ...BEGAN_AT_FIELD,
      peer_address: 'The address of the node.',
      representative_accounts: 'The representatives the node voted for.',
      settle_minutes: 'Minutes the grouping had to hold before it counted.',
      remaining_representative_accounts:
        'Ended rows only. The representatives the node still votes for.'
    }
  },
  // Each further block on a forked root is its own occurrence. A block is
  // indexed when published or when fetched by hash to resolve a voted hash's
  // root; block_source says which, and the peer fields name the publisher or
  // the peer that returned it.
  block_fork_detected: {
    label: 'Block fork',
    kind: NETWORK_EVENT_KINDS.occurrence,
    severity: 'warning',
    public: true,
    network_event_type_group: 'network_wide',
    network_event_id_keys: ['root', 'block_hash'],
    evidence_fields: {
      root: 'The root both blocks share.',
      block_hash: 'The block that forked the root.',
      prior_block_hashes: 'Blocks already seen on the root.',
      account:
        'The account of the forking block, or null for a legacy block other than an open block, which does not name it.',
      previous: 'The previous block named by the forking block.',
      representative:
        'The representative named by the forking block, or null for a legacy send or receive block.',
      is_epoch: 'True when the forking block is an epoch block.',
      block_source:
        "How the forking block was seen: 'published' by a peer, or 'requested' by hash from a peer to resolve the root of a voted block.",
      peer_port: 'The port of the peer that published or returned it.',
      received_at_ms: 'When the block was received.'
    }
  },
  // critical when both votes are final, warning otherwise.
  representative_votes_conflicting: {
    label: 'Conflicting votes',
    kind: NETWORK_EVENT_KINDS.occurrence,
    severity: 'warning',
    public: true,
    network_event_type_group: 'representative_health',
    network_event_id_keys: [
      'representative_account',
      'root',
      'conflicting_block_hashes',
      'is_final'
    ],
    evidence_fields: {
      root: 'The root both votes were for.',
      is_final: 'True when both votes are final.',
      vote_timestamp_ms: 'The timestamp both votes carry.',
      conflicting_block_hashes: 'The two blocks voted for, sorted.',
      first_vote:
        'The first vote seen: block_hash, vote_hash, peer_address and received_at_ms.',
      second_vote: 'The second vote seen, in the same shape.'
    }
  },
  // Operator-only: a peer's invalid signatures are as likely a decoding gap
  // on our side as misbehavior, so they are checked before anything is shown.
  peer_signature_invalid: {
    label: 'Invalid peer signatures',
    kind: NETWORK_EVENT_KINDS.occurrence,
    severity: 'warning',
    public: false,
    network_event_type_group: 'network_wide',
    network_event_id_keys: ['peer_address', 'window_began_at'],
    evidence_fields: {
      window_began_at: 'Start of the window the signatures are grouped in.',
      window_minutes: 'Length of the window.',
      invalid_signature_count:
        'Invalid signatures from the peer in the window.',
      message_types: 'Count of invalid signatures per message type.',
      signer_public_keys: 'Up to 10 distinct signer keys seen.'
    }
  }
}

export const PUBLIC_NETWORK_EVENT_TYPES = Object.keys(
  NETWORK_EVENT_TYPES
).filter((network_event_type) => NETWORK_EVENT_TYPES[network_event_type].public)

export const get_network_event_type = (network_event_type) =>
  Object.prototype.hasOwnProperty.call(NETWORK_EVENT_TYPES, network_event_type)
    ? NETWORK_EVENT_TYPES[network_event_type]
    : null

export const is_public_network_event_type = (network_event_type) =>
  Boolean(get_network_event_type(network_event_type)?.public)

export const is_valid_network_event_phase = ({
  network_event_type,
  network_event_phase
}) => {
  const event_type = get_network_event_type(network_event_type)
  if (!event_type) return false
  return PHASES_BY_KIND[event_type.kind].includes(network_event_phase)
}

export const resolve_network_event_severity = ({
  network_event_type,
  severity
}) => severity || get_network_event_type(network_event_type)?.severity || null
