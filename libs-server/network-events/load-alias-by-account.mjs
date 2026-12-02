// The alias of each representative the events name, keyed by account, for
// alert emails and the feeds. Accounts without an alias are left out.
export default async function load_alias_by_account({ db, network_events }) {
  const accounts = [
    ...new Set(
      network_events
        .map((network_event) => network_event.representative_account?.trim())
        .filter(Boolean)
    )
  ]
  if (!accounts.length) return {}
  const rows = await db('accounts')
    .whereIn('account', accounts)
    .whereNotNull('alias')
    .select('account', 'alias')
  return Object.fromEntries(rows.map((row) => [row.account.trim(), row.alias]))
}
