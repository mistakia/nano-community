/* global describe before beforeEach after afterEach it */
import chai from 'chai'

import config from '#config'
import knex from '#db'
import {
  decrypt_with_keyring,
  encrypt_with_keyring,
  generate_subscription_token,
  hash_email_address,
  hash_subscription_token,
  reencrypt_keyring_columns,
  reencrypt_with_current_key
} from '#libs-server/network-event-subscriptions/network-event-subscription-secrets.mjs'
import { mochaGlobalSetup } from './global.mjs'
import {
  insert_test_subscription,
  reset_network_event_subscriptions
} from './utils/network-event-subscription-fixtures.mjs'

const expect = chai.expect

const delivery_config = config.network_event_delivery
const ORIGINAL_KEY_ID = delivery_config.webhook_signing_secret_encryption_key_id

const throws = (fn) => {
  try {
    fn()
  } catch (error) {
    return error
  }
  return null
}

describe('network event subscription secrets', () => {
  afterEach(() => {
    delivery_config.webhook_signing_secret_encryption_key_id = ORIGINAL_KEY_ID
  })

  it('round-trips a value through the keyring', () => {
    const sealed = encrypt_with_keyring('whsec_example')
    expect(sealed.startsWith(`${ORIGINAL_KEY_ID}:`)).to.equal(true)
    expect(sealed).to.not.include('whsec_example')
    expect(decrypt_with_keyring(sealed)).to.equal('whsec_example')
  })

  it('fails under the wrong key and on a tampered value', () => {
    const sealed = encrypt_with_keyring('value')
    const [, body] = sealed.split(':')
    expect(throws(() => decrypt_with_keyring(`test_key_2:${body}`))).to.be.an(
      'error'
    )
    const bytes = Buffer.from(body, 'base64url')
    bytes[bytes.length - 1] ^= 1
    expect(
      throws(() =>
        decrypt_with_keyring(
          `${ORIGINAL_KEY_ID}:${bytes.toString('base64url')}`
        )
      )
    ).to.be.an('error')
    expect(throws(() => decrypt_with_keyring('unknown_key:abc'))).to.be.an(
      'error'
    )
  })

  it('decrypts a value written under an older key and re-encrypts it to the current key', () => {
    const older = encrypt_with_keyring('rotated')
    delivery_config.webhook_signing_secret_encryption_key_id = 'test_key_2'
    expect(decrypt_with_keyring(older)).to.equal('rotated')
    const current = reencrypt_with_current_key(older)
    expect(current.startsWith('test_key_2:')).to.equal(true)
    expect(decrypt_with_keyring(current)).to.equal('rotated')
    expect(reencrypt_with_current_key(current)).to.equal(current)
  })

  it('hashes tokens and normalised email addresses', () => {
    const token = generate_subscription_token()
    expect(token).to.match(/^[A-Za-z0-9_-]{43}$/)
    expect(hash_subscription_token(token)).to.match(/^[0-9a-f]{64}$/)
    expect(hash_email_address(' Someone@Example.com ')).to.equal(
      hash_email_address('someone@example.com')
    )
  })

  describe('keyring rotation in the store', () => {
    before(mochaGlobalSetup)
    beforeEach(reset_network_event_subscriptions)
    after(reset_network_event_subscriptions)

    it('re-encrypts every keyring column to the current key', async () => {
      await insert_test_subscription({
        destinations: [{ delivery_channel: 'webhook' }]
      })
      delivery_config.webhook_signing_secret_encryption_key_id = 'test_key_2'
      const first = await reencrypt_keyring_columns({ db: knex })
      expect(first.reencrypted_count).to.equal(3)
      const second = await reencrypt_keyring_columns({ db: knex })
      expect(second.reencrypted_count).to.equal(0)
      const destination = await knex(
        'network_event_subscription_destinations'
      ).first()
      expect(
        destination.webhook_signing_secret_encrypted.startsWith('test_key_2:')
      ).to.equal(true)
      expect(
        decrypt_with_keyring(destination.webhook_signing_secret_encrypted)
      ).to.match(/^whsec_/)
    })

    it('re-encrypts more rows than one query takes in a single call', async () => {
      await insert_test_subscription()
      await insert_test_subscription()
      delivery_config.webhook_signing_secret_encryption_key_id = 'test_key_2'
      const first = await reencrypt_keyring_columns({ db: knex, limit: 1 })
      expect(first.reencrypted_count).to.equal(4)
      const second = await reencrypt_keyring_columns({ db: knex, limit: 1 })
      expect(second.reencrypted_count).to.equal(0)
    })
  })
})
