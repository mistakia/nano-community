/* global describe it */
// base-secret-scan: declared-fixture
// The tokens below are placeholder strings, not credentials.
import chai from 'chai'

import {
  render_account_email,
  render_alert_email
} from '#libs-server/network-event-subscriptions/render-network-event-email.mjs'
import { parse_manage_fragment } from '#common/network-event-subscriptions.mjs'

const expect = chai.expect

const SITE_URL = 'https://nano.community'
const ACCOUNT = `nano_3${'1'.repeat(59)}`
const SUBSCRIPTION_ID = '11111111-2222-4333-8444-555555555555'
const MANAGEMENT_TOKEN = 'management-token-value'
const UNSUBSCRIBE_TOKEN = 'unsubscribe-token-value'

const subscription = {
  network_event_subscription_id: SUBSCRIPTION_ID,
  representative_accounts: [ACCOUNT],
  network_event_types: ['representative_offline', 'block_fork_detected']
}

const offline = (began_at) => ({
  network_event_id: `${began_at}`.padStart(64, '0'),
  network_event_type: 'representative_offline',
  network_event_phase: 'began',
  severity: 'warning',
  representative_account: ACCOUNT,
  evidence: { began_at },
  observed_at: began_at
})

const render = (
  network_events,
  alias_by_account = { [ACCOUNT]: 'Rep <One>' }
) =>
  render_alert_email({
    network_events,
    network_event_subscription: subscription,
    alias_by_account,
    management_token: MANAGEMENT_TOKEN,
    unsubscribe_token: UNSUBSCRIBE_TOKEN,
    site_url: SITE_URL
  })

const links_of = (html) =>
  [...html.matchAll(/href="([^"]+)"/g)].map((match) =>
    match[1].replace(/&amp;/g, '&')
  )

describe('network event email rendering', () => {
  it('renders a single-event alert', () => {
    const email = render([offline(1767225600)])
    expect(email.subject).to.equal('[warning] Rep <One> — Offline began')
    expect(email.text).to.include('Rep <One> (' + ACCOUNT + ')')
    expect(email.text).to.include('began_at: 2026-01-01 00:00:00 UTC')
    expect(email.text).to.include(
      'You get this because of your alert subscription for 1 representative, 2 event types.'
    )
  })

  it('escapes the HTML', () => {
    const email = render([offline(1767225600)])
    expect(email.html).to.include('Rep &lt;One&gt;')
    expect(email.html).to.not.include('Rep <One>')
  })

  it('renders a five-event digest', () => {
    const events = [1, 2, 3, 4, 5].map((index) =>
      offline(1767225600 + index * 60)
    )
    const email = render(events, {})
    expect(email.subject).to.equal('5 network events for your subscription')
    expect(email.text.match(/\[warning\] Offline began/g)).to.have.length(5)
    expect(email.text).to.include(ACCOUNT)
  })

  it('names a network-wide event without a representative', () => {
    const email = render([
      {
        network_event_id: 'f'.repeat(64),
        network_event_type: 'block_fork_detected',
        network_event_phase: 'occurred',
        severity: 'warning',
        representative_account: null,
        evidence: { root: 'r', block_hash: 'h' },
        observed_at: 1767225600
      }
    ])
    expect(email.subject).to.equal('[warning] Block fork')
  })

  it('sets the one-click unsubscribe headers', () => {
    const { headers } = render([offline(1767225600)])
    expect(headers['List-Unsubscribe']).to.equal(
      `<${SITE_URL}/api/network/subscriptions/email-unsubscribe?token=${UNSUBSCRIBE_TOKEN}>`
    )
    expect(headers['List-Unsubscribe-Post']).to.equal(
      'List-Unsubscribe=One-Click'
    )
  })

  it('carries the manage and pause tokens only in the fragment', () => {
    const { html } = render([offline(1767225600)])
    const page_links = links_of(html).filter((link) =>
      link.startsWith(`${SITE_URL}/network-events/subscriptions/manage`)
    )
    expect(page_links).to.have.length(3)
    for (const link of page_links) {
      const [before_fragment, fragment] = link.split('#')
      expect(before_fragment).to.not.include(MANAGEMENT_TOKEN)
      expect(before_fragment).to.not.include(UNSUBSCRIBE_TOKEN)
      expect(fragment).to.be.a('string')
    }
    const fragments = page_links.map((link) =>
      parse_manage_fragment(link.split('#')[1])
    )
    expect(fragments).to.deep.include({
      subscription: SUBSCRIPTION_ID,
      token: MANAGEMENT_TOKEN
    })
    expect(fragments).to.deep.include({
      subscription: SUBSCRIPTION_ID,
      token: MANAGEMENT_TOKEN,
      action: 'pause-24h'
    })
    expect(fragments).to.deep.include({ unsubscribe: UNSUBSCRIBE_TOKEN })
  })

  it('renders the same bytes for a retried batch', () => {
    const events = [offline(1767225600), offline(1767225660)]
    expect(render(events)).to.deep.equal(render(events))
  })

  describe('account emails', () => {
    const entry = {
      network_event_subscription: subscription,
      management_token: MANAGEMENT_TOKEN,
      confirmation_token: 'confirmation-token-value'
    }

    for (const [account_email_kind, subject, fragment_keys] of [
      [
        'subscription_confirmation',
        'Confirm your nano.community alert subscription',
        ['subscription', 'token', 'confirmation']
      ],
      [
        'contact_email_change_confirmation',
        'Confirm your new alert email address',
        ['subscription', 'token', 'confirmation']
      ],
      [
        'manage_link_recovery',
        'Your nano.community alert subscriptions',
        ['subscription', 'token']
      ],
      [
        'webhook_created',
        'Your new webhook alert destination',
        ['subscription', 'token']
      ],
      [
        'webhook_disabled_notice',
        'A webhook for your alert subscription was disabled',
        ['subscription', 'token']
      ]
    ]) {
      it(`renders ${account_email_kind}`, () => {
        const email = render_account_email({
          account_email_kind,
          subscriptions: [entry],
          site_url: SITE_URL
        })
        expect(email.subject).to.equal(subject)
        expect(email.headers).to.equal(null)
        const [link] = links_of(email.html)
        const [before_fragment, fragment] = link.split('#')
        expect(before_fragment).to.equal(
          `${SITE_URL}/network-events/subscriptions/manage`
        )
        expect(Object.keys(parse_manage_fragment(fragment))).to.deep.equal(
          fragment_keys
        )
        expect(email.text).to.include(link)
      })
    }

    it('lists every subscription in a recovery email', () => {
      const email = render_account_email({
        account_email_kind: 'manage_link_recovery',
        subscriptions: [entry, { ...entry, management_token: 'second-token' }],
        site_url: SITE_URL
      })
      expect(links_of(email.html)).to.have.length(2)
      expect(email.text).to.include('second-token')
    })
  })
})
