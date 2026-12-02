import {
  format_network_event_evidence_lines,
  format_network_event_representative_name,
  format_network_event_title
} from '#common/format-network-event-title.mjs'
import {
  ACCOUNT_EMAIL_KINDS,
  CONFIRMATION_EXPIRY_HOURS,
  TIMED_PAUSE_HOURS,
  build_confirmation_page_url,
  build_manage_url,
  build_unsubscribe_page_url
} from '#common/network-event-subscriptions.mjs'

// Renders alert emails and account emails as { subject, html, text, headers }.
// Pure: every input is passed in, so the same batch renders the same bytes on
// every retry, which Resend's idempotency key requires.

export const UNSUBSCRIBE_API_PATH =
  '/api/network/subscriptions/email-unsubscribe'

const escape_html = (value) =>
  String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')

const SEVERITY_COLORS = {
  info: '#5a6b7b',
  warning: '#b36b00',
  critical: '#b3261e'
}

const layout = ({ heading, body_html }) => `<!doctype html>
<html><body style="margin:0;padding:24px;background:#f6f7f9;font-family:-apple-system,Segoe UI,Helvetica,Arial,sans-serif;color:#1d2330">
<div style="max-width:560px;margin:0 auto;background:#ffffff;border-radius:8px;padding:24px">
<h1 style="font-size:18px;margin:0 0 16px">${escape_html(heading)}</h1>
${body_html}
</div></body></html>`

const link_html = (url, label) =>
  `<a href="${escape_html(url)}" style="color:#1f5fbf">${escape_html(label)}</a>`

const describe_filters = (subscription) => {
  const representatives = subscription.representative_accounts
    ? `${subscription.representative_accounts.length} representative${subscription.representative_accounts.length === 1 ? '' : 's'}`
    : 'all representatives'
  const types = `${subscription.network_event_types.length} event type${subscription.network_event_types.length === 1 ? '' : 's'}`
  return `${representatives}, ${types}`
}

// One alert line: severity, title, representative and evidence.
const describe_event = ({ network_event, alias_by_account }) => {
  const account = network_event.representative_account?.trim() || null
  const alias = account ? alias_by_account[account] : null
  return {
    severity: network_event.severity,
    title: format_network_event_title(network_event),
    subject_name: format_network_event_representative_name({
      representative_account: account,
      alias
    }),
    representative: account
      ? alias
        ? `${alias} (${account})`
        : account
      : null,
    evidence: format_network_event_evidence_lines(network_event).join(' · ')
  }
}

export const render_alert_email = ({
  network_events,
  network_event_subscription,
  alias_by_account = {},
  management_token,
  unsubscribe_token,
  site_url
}) => {
  const lines = network_events.map((network_event) =>
    describe_event({ network_event, alias_by_account })
  )
  const [first] = lines
  const subject =
    lines.length === 1
      ? `[${first.severity}] ${first.subject_name ? `${first.subject_name} — ` : ''}${first.title}`
      : `${lines.length} network events for your subscription`

  const id = network_event_subscription.network_event_subscription_id
  const manage_url = build_manage_url({
    site_url,
    network_event_subscription_id: id,
    management_token
  })
  const pause_url = build_manage_url({
    site_url,
    network_event_subscription_id: id,
    management_token,
    action: 'pause-24h'
  })
  const unsubscribe_url = build_unsubscribe_page_url({
    site_url,
    unsubscribe_token
  })
  const events_url = `${site_url}/network-events`
  const reason = `You get this because of your alert subscription for ${describe_filters(network_event_subscription)}.`

  const lines_html = lines
    .map(
      (line) => `<div style="border-top:1px solid #e3e6ea;padding:12px 0">
<span style="display:inline-block;padding:2px 8px;border-radius:10px;font-size:12px;color:#ffffff;background:${SEVERITY_COLORS[line.severity] ?? SEVERITY_COLORS.info}">${escape_html(line.severity)}</span>
<strong style="margin-left:6px">${escape_html(line.title)}</strong>
${line.representative ? `<div style="font-size:13px;margin-top:4px">${escape_html(line.representative)}</div>` : ''}
${line.evidence ? `<div style="font-size:13px;color:#5a6b7b;margin-top:4px">${escape_html(line.evidence)}</div>` : ''}
</div>`
    )
    .join('\n')

  const html = layout({
    heading: subject,
    body_html: `${lines_html}
<p style="margin:16px 0">${link_html(events_url, 'See every network event')}</p>
<p style="font-size:12px;color:#5a6b7b;border-top:1px solid #e3e6ea;padding-top:12px">${escape_html(reason)}<br>
${link_html(manage_url, 'Manage this subscription')} · ${link_html(pause_url, `Pause for ${TIMED_PAUSE_HOURS} h`)} · ${link_html(unsubscribe_url, 'Unsubscribe')}</p>`
  })

  const text = [
    subject,
    '',
    ...lines.flatMap((line) => [
      `[${line.severity}] ${line.title}`,
      ...(line.representative ? [line.representative] : []),
      ...(line.evidence ? [line.evidence] : []),
      ''
    ]),
    `See every network event: ${events_url}`,
    '',
    reason,
    `Manage this subscription: ${manage_url}`,
    `Pause for ${TIMED_PAUSE_HOURS} h: ${pause_url}`,
    `Unsubscribe: ${unsubscribe_url}`
  ].join('\n')

  return {
    subject,
    html,
    text,
    // RFC 8058 one-click: the mailbox provider POSTs List-Unsubscribe=One-Click
    // to this URL.
    headers: {
      'List-Unsubscribe': `<${site_url}${UNSUBSCRIBE_API_PATH}?token=${encodeURIComponent(unsubscribe_token)}>`,
      'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click'
    }
  }
}

const account_email = ({ subject, paragraphs, links }) => ({
  subject,
  html: layout({
    heading: subject,
    body_html: [
      ...paragraphs.map((paragraph) => `<p>${escape_html(paragraph)}</p>`),
      ...links.map(({ url, label }) => `<p>${link_html(url, label)}</p>`)
    ].join('\n')
  }),
  text: [
    subject,
    '',
    ...paragraphs.flatMap((paragraph) => [paragraph, '']),
    ...links.map(({ url, label }) => `${label}: ${url}`)
  ].join('\n'),
  headers: null
})

const IGNORE_NOTE =
  'If you did not ask for this, ignore this email and nothing will be sent to you.'

// subscriptions is [{ network_event_subscription, management_token,
// confirmation_token }]: one entry, except for manage-link recovery, which
// lists every subscription on the address.
export const render_account_email = ({
  account_email_kind,
  subscriptions,
  site_url
}) => {
  const manage_link = (
    { network_event_subscription, management_token },
    extra
  ) =>
    build_manage_url({
      site_url,
      network_event_subscription_id:
        network_event_subscription.network_event_subscription_id,
      management_token,
      ...extra
    })
  const [entry] = subscriptions

  switch (account_email_kind) {
    case ACCOUNT_EMAIL_KINDS.subscription_confirmation:
      return account_email({
        subject: 'Confirm your nano.community alert subscription',
        paragraphs: [
          `Confirm to start alerts for ${describe_filters(entry.network_event_subscription)}. The link works for ${CONFIRMATION_EXPIRY_HOURS} hours; an unconfirmed subscription is then deleted.`,
          'The same link manages the subscription later, so keep this email.',
          IGNORE_NOTE
        ],
        links: [
          {
            url: manage_link(entry, {
              confirmation_token: entry.confirmation_token
            }),
            label: 'Confirm and manage the subscription'
          }
        ]
      })

    case ACCOUNT_EMAIL_KINDS.contact_email_change_confirmation:
      return account_email({
        subject: 'Confirm your new alert email address',
        paragraphs: [
          `Confirm this address for your nano.community alert subscription. Until you do, alerts keep going to the previous address. The link works for ${CONFIRMATION_EXPIRY_HOURS} hours.`,
          IGNORE_NOTE
        ],
        links: [
          {
            url: build_confirmation_page_url({
              site_url,
              confirmation_token: entry.confirmation_token
            }),
            label: 'Confirm this address'
          }
        ]
      })

    case ACCOUNT_EMAIL_KINDS.manage_link_recovery:
      return account_email({
        subject: 'Your nano.community alert subscriptions',
        paragraphs: [
          'Here are the manage links for every alert subscription on this address. Links in earlier emails no longer work; unsubscribe links still do.'
        ],
        links: subscriptions.map((recovered, index) => ({
          url: manage_link(recovered),
          label: `Subscription ${index + 1}: ${describe_filters(recovered.network_event_subscription)}`
        }))
      })

    case ACCOUNT_EMAIL_KINDS.webhook_created:
      return account_email({
        subject: 'Your new webhook alert destination',
        paragraphs: [
          'A webhook was added to your nano.community alert subscription. This is a copy of its manage link. The signing secret was shown once when the webhook was added and is not in this email.'
        ],
        links: [{ url: manage_link(entry), label: 'Manage the subscription' }]
      })

    case ACCOUNT_EMAIL_KINDS.webhook_disabled_notice:
      return account_email({
        subject: 'A webhook for your alert subscription was disabled',
        paragraphs: [
          'A webhook destination on your nano.community alert subscription failed for 3 days in a row, so it was disabled. Fix the endpoint, then re-enable it from the manage page.'
        ],
        links: [{ url: manage_link(entry), label: 'Manage the subscription' }]
      })

    default:
      throw new Error(`unknown account_email_kind ${account_email_kind}`)
  }
}
