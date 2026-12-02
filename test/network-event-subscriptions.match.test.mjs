/* global describe it */
import chai from 'chai'

import match_network_event_subscription, {
  match_network_event_filters
} from '#libs-server/network-event-subscriptions/match-network-event-subscription.mjs'

const expect = chai.expect

const WATCHED_ACCOUNT = `nano_3${'1'.repeat(59)}`
const OTHER_ACCOUNT = `nano_3${'3'.repeat(59)}`

const subscription = (overrides = {}) => ({
  subscription_status: 'active',
  representative_accounts: null,
  network_event_types: ['representative_offline', 'block_fork_detected'],
  include_condition_ended_events: true,
  ...overrides
})

const active_destination = { destination_status: 'active' }

const offline = (overrides = {}) => ({
  network_event_type: 'representative_offline',
  network_event_phase: 'began',
  representative_account: WATCHED_ACCOUNT,
  evidence: { began_at: 1000 },
  ...overrides
})

const fork = {
  network_event_type: 'block_fork_detected',
  network_event_phase: 'occurred',
  representative_account: null,
  evidence: { root: 'a', block_hash: 'b' }
}

const matches = (network_event_subscription, network_event) =>
  match_network_event_subscription({
    network_event_subscription,
    network_event_subscription_destination: active_destination,
    network_event
  })

describe('network event subscription matching', () => {
  it('matches a listed type and refuses an unlisted one', () => {
    expect(matches(subscription(), offline())).to.equal(true)
    expect(
      matches(
        subscription({ network_event_types: ['block_fork_detected'] }),
        offline()
      )
    ).to.equal(false)
  })

  it('matches every representative when the filter is null', () => {
    expect(
      matches(
        subscription(),
        offline({ representative_account: OTHER_ACCOUNT })
      )
    ).to.equal(true)
  })

  it('matches only the listed representatives when the filter is set', () => {
    const filtered = subscription({
      representative_accounts: [WATCHED_ACCOUNT]
    })
    expect(matches(filtered, offline())).to.equal(true)
    expect(
      matches(filtered, offline({ representative_account: OTHER_ACCOUNT }))
    ).to.equal(false)
  })

  it('passes a network-wide event through a representative filter', () => {
    const filtered = subscription({
      representative_accounts: [WATCHED_ACCOUNT]
    })
    expect(matches(filtered, fork)).to.equal(true)
  })

  it('refuses an ended event when the ended toggle is off', () => {
    const ended = offline({ network_event_phase: 'ended' })
    expect(matches(subscription(), ended)).to.equal(true)
    expect(
      matches(subscription({ include_condition_ended_events: false }), ended)
    ).to.equal(false)
  })

  it('never matches a first_observation began row but matches its ended row', () => {
    const evidence = { began_at: 1000, first_observation: true }
    expect(matches(subscription(), offline({ evidence }))).to.equal(false)
    expect(
      matches(
        subscription(),
        offline({ network_event_phase: 'ended', evidence })
      )
    ).to.equal(true)
  })

  it('applies every filter together', () => {
    const combined = subscription({
      representative_accounts: [WATCHED_ACCOUNT],
      network_event_types: ['representative_offline'],
      include_condition_ended_events: false
    })
    expect(matches(combined, offline())).to.equal(true)
    expect(
      matches(combined, offline({ network_event_phase: 'ended' }))
    ).to.equal(false)
    expect(
      matches(combined, offline({ representative_account: OTHER_ACCOUNT }))
    ).to.equal(false)
    expect(matches(combined, fork)).to.equal(false)
  })

  it('never matches a non-active subscription or destination', () => {
    for (const subscription_status of ['pending_confirmation', 'paused']) {
      expect(
        matches(subscription({ subscription_status }), offline())
      ).to.equal(false)
    }
    for (const destination_status of [
      'paused',
      'disabled_after_failures',
      'disabled_after_email_rejection'
    ]) {
      expect(
        match_network_event_subscription({
          network_event_subscription: subscription(),
          network_event_subscription_destination: { destination_status },
          network_event: offline()
        })
      ).to.equal(false)
    }
  })

  it('never matches an operator-only type even when listed', () => {
    expect(
      match_network_event_filters({
        ...subscription({ network_event_types: ['not_a_public_type'] }),
        network_event: offline({ network_event_type: 'not_a_public_type' })
      })
    ).to.equal(false)
  })
})
