import crypto from 'crypto'

import config from '#config'

// Tokens, hashes, keyed HMACs and keyring encryption for network event
// subscriptions. A token is 32 random bytes in base64url. It is matched by
// its SHA-256 and kept as keyring ciphertext only where an email must carry
// it again. Keyring values read '<key id>:<base64url iv | tag | ciphertext>'
// (AES-256-GCM), so a row names the key that decrypts it.

const IV_BYTES = 12
const TAG_BYTES = 16

const get_delivery_config = () => config.network_event_delivery || {}

export const generate_subscription_token = () =>
  crypto.randomBytes(32).toString('base64url')

export const hash_subscription_token = (token) =>
  crypto.createHash('sha256').update(token).digest('hex')

const hmac_with_visitor_hash_key = (value) => {
  const { visitor_hash_key } = get_delivery_config()
  if (!visitor_hash_key) {
    throw new Error('network_event_delivery.visitor_hash_key is not configured')
  }
  return crypto
    .createHmac('sha256', visitor_hash_key)
    .update(value)
    .digest('hex')
}

export const normalize_email_address = (email_address) =>
  email_address.trim().toLowerCase()

export const hash_email_address = (email_address) =>
  hmac_with_visitor_hash_key(`email:${normalize_email_address(email_address)}`)

export const hash_visitor_address = (ip_address) =>
  hmac_with_visitor_hash_key(`visitor:${ip_address}`)

const get_keyring = () => {
  const {
    webhook_signing_secret_encryption_keys: keys = {},
    webhook_signing_secret_encryption_key_id: current_key_id
  } = get_delivery_config()
  return { keys, current_key_id }
}

const get_key = ({ keys, key_id }) => {
  const encoded = keys[key_id]
  if (!encoded) throw new Error(`encryption key ${key_id} is not configured`)
  const key = Buffer.from(encoded, 'base64')
  if (key.length !== 32)
    throw new Error(`encryption key ${key_id} is not 32 bytes`)
  return key
}

export const encrypt_with_keyring = (plaintext) => {
  const { keys, current_key_id } = get_keyring()
  const key = get_key({ keys, key_id: current_key_id })
  const iv = crypto.randomBytes(IV_BYTES)
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv)
  const ciphertext = Buffer.concat([
    cipher.update(plaintext, 'utf8'),
    cipher.final()
  ])
  const sealed = Buffer.concat([iv, cipher.getAuthTag(), ciphertext])
  return `${current_key_id}:${sealed.toString('base64url')}`
}

export const decrypt_with_keyring = (encrypted) => {
  const separator = encrypted.indexOf(':')
  if (separator < 1) throw new Error('keyring value has no key id')
  const key_id = encrypted.slice(0, separator)
  const sealed = Buffer.from(encrypted.slice(separator + 1), 'base64url')
  const key = get_key({ keys: get_keyring().keys, key_id })
  const decipher = crypto.createDecipheriv(
    'aes-256-gcm',
    key,
    sealed.subarray(0, IV_BYTES)
  )
  decipher.setAuthTag(sealed.subarray(IV_BYTES, IV_BYTES + TAG_BYTES))
  return Buffer.concat([
    decipher.update(sealed.subarray(IV_BYTES + TAG_BYTES)),
    decipher.final()
  ]).toString('utf8')
}

// A keyring value under the current key: unchanged when it already is, else
// decrypted under its own key and sealed again. Rotation adds a key, names it
// current, lets the worker re-encrypt every row, then drops the old key.
export const reencrypt_with_current_key = (encrypted) =>
  encrypted.startsWith(`${get_keyring().current_key_id}:`)
    ? encrypted
    : encrypt_with_keyring(decrypt_with_keyring(encrypted))

// Every keyring column, by table and primary key.
export const KEYRING_COLUMNS = [
  {
    table: 'network_event_subscriptions',
    id_column: 'network_event_subscription_id',
    columns: [
      'management_token_encrypted',
      'unsubscribe_token_encrypted',
      'confirmation_token_encrypted'
    ]
  },
  {
    table: 'network_event_subscription_destinations',
    id_column: 'network_event_subscription_destination_id',
    columns: [
      'webhook_signing_secret_encrypted',
      'previous_webhook_signing_secret_encrypted'
    ]
  },
  {
    table: 'network_event_account_emails',
    id_column: 'network_event_account_email_id',
    columns: ['recovery_email_address_encrypted']
  }
]

// Re-encrypts every value sealed under a key other than the current one,
// `limit` rows per query and at most `max_rounds` queries per column, so one
// call drains a rotation of any likely size. Returns how many values it
// rewrote.
export const reencrypt_keyring_columns = async ({
  db,
  limit = 500,
  max_rounds = 20
}) => {
  const prefix = `${get_keyring().current_key_id}:`
  let reencrypted_count = 0
  for (const { table, id_column, columns } of KEYRING_COLUMNS) {
    for (const column of columns) {
      for (let round = 0; round < max_rounds; round++) {
        const rows = await db(table)
          .whereNotNull(column)
          .whereRaw('left(??, ?) <> ?', [column, prefix.length, prefix])
          .select(id_column, column)
          .limit(limit)
        for (const row of rows) {
          await db(table)
            .where({ [id_column]: row[id_column], [column]: row[column] })
            .update({ [column]: reencrypt_with_current_key(row[column]) })
          reencrypted_count += 1
        }
        if (rows.length < limit) break
      }
    }
  }
  return { reencrypted_count }
}
