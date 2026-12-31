---
title: Network Events API
description: Read nano.community's public feed of representative network events, such as a representative going offline, to build alerts in a wallet, bot or app.
tags: nano, api, representatives, alerts, development, integration
---

# Network Events API

nano.community watches the Nano network and records what changes about representatives: a representative going offline, falling behind on cementing, running an outdated node version, and more. Every change is a network event. Two public endpoints serve them, so a wallet, bot or app can build alerts without running its own monitoring.

- `GET https://nano.community/api/network/events` — every event, in the order it was recorded.
- `GET https://nano.community/api/network/conditions` — every condition that holds right now.

Both are free, need no key and cache for 60 seconds. Poll no more than once a minute, and send a User-Agent that names your app, such as `my-wallet-alerts/1.2`.

## Rate Limit

Every route under `/api/network` shares one budget of 120 reads per 10 minutes per address. Past it, reads are never refused, only slowed: each one waits 500 ms longer than the one before, up to 20 seconds. The budget resets 10 minutes after your first read in the window.

Every response tells you where you stand:

```
RateLimit-Policy: 120;w=600
RateLimit: limit=120, remaining=87, reset=412
```

- `remaining` counts the reads left before slowing begins, not before a refusal. At 0, your reads are being delayed.
- `reset` is the number of seconds until the window ends and the budget returns to 120.

A poller at once a minute uses 10 reads per window. If `remaining` falls toward 0, read less often or page with a larger `limit`.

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
| `block_fork_detected`                    | occurrence | warning                                     | Two valid blocks were seen for the same root.                     |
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

- `root`: The root both blocks share.
- `block_hash`: The block that forked the root.
- `prior_block_hashes`: Blocks already seen on the root.
- `account`: The account of the forking block, or null for a legacy block other than an open block, which does not name it.
- `previous`: The previous block named by the forking block.
- `representative`: The representative named by the forking block, or null for a legacy send or receive block.
- `is_epoch`: True when the forking block is an epoch block.
- `block_source`: How the forking block was seen: 'published' by a peer, or 'requested' by hash from a peer to resolve the root of a voted block.
- `peer_port`: The port of the peer that published or returned it.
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

## Subscriptions

A subscription tells nano.community to send you matching events, so you need no poller. It holds filters plus where to send:

- `representative_accounts`: up to 25 `nano_` accounts, or null for every representative, including ones that appear later.
- `network_event_types`: one or more public types from the table above.
- `include_condition_ended_events`: true by default. Set it false to skip `ended` rows.
- `destinations`: at most one email destination and up to three webhook destinations.

A subscription with a contact email address delivers nothing until its owner clicks the confirmation link in the email, which expires after 24 hours. `began` rows with `first_observation` never match.

Create one on the web at [nano.community/network-events/subscriptions/new](/network-events/subscriptions/new). A bot creates one with a signed request, described below. Each message sent for a subscription is an alert.

Matching follows one rule for every channel. An event must have a type the subscription lists. When the subscription lists representatives, an event that carries a `representative_account` must name one of them. The network-wide types `block_fork_detected` and `node_hosts_multiple_representatives` carry no `representative_account`, so they pass any representative filter.

Changing filters affects only events recorded afterwards. Pausing a subscription or destination cancels what it had pending, and resuming does not replay it.

## Webhooks

A webhook destination receives a signed `POST` with a JSON body for each matching event:

```json
{
  "type": "network_event",
  "network_event": {
    "network_event_sequence": 48211,
    "network_event_id": "6f1c…",
    "network_event_type": "representative_offline",
    "...": "the same shape as the event feed"
  }
}
```

`type` is `network_event` for a real event and `network_event_test` for a test delivery, which carries a sample `representative_offline` event. Branch on `type` and ignore values you do not know.

The webhook URL must be `https` on port 443, with no credentials, outside `nano.community`, and must resolve only to public addresses. Redirects are not followed. Your endpoint should answer with any 2xx status within 10 seconds.

### Verifying the Signature

Every request carries the [Standard Webhooks](https://www.standardwebhooks.com) headers:

- `webhook-id`: the delivery id, the same on every retry of one delivery.
- `webhook-timestamp`: Unix seconds when the attempt was signed.
- `webhook-signature`: one or more space-separated signatures, each `v1,<base64 HMAC-SHA256>`.

Verify the raw request body with a Standard Webhooks library for your language, and give it the signing secret, which starts with `whsec_`. The secret is shown once, when the webhook is created or rotated. Reject a request whose timestamp is more than 5 minutes from your clock.

A Node sketch with the `standardwebhooks` package:

```js
import { Webhook } from 'standardwebhooks'

const webhook = new Webhook(process.env.NANO_COMMUNITY_WEBHOOK_SECRET)

// raw_body is the unparsed request body string, headers the request headers
const { type, network_event } = webhook.verify(raw_body, headers)
if (type === 'network_event') handle(network_event)
```

`verify` throws when the signature or timestamp is wrong. Without a library, compute `HMAC-SHA256` over `<webhook-id>.<webhook-timestamp>.<raw body>` with the base64-decoded part of the secret after `whsec_`, and compare it with each `v1` signature.

### Test and Rotate

- **Send test** posts a `network_event_test` delivery and returns the response status and duration. It is limited to one per destination every 10 seconds, and returns 409 until the subscription's contact email is confirmed.
- **Rotate secret** mints a new secret. For the next 24 hours each request carries two signatures, the new secret first and the old second, so a consumer holding either one verifies. Switch your consumer to the new secret within that time. A second rotation inside those 24 hours returns 409.

### Retries and Disabling

- A delivery that fails, by a non-2xx answer, a timeout or a refused address, is retried after 1 minute, 5 minutes, 30 minutes, 2 hours, 6 hours, 12 hours and 24 hours. After the last retry it is abandoned.
- A destination with no success for 3 days is disabled. nano.community emails the contact email address, if there is one. Re-enable it from the manage page or the API.
- Delivery is at least once. Dedupe on `webhook-id`, or on `network_event_id`.
- A disabled destination, an abandoned delivery or a paused subscription leaves a gap. Close it through the cursor: keep the `network_event_sequence` of the last event you handled and read `/api/network/events?after=<cursor>` to catch up. Use `/api/network/conditions` to learn which conditions are open now.

## Email

An email destination sends to the subscription's contact email address, at one of three cadences:

- `each_event`: at most one email every 15 minutes.
- `hourly_digest`: one email at the top of each hour.
- `daily_digest`: one email a day at 14:00 UTC.

Email holds a `began` row for a 15-minute hold-down plus a few minutes for detector lag. A condition that ends within 15 minutes of beginning sends nothing, and neither does its `ended` row. Occurrences send on arrival. Webhooks have no hold-down.

Every email carries a link to manage the subscription, a link to pause it for 24 hours, and an unsubscribe link. The unsubscribe link and the `List-Unsubscribe` header remove the email destination, and delete the subscription when email was its only destination. A permanent bounce or a spam complaint disables it. Changing the contact email address to one that confirms re-enables it.

An address receives at most 3 account emails (confirmations, re-sends and manage-link recovery) in 24 hours, and has at most 5 subscriptions, counting changes waiting for confirmation. One visitor can ask for at most 20 account emails in 24 hours. Deleting a subscription does not reset either count.

## Feeds

Two feeds carry the 50 newest public events, for a reader or a stock RSS bridge into Discord or Telegram:

- `GET https://nano.community/api/network/events-feed.atom`
- `GET https://nano.community/api/network/events-feed.json`, in JSON Feed 1.1.

Both take the `network_event_type`, `representative_account` and `severity` filters of the event feed, and cache for 60 seconds. Each item's id is `urn:nano-community:network-event:<network_event_id>`.

## Subscription API

All routes sit under `https://nano.community/api/network/subscriptions`. Bodies are JSON. A route that acts on one subscription takes its management token in the `Network-Event-Subscription-Token` header, not `Authorization`. A wrong token and an unknown id both return 404.

Creation needs a contact email address and a Cloudflare Turnstile token, so it is meant for the web page. A bot signs its requests instead.

| Route                                                      | Needs                | Does                                                                                                                                                                                                                    |
| ---------------------------------------------------------- | -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /`                                                   | Turnstile            | Creates a subscription. Returns the subscription, `management_token` and webhook secrets.                                                                                                                               |
| `POST /manage-link-recovery`                               | Turnstile            | Emails new manage links for an `email_address`. The answer never says whether any exist.                                                                                                                                |
| `POST /<id>/confirmation-resend`                           | Token and Turnstile  | Sends the pending confirmation again, at most once a minute.                                                                                                                                                            |
| `POST /email-confirmation`                                 | `confirmation_token` | Confirms a subscription or a changed contact email address.                                                                                                                                                             |
| `POST /email-unsubscribe`                                  | Unsubscribe token    | Removes the email destination, and the subscription when that was its last. The token is in the `token` query parameter or the `unsubscribe_token` body field.                                                          |
| `GET /estimate`                                            | None                 | Returns `alert_count` and `alerts_per_week` over the last 30 days for the filters, each given once as a comma-separated query value.                                                                                    |
| `GET /<id>`                                                | Token                | Returns the subscription, its destinations and recent deliveries.                                                                                                                                                       |
| `PATCH /<id>`                                              | Token                | Changes filters, the contact email address (with a `turnstile_token`), or `subscription_status` (`active`, or `paused` with an optional `pause_hours` from 1 to 24 for a timed pause; the server sets `pause_ends_at`). |
| `DELETE /<id>`                                             | Token                | Deletes the subscription.                                                                                                                                                                                               |
| `POST /<id>/destinations`                                  | Token                | Adds a destination, within the caps.                                                                                                                                                                                    |
| `PATCH /<id>/destinations/<destination_id>`                | Token                | Pauses, resumes or re-enables, and changes `email_cadence` or `webhook_url`.                                                                                                                                            |
| `DELETE /<id>/destinations/<destination_id>`               | Token                | Removes a destination. Removing the last one deletes the subscription.                                                                                                                                                  |
| `POST /<id>/destinations/<destination_id>/test`            | Token                | Sends a test delivery once the subscription is confirmed.                                                                                                                                                               |
| `POST /<id>/destinations/<destination_id>/secret-rotation` | Token                | Rotates the signing secret, with 24 hours of dual signatures.                                                                                                                                                           |
| `POST /signed`                                             | Signed message       | Acts for a Nano account, below.                                                                                                                                                                                         |

A create body looks like this:

```json
{
  "representative_accounts": ["nano_3…"],
  "network_event_types": ["representative_offline"],
  "include_condition_ended_events": true,
  "contact_email_address": "you@example.com",
  "destinations": [
    { "delivery_channel": "email", "email_cadence": "each_event" },
    { "delivery_channel": "webhook", "webhook_url": "https://example.com/hook" }
  ],
  "turnstile_token": "…"
}
```

A manage page link has the form `https://nano.community/network-events/subscriptions/manage#subscription=<id>&token=<management token>`. The token sits after the `#`, so a browser never sends it to a server.

### Signed Creation for Bots

`POST /signed` takes a [signed Nano message](https://github.com/mistakia/nano-signed-message/blob/main/SPECIFICATION.md) for the domain `nano.community`, signed by the account or a key linked to it. The signed action names what to do, and the account that owns the subscription is the signing account:

- `create_network_event_subscription` takes the create fields above, without `turnstile_token`. `destinations` is required. A contact email address is optional and, when given, is still confirmed by email. A subscription with no contact email is active at once and can only have webhook destinations.
- `update_network_event_subscription` takes a `network_event_subscription_id` and any of the filters, `contact_email_address`, `subscription_status` and `pause_hours`.
- `delete_network_event_subscription` takes a `network_event_subscription_id`.
- `list_network_event_subscriptions` takes no parameters and returns the account's subscriptions.
- `claim_network_event_subscription` takes a `network_event_subscription_id` and makes the signing account its owner. The management token goes in the header, never in the signed message.

A signed create returns the `management_token` and each webhook's `webhook_signing_secret`, once. An account may own 20 subscriptions. A signed message that succeeds works once, so a replay returns 409. A refused message is not recorded and may be sent again inside its signing window.

The [CLI](/cli) signs these for you with `nano-community subscriptions create`.

## Personal Data

A contact email address is stored with its subscription, and is deleted with it. The weekly database backup includes it, so a deleted address stays in backups until they age out. Webhook signing secrets and management tokens are stored encrypted. Log lines never carry an address, a webhook URL or a token.

## Compatibility

The API changes only by adding to it.

- New event types, evidence fields and response fields may appear at any time. Ignore any type or field you do not know.
- An existing field never changes meaning or type and is never removed from this route.
- A breaking change ships as a new route, and this one keeps working.
- Delivery is at least once. A reader may see the same event again, for example after a crash before storing its cursor. Dedupe on `network_event_id`.

Changes are listed in the Changelog below.

## Changelog

- 2026-12-05: `block_fork_detected` adds `block_source`. The observer now also fetches by hash the blocks principal representatives vote for, so a fork can be found on a block no peer published to it. `peer_address` and `peer_port` then name the peer that returned the block. `representative_votes_conflicting` now covers votes for such blocks too.
- 2026-12-04: Documented the read budget, and every `/api/network` response now carries `RateLimit` and `RateLimit-Policy` headers.
- 2026-12-03: Account email limits survive a deleted subscription, and one visitor can ask for at most 20 account emails a day. A linked key's revocation takes effect at once for signed subscription requests.
- 2026-12-03: A timed pause is requested with `pause_hours` (1 to 24), and the server sets `pause_ends_at` from its own clock. A request that sends `pause_ends_at` is refused.
- 2026-12-02: Added network event subscriptions with email and signed webhook delivery, the Atom and JSON feeds, the subscription API and signed creation for bots.
- 2026-12-02: Published the evidence fields of every type, this compatibility promise and this changelog.
- 2026-11-29: First published `GET /api/network/events`, `GET /api/network/events/<network_event_id>` and `GET /api/network/conditions`.

Data is provided as is, with no guarantee of uptime.
