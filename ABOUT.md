---
title: nano-community Repository Graph Entry
type: text
description: >-
  Graph entry point for nano-community (nano.community site), mapping it to sibling nano repos, the
  nano-cryptocurrency task umbrella, and nano domain text docs.
base_uri: user:repository/active/nano-community/ABOUT.md
created_at: '2026-05-13T18:06:28.336Z'
entity_id: 379b9ac6-c208-4305-8b0d-ce818474d761
observations:
  - >-
    [gotcha] 2026-11-29 The MacBook's shared nano-community node_modules lacks
    mini-css-extract-plugin, so a deploy build symlinked to it fails; a worktree sandbox-install
    builds (only ed25519-blake2b fails, needing distutils).
owner_identity_uri: user:identity/trashman.md
public_read: false
relations:
  - follows [[user:guideline/directory-markdown-standards.md]]
tags:
  - user:tag/nano-community-project.md
  - user:tag/nano-cryptocurrency.md
updated_at: '2026-11-29T04:58:58.462Z'
---

## Purpose

Codebase for [nano.community](https://nano.community) — community-driven documentation, representative monitoring, and stats aggregation for the nano cryptocurrency protocol.

For public overview, see [[README.md]]. For agent-facing build, architecture, and conventions, see [[CLAUDE.md]].

## Context

Part of the nano cryptocurrency ecosystem maintained in this user-base. Sibling repos provide the protocol implementation (`nano-node-light`), ledger data tooling (`nanodb`), and the underlying crypto primitives (`ed25519-blake2b`).

## Notable Context

**Tags**:

- [[user:tag/nano-community-project.md]] — entities for this project
- [[user:tag/nano-cryptocurrency.md]] — broader nano domain

**Task directory**: [[user:task/nano-cryptocurrency/]] — umbrella tasks for the nano ecosystem (with subtasks for nano-community, nanodb, etc.).

**Sibling repositories**:

- [[user:repository/active/nano-node-light/ABOUT.md]] — lightweight nano protocol implementation
- [[user:repository/active/nanodb/ABOUT.md]] — nano ledger data tooling
- [[user:repository/active/ed25519-blake2b/ABOUT.md]] — crypto bindings used across the ecosystem

**Text directory**: [[user:text/nano-cryptocurrency/]] — nano domain knowledge.

**Governing guidelines**:

- [[user:guideline/directory-markdown-standards.md]] — structure for this file

## Community Task Board

nano.community is the web portal to the Nano community's nostr task board. The protocol is `docs/design/task-board-protocol.md`. The build and cutover are [[user:task/github/mistakia/nano-community/73-setup-initial-community-project-management-system.md]], and the relay is [[user:text/homelab/nano-community-task-board-relay.md]]. Base publishes the operator's public tasks to the board per [[user:text/base/nostr-integration.md]].

## Network Event Subscriptions

A visitor or a signed Nano account subscribes to public network events and receives them by email, hourly or daily digest, or a signed webhook, and Atom and JSON feeds carry the same events. One pm2 worker, `network-event-delivery`, follows the event cursor and sends to every matching destination. The plan is [[user:task/nano-cryptocurrency/nano-community/build-network-event-subscriptions.md]], and the public contract is `docs/getting-started-devs/network-events-api.md`.

## Block Notes

An account owner signs a `set_block_meta` message to attach a public note to a confirmed block it published, shown on the block page. `blocks_meta` is a projection of `nano_community_messages`, rebuilt by `scripts/rebuild-blocks-meta.mjs`. The operator hides a note with `scripts/hide-block-note.mjs`.

## Representative Power Readings

A representative operator signs a measured energy reading of the host (`set_representative_power_reading`), or a report of its hardware (`set_representative_hardware`) that the site turns into an estimate with the Cloud Carbon Footprint model. The latest reading, else the hardware estimate, else a hand-entered CPU TDP value, feeds the homepage energy figure and the representatives table. No general estimate stands in for a representative that reports nothing. The method is `docs/network-energy-usage.md`, and the plan is [[user:task/github/mistakia/nano-community/102-docs-document-how-the-network-tdp-energy-usage-is-calculated.md]]. Gathering readings is [[user:task/nano-cryptocurrency/nano-community/collect-principal-representative-power-readings.md]].

## Account Labels

Account aliases and tags are resolved from claims by trusted source: signed messages, admin, nano.to, nanolooker and two retired tipbot imports. The design and plan are [[user:task/nano-cryptocurrency/nano-community/build-universal-account-label-system.md]], and `CLAUDE.md` maps the code.

## Scope

**Belongs in this repo**: site code, API, content pages under `docs/`, monitoring and stats aggregation, schema migrations.

**Belongs elsewhere**:

- Protocol implementation → `nano-node-light/`
- Ledger data extraction and formats → `nanodb/`
- Crypto primitives → `ed25519-blake2b/`
- Open work → `task/nano-cryptocurrency/`
