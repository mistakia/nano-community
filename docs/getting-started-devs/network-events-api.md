---
title: Network Events API
description: Read nano.community's public feed of representative network events, such as a representative going offline, to build alerts in a wallet, bot or app.
tags: nano, api, representatives, alerts, development, integration
---

# Network Events API

nano.community watches the Nano network and records what changes about representatives: a representative going offline, falling behind on cementing, running an outdated node version, and more. Every change is a network event. Two public endpoints serve them, so a wallet, bot or app can build alerts without running its own monitoring.

- `GET https://nano.community/api/network/events` — every event, in the order it was recorded.
- `GET https://nano.community/api/network/conditions` — every condition that holds right now.

Both are free, need no key and cache for 60 seconds. Poll no more than once a minute, and send a User-Agent that names your app, such as `my-wallet-alerts/1.2`. Some default HTTP client User-Agents are blocked.

## Event Shape

```json
{
  "network_event_sequence": 48211,
  "network_event_id": "6f1c…",
  "network_event_condition_id": "6f1c…",
  "network_event_type": "representative_offline",
  "network_event_phase": "began",
  "severity": "warning",
  "representative_account": "nano_3…",
  "peer_address": null,
  "node_id": null,
  "evidence": { "began_at": 1764370800 },
  "observed_at": 1764371100,
  "recorded_at": 1764371281
}
```

- `network_event_sequence` is the cursor. It increases in the order events are written.
- `network_event_id` is stable: the same event always has the same id.
- `network_event_phase` is `began` or `ended` for a condition, and `occurred` for a one-off occurrence.
- `network_event_condition_id` pairs a condition's `began` and `ended` rows. It is the `network_event_id` of the `began` row, on both rows, and null on occurrences.
- `severity` is `info`, `warning` or `critical`.
- `evidence` holds the details for the type. A condition's `began_at` is in its evidence.
- `observed_at` and `recorded_at` are Unix seconds. `observed_at` is when the network was seen in that state, and `recorded_at` is when the row was written.
- A `began` row with `"first_observation": true` in its evidence was already true when monitoring of that type started. It is not news, so skip it when alerting.

## Reading the Event Feed

`GET /api/network/events` takes these query parameters, all optional:

| Parameter                | Meaning                                                     |
| ------------------------ | ----------------------------------------------------------- |
| `after`                  | Return events with a sequence above this one, oldest first. |
| `before`                 | Return events with a sequence below this one, newest first. |
| `limit`                  | Page size, 50 by default and 100 at most.                   |
| `network_event_type`     | One type from the list below.                               |
| `representative_account` | One `nano_` account.                                        |
| `severity`               | `info`, `warning` or `critical`.                            |

With neither `after` nor `before`, the feed returns the newest events first. Use only one of `after` and `before`. An invalid parameter returns 400 with an `error` message.

To follow the feed, keep the `network_event_sequence` of the last event you processed and ask for the events after it:

```
GET /api/network/events?after=48211&limit=100
```

- Events arrive in sequence order, and reading by `after` never skips one.
- The sequence has gaps, so never treat a missing number as a lost event.
- When a page comes back full, ask again straight away from its last sequence. When it comes back short, you are caught up.
- Store your cursor only after you have handled the page, so a crash replays events rather than losing them. Dedupe on `network_event_id`.

`GET /api/network/events/<network_event_id>` returns one event.

## Reading Current Conditions

`GET /api/network/conditions` returns every open condition, optionally for one `representative_account`:

```json
{
  "network_conditions": [
    {
      "network_event_type": "representative_offline",
      "network_event_phase": "began",
      "...": "..."
    }
  ],
  "producer_coverage": [
    { "producer": "network_observer", "coverage_ended_at": 1764371400 },
    { "producer": "telemetry_detector", "coverage_ended_at": 1764371100 },
    { "producer": "uptime_detector", "coverage_ended_at": 1764371400 }
  ]
}
```

A condition is open while it has a `began` row and no `ended` row with the same `network_event_condition_id`.

`producer_coverage` tells you how current each monitor is. `coverage_ended_at` is the latest time the monitor has fully processed: every event it observed at that time is written. If it is more than a few minutes old, the monitor is behind or down. A representative with no open condition is then unknown, not healthy. `representative_offline` comes from `uptime_detector`.

## Public Event Types

| Type                                     | Kind       | Severity                                    | Meaning                                                           |
| ---------------------------------------- | ---------- | ------------------------------------------- | ----------------------------------------------------------------- |
| `representative_offline`                 | condition  | warning                                     | No monitored node lists the representative online.                |
| `representative_not_voting`              | condition  | warning                                     | A principal representative has not voted for over 5 minutes.      |
| `representative_cemented_behind`         | condition  | warning                                     | The node is more than 1000 blocks behind on cementing.            |
| `representative_version_outdated`        | condition  | warning                                     | The node runs an older major version than most nodes of its kind. |
| `representative_multiple_peer_addresses` | condition  | info                                        | The representative is reachable at more than one address.         |
| `node_hosts_multiple_representatives`    | condition  | info                                        | One node votes for more than one representative.                  |
| `representative_peer_address_changed`    | occurrence | info                                        | The representative moved to a new address.                        |
| `representative_node_changed`            | occurrence | info                                        | The representative moved to a new node.                           |
| `block_fork_detected`                    | occurrence | warning                                     | Two blocks were published for the same root.                      |
| `representative_votes_conflicting`       | occurrence | warning, critical when both votes are final | A representative voted for two blocks on the same root.           |

## Evidence Fields

Each type writes these fields to `evidence`. Times are Unix seconds unless the name ends in `_ms`. A field may be missing when it does not apply, and a field marked "Ended rows only" appears only on a condition's `ended` row.

### `representative_offline`

- `began_at`: The first sample that showed the representative offline.
- `ended_at`: Ended rows only. The first sample that showed it online again.
- `first_observation`: True when the condition already held as monitoring of the type started. Not news, so skip it when alerting.

### `representative_not_voting`

- `began_at`: Start of the silence: the last vote, or when observation began if no vote was seen.
- `last_vote_at`: The last vote seen before the silence, null when none was seen.
- `observing_since`: When the observer started watching.
- `threshold_minutes`: Minutes of silence that begin the condition.
- `reason`: Ended rows only. voted, left_principal_set or fell_behind.
- `not_voting_seconds`: Ended rows only, when reason is voted. How long the silence lasted.
- `confirmed_at`: Ended rows only, when reason is voted. When sustained voting confirmed the recovery.

### `representative_cemented_behind`

- `began_at`: When the condition began.
- `window_start`: Start of the telemetry window the detector judged.
- `window_end`: End of that window.
- `snapshot_count`: Telemetry snapshots in the window.
- `cemented_behind`: Blocks the node was behind on cementing, one value per snapshot in the window.
- `first_observation`: True when the condition already held as monitoring of the type started. Not news, so skip it when alerting.

### `representative_version_outdated`

- `began_at`: When the condition began.
- `maker`: Telemetry maker of the node software, whose versions are compared.
- `major_version`: Major version the node ran when the condition began.
- `window_start`: Start of the telemetry window the detector judged.
- `window_end`: End of that window.
- `snapshot_count`: Telemetry snapshots in the window.
- `settled_major_version`: Major version the node ran throughout the window.
- `majority_major_version`: Major version most nodes of the same maker run.
- `first_observation`: True when the condition already held as monitoring of the type started. Not news, so skip it when alerting.

### `representative_multiple_peer_addresses`

- `began_at`: When the condition began.
- `window_start`: Start of the telemetry window the detector judged.
- `window_end`: End of that window.
- `snapshot_count`: Telemetry snapshots in the window.
- `peer_addresses`: Addresses the representative was seen at in the window.
- `node_ids`: Node ids the representative was seen on in the window.
- `first_observation`: True when the condition already held as monitoring of the type started. Not news, so skip it when alerting.

### `node_hosts_multiple_representatives`

- `began_at`: When the condition began.
- `peer_address`: The address of the node.
- `representative_accounts`: The representatives the node voted for.
- `settle_minutes`: Minutes the grouping had to hold before it counted.
- `remaining_representative_accounts`: Ended rows only. The representatives the node still votes for.

### `representative_peer_address_changed`

- `window_start`: Start of the telemetry window the detector judged.
- `window_end`: End of that window.
- `snapshot_count`: Telemetry snapshots in the window.
- `previous_peer_address`: The address the representative moved from.

### `representative_node_changed`

- `window_start`: Start of the telemetry window the detector judged.
- `window_end`: End of that window.
- `snapshot_count`: Telemetry snapshots in the window.
- `previous_node_id`: The node id the representative moved from.

### `block_fork_detected`

- `root`: The root both blocks were published for.
- `block_hash`: The block that forked the root.
- `prior_block_hashes`: Blocks already seen on the root.
- `account`: The account of the forking block.
- `previous`: The previous block named by the forking block.
- `representative`: The representative named by the forking block.
- `is_epoch`: True when the forking block is an epoch block.
- `peer_port`: The port of the peer that published it.
- `received_at_ms`: When the block was received.

### `representative_votes_conflicting`

- `root`: The root both votes were for.
- `is_final`: True when both votes are final.
- `vote_timestamp_ms`: The timestamp both votes carry.
- `conflicting_block_hashes`: The two blocks voted for, sorted.
- `first_vote`: The first vote seen: block_hash, vote_hash, peer_address and received_at_ms.
- `second_vote`: The second vote seen, in the same shape.

## Representative Offline

nano.community asks several Nano nodes every 5 minutes which representatives are online. Representatives above the tracking weight that no node lists are offline in that sample.

- A `began` row is written once a representative is offline in two samples in a row, so a single missed sample never alerts. Its `evidence.began_at` is the first offline sample, and its `observed_at` is the second.
- An `ended` row is written at the first sample that shows it online again. Its `evidence.ended_at` is that sample.
- Only representatives that have been seen online are tracked, so one that first appears offline does not alert.
- If the monitoring nodes themselves fail, so that few of them answer and they list far fewer representatives than were online in the last day, the sample is skipped. That shows as a stale `uptime_detector` coverage rather than every representative going offline. A real outage that the nodes report is recorded straight away.

### Recipe: Alert When a Representative Goes Offline

1. On start, read `/api/network/events?limit=1` and keep its `network_event_sequence` as your cursor. Then read `/api/network/conditions?representative_account=<account>` for the current state. Take the cursor first: an event written between the two reads then arrives through the feed rather than falling between them.
2. Once a minute, read `/api/network/events?network_event_type=representative_offline&after=<cursor>`, page until a short page, and advance the cursor.
3. For each `began` row without `first_observation` on an account you watch, send an offline alert. For each `ended` row, send a recovery alert. Key your alert state by `network_event_condition_id`, so a condition seen in both the start-up read and the feed alerts once.
4. If `uptime_detector` coverage in `/api/network/conditions` is more than 15 minutes old, tell your users that offline monitoring is paused.

## Compatibility

The API changes only by adding to it.

- New event types, evidence fields and response fields may appear at any time. Ignore any type or field you do not know.
- An existing field never changes meaning or type and is never removed from this route.
- A breaking change ships as a new route, and this one keeps working.
- Delivery is at least once. A reader may see the same event again, for example after a crash before storing its cursor. Dedupe on `network_event_id`.

Changes are listed in the Changelog below.

## Changelog

- 2026-12-02: Published the evidence fields of every type, this compatibility promise and this changelog.
- 2026-11-29: First published `GET /api/network/events`, `GET /api/network/events/<network_event_id>` and `GET /api/network/conditions`.

Data is provided as is, with no guarantee of uptime.
