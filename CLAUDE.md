# CLAUDE.md

Guidance for Claude Code working in this repository.

For graph context (related task dir, tags, sibling nano repos), see [ABOUT.md](ABOUT.md).

## Project Overview

[nano.community](https://nano.community) — community-driven documentation, representative monitoring, and stats aggregation site for the nano cryptocurrency. React 19 + Redux + Material-UI on the client; Express on the server. Webpack dev/prod builds; static export via react-snap.

### Client build and serving

- `yarn build` runs three steps: webpack (`webpack/webpack.prod.babel.mjs`), react-snap prerendering, then `scripts/finalize-client-build.mjs`.
- Webpack emits every script, stylesheet, font and media file under `build/assets/`, named by content hash. CSS is extracted with `mini-css-extract-plugin`. Pages load through `src/views/lazy-page.js`, so each route has its own chunk, and `src/index.js` loads the current route's chunk before the first render.
- The finalize step writes `.br` and `.gz` siblings for every compressible file, then fails the build when any page's HTML or JS exceeds its brotli budget. It prints the per-page table it checked. No CI builds the client, so this is the regression check for inlining drift and bundle growth.
- `package.json` `reactSnap.inlineCss` inlines each page's critical CSS and loads the extracted sheets async. When a page's critical CSS reaches half its total CSS, react-snap instead inlines all of it and drops the `<link>` tags. Route stylesheets then lose their `main.css` anchor and land after MUI's styles, which flips the cascade. After any change that adds global CSS, confirm a prerendered page still links `main.css`.
- `api/serve-client.mjs` serves `build/`. It picks the precompressed sibling from `Accept-Encoding` and has two cache classes:
  - `assets/` is `public, max-age=31536000, immutable`. A miss is 404 `no-store`.
  - Everything else is `public, max-age=0, must-revalidate` with `CDN-Cache-Control: max-age=300`. An extensionless path with no prerendered page gets the `404.html` app shell with 200, which is how account and block pages render. Any other miss is 404 `no-store`.
- Only `/api` and `/data` compress per request and carry CORS. `/static` is `max-age=86400`.

## Build / Run

```bash
yarn install
yarn dev               # Concurrent webpack + Express
yarn dev:live          # Client only at localhost:8094 against the production API (no local DB needed)
yarn build             # Production bundle + react-snap static generation
yarn test              # Mocha (TZ=America/New_York)
yarn lint
```

`yarn test` needs PostgreSQL with TimescaleDB on 127.0.0.1, database `nano_test`, user `postgres` without a password. The port defaults to 5432 and `NANO_TEST_PG_PORT` overrides it. The test API server listens on 8085, and `NANO_TEST_API_PORT` overrides it where that port is taken. Drop and recreate `nano_test` before a run.

```bash
docker run -d --rm --name nano-test-pg --tmpfs /var/lib/postgresql/data -e POSTGRES_DB=nano_test -e POSTGRES_HOST_AUTH_METHOD=trust -p 127.0.0.1:5435:5432 timescale/timescaledb:latest-pg16
NANO_TEST_PG_PORT=5435 yarn test
docker stop nano-test-pg
```

Keep `--rm` and `--tmpfs`. The image declares a data VOLUME, so a container started without them leaves an anonymous volume behind every time it is removed and re-created.

The base-storage session container has no docker. From there, start the same container on the MacBook (`ssh macbook 'bash -lc "docker run ..."'`), forward its port with `ssh -f -N -L 127.0.0.1:<port>:127.0.0.1:<port> macbook`, and set `NANO_TEST_PG_PORT` to it.

## Deploy

1. Confirm CI (Test and CodeQL) is green on the head commit.
2. On host `nano-community` (the ssh alias for the origin server, since `nano.community` resolves to Cloudflare), fast-forward `/root/nano-community/source` to `origin/main`. It is the host's only checkout: pm2 serves it and every cron job in `server/server-crontab` runs from `source/scripts`, so a deploy updates both. If `yarn.lock` changed, run `sandbox-install yarn install --immutable` there in the same command, because a bare install is hook-blocked. No pm2 app watches the checkout, so git commands there never restart anything; run the install before the restart in step 3, because the server crashes on start with any missing dependency. The host has no compiler. The native `@trashman/ed25519-blake2b` (0.0.9 and later) ships a linux-x64 prebuild that loads without one, so keep it and nano-node-light's copy on a release that has the prebuild.
3. Run `pm2 restart server` there on every deploy that changes anything outside `build/`, `static/` and `docs/`, and confirm its uptime reset: it has no file watch. If `network-observer.mjs`, `libs-server/network-observer/`, `libs-server/network-events/` or `common/` changed, run `pm2 restart network-observer`. If `network-event-delivery.mjs`, `libs-server/network-event-subscriptions/`, `libs-server/network-events/` or `common/` changed, run `pm2 restart network-event-delivery` too. `pm2` is only on the login shell's PATH, so over ssh run it as `ssh nano-community "bash -lc 'pm2 restart server'"`.
4. On the MacBook, run `yarn build` (webpack, react-snap prerender, finalize) and then `yarn deploy`. The storage-server containers cannot build: react-snap's bundled Chromium needs X11 libraries they lack. The build fails when a page exceeds its HTML or JS budget in `scripts/finalize-client-build.mjs`. `yarn deploy` runs `scripts/deploy-client.sh` in three passes:
   - `build/assets/` first, without delete, so new HTML never lands before its assets.
   - The rest of `build/` with delete, so a retired prerendered page cannot keep being served.
   - Remote assets older than 30 days are pruned. A page cached at the edge (up to 5 minutes) or open in a tab therefore keeps loading the chunks it references.

   A client-only deploy needs no server restart. New HTML is visible within 5 minutes, the edge TTL, without a purge. A Cloudflare Cache Rule makes HTML edge-cacheable. It lives only in the dashboard and is recorded in the user-base server doc `text/homelab/nano-community-system-architecture.md`. To roll back, disable the rule and wait 5 minutes before reverting the client. Build from current `origin/main` in a clean worktree (`git worktree add --detach <dir> origin/main`, then `sandbox-install yarn install --immutable` in it; the shared `node_modules` symlink target lags the lockfile and lacks build dependencies such as `mini-css-extract-plugin`, and a native server-only module failing to build there does not affect the client), never from your own older commit or the shared checkout. The deploy replaces the whole client, so an older commit rolls back other sessions' shipped client commits, and the shared checkout can carry a sibling's uncommitted files.

5. If `scripts/` or `server/storage-crontab` changed, fast-forward `/home/user/nano-community` on base-storage to `origin/main` the same way, with `yarn install` if `yarn.lock` changed. That checkout runs the storage-side crons: the archive delta and the subreddit imports. Load a changed crontab with `yarn load:crontab:storage`, and a changed `server/server-crontab` with `yarn load:crontab`. If `db/schema.archive.postgres.sql` changed, apply the whole file to `nano_community_archive` on host `database` as `postgres`, holding `/tmp/nano-community-archive.lock` on base-storage so the 01:00 UTC delta cannot run against a half-applied schema. The archive's one-time conform of epoch-integer instants to `timestamptz` is `db/migrations/2026-11-27-conform-archive-epoch-instants-*.sql`: copy, cutover and the delta deploy under that lock, then cleanup after a week, plus a rollback.
6. If `db/schema.postgres.sql` changed, apply the whole file on `nano-community` as `postgres` with a session lock timeout: `PGOPTIONS='-c lock_timeout=10s' sudo -n --preserve-env=PGOPTIONS -u postgres psql -d nano_production -v ON_ERROR_STOP=1 -f <file>`. The `postgres` user cannot read `/root/nano-community/source`, so copy the file to a `mktemp` path with mode 644 first and remove it after. The file re-runs ALTERs that take an exclusive lock on the hypertables, and without the timeout one long reader queues every site read behind it. Never apply during the weekly backup dump, Sunday 00:00 UTC for about 25 minutes: on 2026-11-15 an apply queued behind it stalled `representatives_uptime` for 5 minutes. Re-apply if the timeout fires. The one-time conform of epoch-integer instants to `timestamptz` is three scripts in `db/migrations/` (copy online, cutover with every writer stopped, cleanup after a week), plus a rollback. The follow-up conform of the remaining plain-table instants (`2026-11-26-conform-remaining-epoch-instants.sql`) is one in-place transaction with every writer stopped, plus a rollback; its header lists the writers. Run each before the code deploy that reads the new columns.

## Release the CLI

`.github/workflows/publish-npm.yml` publishes `cli/` to npm as `nano-community-cli` by Trusted Publishing (OIDC). No npm token exists, and the package disallows tokens.

The CLI is installed on strangers' representative hosts, so it has no dependencies. It uses Node built-ins for prompts, arguments and requests, and signs with `cli/sign-message.mjs`, which carries the nano-signed-message format over a vendored `@noble/ed25519` (`cli/vendor/`, upgraded by replacing the file under its header). `test/cli.package.test.mjs` fails on any dependency or on an import outside the `files` list, and `test/cli.sign-message.test.mjs` holds the signer to the nano-signed-message test vectors. The published bin always sends to `https://nano.community`; the CLI tests reach their local API through `test/utils/run-cli-against-test-api.mjs`, which calls `main` with another URL. Test runs the CLI suites (`yarn test:cli`) a second time on Node 20.19, the `engines` floor.

The workflow fails closed. It publishes only after Test passed on the commit, from `main`, with a tarball holding exactly the `files` list, and with `--provenance`. Its verify job then runs `.github/scripts/verify-npm-release.sh`, which checks from outside that the published tarball equals the commit's `cli/` files, its provenance names that commit and workflow, and `npm audit signatures` passes on a clean install.

1. Bump `version` in `cli/package.json`, and the pinned `npx` version in `docs/cli.md`, and commit to `main`. The workflow publishes only a version npm does not have yet.
2. The operator approves the `npm-release` deployment on GitHub. A push touching `cli/package.json` right after a release can read npm's processing lag as unpublished and ask for a no-op approval; decline it.
3. Confirm the verify job passed, and `curl -s https://registry.npmjs.org/nano-community-cli | jq -r '."dist-tags".latest'`.

## Architecture

```
api/                   # REST endpoints
server/                # Node backend (Express)
common/                # Shared client/server logic
db/                    # schema.postgres.sql: idempotent sections applied by hand with psql
docs/                  # Markdown content (introduction, getting-started, design)
static/                # Assets
cli/                   # Tooling
```

Auth: JWT. Integrations: Discord, Twitter. Storage: PostgreSQL 15 + TimescaleDB via knex.

## Task Board (nostr)

The community task board is signed nostr events on relays. nano.community is one client of it. The protocol, with signed worked examples, is `docs/design/task-board-protocol.md`.

- `common/task-board/` holds the protocol constants, event templates and the pure view reducer (`build-task-board-state.mjs`). Every client must derive the same board from it. The web of trust (`build-trust-graph.mjs`) and the Nano account binding helpers (`build-nano-account-binding.mjs`) live there too; the relay policy imports the same trust computation, so `common/task-board/` must stay free of package imports. Tests: `test/task-board.*.test.mjs`. They run without a database: `npx mocha test/task-board.*.test.mjs`.
- `src/core/task-board/` holds the relay subscription and publishing (SimplePool). `src/core/nostr-identity/` holds the signer: a NIP-07 extension, else a key kept in localStorage.
- `src/views/components/task-board/` holds the board, task, account and file-a-task views, shared by the portal pages (`/roadmap`, `/task/<id>`, `/roadmap/account`, `/roadmap/new`) and the standalone client (`#/`, `#/task/<id>`, `#/account`, `#/new`). Actions show only once the visitor has a key from the account page.
- **Standalone client:** `src/task-board-client.js` builds to one reproducible `build/task-board-client/index.html` (`yarn build:task-board-client`). It routes on the URL fragment and makes no `/api` calls. `scripts/publish-task-board-client.mjs` releases it to Blossom as a NIP-5A site.
- **Board override:** `?board=<owner npub>[:<d>]&relays=<urls>` overrides the board and relays, in the query string or the fragment.
- **Relay:** strfry at `wss://relay.nano.community`. Its write policy is `server/strfry/task-board-write-policy.mjs` with `libs-server/task-board-relay-policy.mjs`. Host provisioning lives in the bootstrap repo.
- **Node scripts** that use the nostr-tools pool must call `useWebSocketImplementation(WebSocket)` from `ws`. Node 22's built-in WebSocket overflows the stack inside nostr-tools when a relay connection fails.

## Account Labels

Every alias and tag shown for an account is resolved from label claims. `libs-server/account-labels/` holds the subsystem.

- **Claims:** unsigned claims live in `account_labels`, one row per account, source, type and value. Signed claims stay in `nano_community_messages` and are read by `load-signed-message-claims.mjs`.
- **Resolve:** `resolve-account-labels.mjs` is a pure reducer. The alias is the highest-trust unexpired claim, by `ACCOUNT_LABEL_SOURCE_TRUST` in `constants.mjs`. Tags must be in `ACCOUNT_TAG_VOCABULARY`.
- **Materialize:** `materialize_account_labels` is the only writer of `accounts.alias` and `accounts_tags`. Never write either directly; add a claim and materialize the account.
- **Sync:** `scripts/sync-account-labels.mjs` runs daily from `server/server-crontab`. It fetches nano.to and nanolooker, upserts their claims and removes claims a source no longer lists. A failed or empty fetch keeps that source's claims.
- **API:** `GET /api/accounts/:address` includes `tags`. `GET /api/account-labels?name=` finds accounts whose alias or any live alias claim starts with the name. `POST /api/account-labels/resolve` takes `{ addresses }` and returns each address's alias and tags.

## Network Events

`/network-events` is a dated feed of representative network events. The store is `network_events` in `db/schema.postgres.sql`.

- **Registry:** `common/network-event-types.mjs` defines each type: label, kind (condition or occurrence), default severity, `public` and the identity keys. It also holds the thresholds. It is shared with the client, so it takes no node-only imports. Add a type only in the change that produces it.
- **Phases:** conditions emit `began` and `ended`, and occurrences emit `occurred`. `network_event_id` is a sha256 over the type, phase and identity keys, so a replayed event dedupes. An `ended` row reuses its `began` keys.
- **Condition id:** `network_event_condition_id` is the `network_event_id` of a condition's `began` row, on both its rows, and null on occurrences. A condition is open while no `ended` row shares it. A condition ends only when its detector observes it clear, so a representative missing from telemetry keeps its conditions open as last known. A detector-state reset re-emits `first_observation` began rows with a new `began_at`, which opens a second episode beside the old one, so close the old episodes before a reset.
- **Delivery sequence:** `network_event_sequence` is a consumer cursor in commit order. A trigger assigns it under one advisory lock held to commit, for every writer, so a consumer reading by `after` loses nothing. It has gaps (an ON CONFLICT drop burns a value) and never runs out of order. Rows are immutable: an UPDATE raises, and DELETE is allowed.
- **Coverage:** `network_event_coverage` records, per producer, the `observed_at` ranges whose events are fully written. It shares the sequence generator. The telemetry detector writes one window per evaluated snapshot, from the snapshot before its window start (exclusive) to its window start, so a skipped window leaves a gap. The uptime detector (producer `uptime_detector`) writes one window per uptime sample, from the previous sample (exclusive) to it, or from the sample itself when the two are more than `MAX_UPTIME_SAMPLE_GAP_SECONDS` (450) apart, so a missed or refused import leaves a gap. The RPC probe writes none, because its type is operator-only.
- **Writer:** `libs-server/network-events/insert-network-events.mjs` validates against the registry. It writes detector state (`network_event_detector_state`), the watermark, the events and the coverage windows in one transaction, in that order, so the sequence lock is taken last. It sets a `lock_timeout` so a stuck writer fails instead of stalling the others. Never insert into `network_events` directly.
- **Producers** (cron in `server/server-crontab`):
  - `scripts/detect-telemetry-network-events.mjs` runs every 5 minutes, 2 minutes after the telemetry import. It reads `representatives_telemetry` after its `etl_state` watermark and emits peer-address, node, version and cemented-behind events. A field counts only once it is settled, meaning one value in every snapshot of the 60-minute window. The first run seeds state and marks present conditions `first_observation`.
  - `scripts/detect-uptime-network-events.mjs` runs every 5 minutes, 3 minutes after the uptime import. It reads `representatives_uptime` samples after its `etl_state` watermark and emits `representative_offline`. A representative is offline once `REPRESENTATIVE_OFFLINE_CONFIRMATION_SAMPLE_COUNT` (2) consecutive samples show it offline: `began_at` is the first offline sample and `observed_at` the confirming one. One online sample ends it. A sample gap over 450 seconds resets the pending count. Only a representative seen online gets state, so one first seen offline opens nothing, and one absent from a sample keeps its condition open. The first run evaluates only the latest sample and opens a `first_observation` condition for each offline representative.
  - `scripts/import-uptime.mjs` skips a degraded sample (`is_uptime_sample_degraded`): nobody online, or fewer than half the representatives seen online in the last 24 hours while fewer than half the RPC sources answered. A source answers only when it lists someone; a restarting node lists nobody. A skipped sample writes nothing and fails through `report_job`, so a failure of our sources is a coverage gap, never a mass offline. A real mass outage still has the sources answering, so it is recorded at once. Skipped samples are never stored, so a source failure cannot shrink the 24-hour set it is judged against.
  - `scripts/probe-representative-rpc.mjs` runs hourly. It calls `version` and `work_peers` on port 7076 of each rep's settled addresses and emits `representative_rpc_control_enabled`. Both scripts take `--dry-run`.
  - `network-observer.mjs` is the long-lived pm2 app `network-observer` (no file watch). It joins mainnet through nano-node-light and writes the types nothing else can see: `representative_not_voting`, `node_hosts_multiple_representatives`, `block_fork_detected`, `representative_votes_conflicting` and the operator-only `peer_signature_invalid`. See Network Observer below.
- **Reads:** `GET /api/network/events` pages by `after=<sequence>` (ascending) or `before=<sequence>` (descending), newest first with neither; a consumer's next cursor is its last row's `network_event_sequence`. `GET /api/network/conditions` returns `{ network_conditions, producer_coverage }`: the open public conditions, optionally for one `representative_account`, and each producer's latest `coverage_ended_at`. Both cache for 60 seconds.
- **Developer page:** `docs/getting-started-devs/network-events-api.md` (`/getting-started-devs/network-events-api`, in the Developers menu) is the public contract for both reads, the public types and `first_observation`. Change it with any route parameter, response field or public type.
- **Operator-only:** a type with `public: false` stays in the database. Every route selects only public types. Any public dump must exclude the operator-only rows.
- **Archive:** `scripts/archive-to-postgres.mjs --delta` copies `network_events` by `network_event_sequence` and `network_event_coverage` by `network_event_coverage_sequence`, into `etl_state.watermark_sequence`; the time-watermarked tables use `etl_state.watermark_at`. The archive mirrors the VPS columns under the same names and types, without the triggers, and the delta carries every value as the server's text so sub-second instants and `numeric(39,0)` weights copy exactly.
- **Alerts tab:** it shares `common/representative-alert-rules.mjs` with the detector, so "cemented behind" has one definition. Its offline display is its own, read from the latest `is_online`, and is not `representative_offline`.
- **Tests:** `test/network-event*.test.mjs`, `test/import-uptime.online-representatives.test.mjs`, `test/network-observer.*.test.mjs` `test/archive-to-postgres.pg-escape.test.mjs` and `test/archive-to-postgres.delta.test.mjs` (creates and drops a `nano_test_archive` database beside `nano_test`).

### Network Observer

- **Code:** the entry point `network-observer.mjs` wires the detectors in `libs-server/network-observer/`. Each detector is a pure function of its state and one library event, except root resolution and the fork probe, which ask peers through the node.
- **Data directory:** `config.network_observer_data_directory`, default `/var/lib/nano-community/network-observer/`, outside the checkout so observer writes never touch the repo. It holds `spool/`, `observer-state.json` (saved every minute) and cached principal inputs and bootstrap peers.
- **Spool:** events and coverage windows go into one-minute NDJSON segments. Only closed segments drain, oldest first, through the shared writer, and a segment is deleted after its insert commits. A Postgres outage grows the spool and loses nothing.
- **Principal set:** a representative enters at 0.1% of online weight and leaves below 0.09%, where online weight is the 15-minute median `online_stake_total`, refreshed every 10 minutes from `voting_weight` and `accounts_meta_index`. The same refresh reads the representatives behind the frontier: those with an open `representative_cemented_behind` condition from the telemetry detector.
- **Not voting:** judged only for principal representatives in sync with the frontier. Being behind outranks not voting, because a node that has fallen behind votes only now and then, and its behind condition already names the problem. Not voting begins when an in-sync principal representative's last vote is over 5 minutes old. It ends once the representative has voted for 5 minutes with no gap over 5 minutes, dated to the first of those votes, so a stalled node casting a lone vote every few minutes stays one open condition. It also ends with `left_principal_set` when the representative leaves the set, or `fell_behind` when it falls behind. A representative back in sync is judged from its return, not from its last vote while behind. A representative never seen voting is judged only after the observer has watched for 5 minutes, and saved last votes are dropped after a gap longer than that.
- **Crawler:** every 5 minutes it sends confirm_req to every peer for the newest pair first final-voted at least 60 s earlier. A vote with `is_rebroadcast` false, from a reply or flooded, attributes its representative to the sending peer. Hosting settles over 30 minutes.
- **Forks and conflicts:** the fork index keeps the roots of blocks seen published or fetched by hash for 60 minutes. Each further block on a known root is a `block_fork_detected`, whose `block_source` is `published` or `requested`: the peer fields name the publisher in one case and the peer that returned the block in the other. A principal representative voting two hashes on one root under one timestamp is a conflict (`critical` when both are final). Votes per root are kept 10 minutes when final, since fork-probe replies arrive minutes later, and 3 minutes otherwise, since a representative re-votes an open election under a new timestamp each round and those records are most of a burst's memory.
- **Root resolution** (`resolve-vote-roots.mjs`): votes carry no roots, so each principal-voted hash with no known root is fetched once with nano-node-light `request_block`, 5 s after its first vote (asked at once, 11% missed because the block had not reached most peers yet), at most 64 at a time and 150 starts a second, behind a queue of 20,000 that drops its oldest hash when full. Its votes are held, one per representative and timestamp, and replayed into the conflict detector when the block arrives. A hash no peer returns is counted unresolved and not asked for again. Held votes and attempted hashes expire with the conflict detector's 10-minute retention, and nothing is saved across a restart.
- **Fork probe** (`probe-fork-votes.mjs`): once a forked root's first final vote is 60 s old, every peer gets one confirm_req carrying every hash on the root. A voting node answers for a hash it lacks with a final vote for the block it holds on that root, so each online principal names the block it settled on, and a reply contradicting an earlier vote is a conflict. Each root is probed once, and at most 10 roots a minute, so a burst of forks cannot turn into repeated sweeps of every peer.
- **Minority final votes:** the minute record counts hashes final-voted by under a quarter of the principal set, settled 60 s after their first final vote, and how many of those still have no known root (`minority_unknown_root_count`). With root resolution running that count should stay near zero; a rise means resolution is missing hashes.
- **Degraded:** under 20 handshaken peers, or under half the in-sync principal representatives voting in the last 5 minutes. Degraded suppresses not-voting begins and hosting judgments and leaves a coverage gap. After 10 minutes it raises `service_health` with dedup key `network-observer-degraded` through `/root/bin/emit-signal`, closed on recovery.
- **Health:** a `report_job` `alive` heartbeat every 5 minutes as `service:nano-community-network-observer`, with spool depth and age in its payload. A spool entry older than 15 minutes raises `network-observer-spool-backlog`. Each minute it logs one JSON line (peers, principal voting share, spool, event counts, `root_resolution`, `fork_probe`, event-loop lag, RSS) to the pm2 log. `root_resolution` holds `requested_count`, `resolved_count`, `unresolved_count` and `queue_dropped_count` (cumulative since start), `in_flight_count` and `queue_depth` (current), and `latency_p50_ms` and `latency_p99_ms` over that minute's fetches. `fork_probe` holds `probed_root_count` (cumulative), `replied_peer_count` of the last probe and `pending_root_count`.

## Network Event Subscriptions

A subscription is a standing request: filters (types, up to 25 representatives or all, the ended toggle) plus one email and up to three signed webhook destinations. An alert is one message sent for it. The store is section 16 of `db/schema.postgres.sql`; none of it is archived or granted to the reader role.

- **Worker:** `network-event-delivery.mjs`, the pm2 app of the same name. Every 15 s it reads public events after `network_event_delivery_cursor` through `select_public_network_events`, writes one `network_event_deliveries` row per matching active destination and moves the cursor in one transaction, then sends what is due. Claims lease rows for 2 minutes, so delivery is at least once. It heartbeats `alive` every 5 minutes as `service:nano-community-network-event-delivery` and reports `failure` when due work is over an hour old or the cursor is 15 minutes behind or ahead of the newest sequence.
- **Email:** a 15-minute hold-down (plus 5 minutes for detector lag) suppresses short conditions, and cadences freeze deliveries into `network_event_email_batches` (each event at most every 15 minutes, hourly, or daily at 14:00 UTC). Sending is Resend REST with the batch or account email id as `Idempotency-Key`. With no `resend_api_key`, emails stay pending and the backlog alarm fires. A permanent bounce, complaint or suppression records the address hash in `network_event_rejected_email_addresses`: alert batches and webhook notices skip it, confirmations and recovery still go, and a confirmation click clears it. A bounce maps to the address the email went to, by the hash stored on the batch or account email row, not the subscription's current address. A bounced contact-change confirmation drops the change and leaves the current address working. Account email rows are also the rate record (3 a day per address, 20 a day per requesting visitor) and outlive their subscription, so a delete never resets a cap.
- **Webhooks:** Standard Webhooks signatures (`webhook-id` is the delivery id), dual-signed for 24 hours after a rotation. Every attempt resolves the host and refuses any non-public address, then pins the socket to the vetted addresses. Retries run 1 m, 5 m, 30 m, 2 h, 6 h, 12 h, 24 h, then abandon; 3 days of failure disables the destination.
- **API:** `api/routes/network/network-event-subscriptions.mjs` under `/api/network/subscriptions`. Unsigned creates need Turnstile and a contact email; the management token travels in the `Network-Event-Subscription-Token` header and is matched by hash. `POST /signed` takes the five signed actions, with digest replay protection in `accepted_community_request_digests`. `POST /email-events` takes Resend's signed bounces ahead of the JSON parser. The CLI has `subscriptions create|list|update|delete|claim`.
- **Secrets:** tokens are stored as a SHA-256 hash for matching plus keyring ciphertext for rendering into emails. Webhook signing secrets and pending recovery addresses are keyring ciphertext too. The keyring is `network_event_delivery.webhook_signing_secret_encryption_keys`; to rotate, add a key and name it current, and the worker re-encrypts every row hourly before the old key is dropped.
- **Config:** `network_event_delivery` in `config.sample.js` lists every key.
- **Pages:** `/network-events/subscriptions/new` (the form), `/find` (manage-link recovery) and `/manage`. The manage page reads the subscription, token, confirmation and unsubscribe values from the URL fragment, built by `build_manage_url` in `common/network-event-subscriptions.mjs`, so tokens stay out of server and CDN logs.
- **Feeds:** `api/routes/network/network-events-feed.mjs` serves `/api/network/events-feed.atom` and `.json` over `select_public_network_events`, with item ids `urn:nano-community:network-event:<network_event_id>`.
- **Logs:** `pm2 logs network-event-delivery`. Lines, stored `last_attempt_error` values and the heartbeat payload never carry an address, a webhook URL or host, or a token: an unexpected error is recorded by class and code only (`describe_internal_error`), because knex inlines query bindings into its messages.
- **Deploy:** restart the app after a deploy that changes its libs or `common/`, as in Deploy step 3.
- **Docs:** `docs/getting-started-devs/network-events-api.md` and `docs/cli.md` document the subscription API, webhooks, email and feeds. Change them with any route, field or cadence.

## Representative Power Readings

The homepage "Energy a day" figure, the representatives table's Power column and the hardware data view all come from inputs each representative's operator signs. The methodology page is `docs/network-energy-usage.md`.

- **Measured reading:** `set_representative_power_reading` with exactly `energy_watt_hours` (a positive integer: the signed-message format carries only safe integers), `measurement_method` (`wall_meter` or `baseboard_management_controller`), and `measurement_started_at`/`measurement_ended_at` in epoch seconds, at least 24 hours apart and ending by `issued_at`. CLI: `update-representative-power-reading`. Validation: `libs-server/parse-representative-power-reading.mjs`.
- **Hardware report:** `set_representative_hardware` with exactly `cpu_model`, `logical_cpus`, `memory_bytes`, `storage` (`[{kind: ssd|hdd, bytes}]`), `virtualization`, `cpu_utilization_basis_points`, `utilization_window_seconds` (at least 24 hours) and `node_cpu_utilization_basis_points` (or null). CLI: `report-representative-hardware`, which collects them on the host through `cli/collect-host-hardware.mjs`. Validation: `libs-server/parse-representative-hardware.mjs`.
- **Both:** validated in `api/routes/auth/message.mjs` before the insert, and signed for an account with `accounts.representative = true`, else a 400 and no row. The message in `nano_community_messages` is the record: no projection, nothing applies it. No age cutoff and no plausibility ceiling: an operator corrects an input by signing a newer one.
- **Read path:** `libs-server/load-representative-power-inputs.mjs` picks each account's latest reading (by `measurement_ended_at`, then `issued_at`, then digest) and latest hardware report (by `issued_at`, then digest), resolving the signer through `resolve-signer-account.mjs`. `loadRepresentatives` attaches them as `power_reading` and `hardware_report`, or null.
- **Estimate:** `common/representative-hardware-power.mjs` holds the Cloud Carbon Footprint per-vCPU coefficients (vendored, Apache-2.0) and the CPU-name-to-generation rules. A CPU it cannot place gives no estimate: never substitute an average, a provider default or a typical node.
- **Per-rep power:** `get_representative_power` in `common/representative-power.mjs` returns the reading, else the hardware estimate, else `accounts.watt_hour` labeled as a CPU TDP specification, else null. The `getNetworkWattHour` selector, the `watt_hour` table column and the data-view field all call it. `accounts.watt_hour` is hand-entered and nothing writes it. The `watt_hour` key and selector name are kept, but the values are watts.
- **Figure:** `getNetworkWattHour` sums over online principal representatives and returns the reporting, measured, estimated and principal representative counts and the oldest input's date.
- **Tests:** `test/representative-power-readings.test.mjs`, `test/representative-power.test.mjs`, `test/representative-hardware-power.test.mjs` and `test/cli.collect-host-hardware.test.mjs`.

## Configuration

`config.js` is environment-aware. In production it decrypts secrets from `config.production.json` at load time by shelling out to `sops` (age envelope encryption; recipient policy in `.sops.yaml`, private identity host-only at `~/.config/sops/age/keys.txt`) — fail-closed, with no plaintext fallback. Each production host has its own gitignored `config.production.json` holding only the stanzas it uses, sealed to that host's recipient alone. The VPS holds the app's. base-storage holds `production_postgres`, `vps_postgres`, `archive_postgres` and `reddit`, with database passwords in its `~/.pgpass`. `.sops.yaml` explains how to author each. Test and development load plaintext `config.${env}.js` unchanged. `config.sample.js` shows the structure (JWT secret, DB credentials, Cloudflare token, GitHub token). To add or edit a production secret, follow [[user:guideline/homelab/sops-age-authoring.md]].

## Conventions

- Before changing how anything looks (a `.styl` file, a colour, a chart), read [STYLE.md](STYLE.md). Every colour is a light and dark role in `src/styles/variables.styl`, and `yarn check:color-literals` fails on a literal anywhere else.
- ESM throughout; `#libs-server/*` import aliases.
- Node 22 LTS target; SlowBuffer polyfill needed for Node 25.
- The site menu (`src/views/components/menu/`) renders once in the app shell; a page places its inline wordmark, search and sections with `PageNavigation`.
- A react-table page wraps `<Table>` in `.page-table__container` (`src/styles/table.styl`), the full-screen both-axes scroll box league uses. react-table attaches row loading and pinned-column sizing to that container, and an unbounded table widens the mobile layout viewport and pushes the fixed menu trigger off screen.
