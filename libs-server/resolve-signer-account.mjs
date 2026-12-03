import { seconds_to_date } from './epoch-seconds.mjs'
import { COMMUNITY_WINDOW_SECONDS } from './verify-community-request.mjs'

// The account a key acted for when it signed: a link in force at issued_at,
// otherwise the account the message names. A link counts from
// COMMUNITY_WINDOW_SECONDS before its server-time created_at, since issued_at
// is signer time. A live request passes now_seconds, so a link revoked since
// no longer counts however the signer dates the message; a stored message is
// judged at its own issued_at.
export default async function resolve_signer_account({
  connection,
  public_key,
  issued_at,
  account,
  now_seconds = issued_at
}) {
  const link = await connection('account_keys')
    .select('account')
    .where({ public_key })
    .where(
      'created_at',
      '<=',
      seconds_to_date(issued_at + COMMUNITY_WINDOW_SECONDS)
    )
    .where((query) =>
      query
        .whereNull('revoked_at')
        .orWhere(
          'revoked_at',
          '>',
          seconds_to_date(Math.max(issued_at, now_seconds))
        )
    )
    .first()
  return link ? link.account : account
}
