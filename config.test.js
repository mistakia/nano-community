module.exports = {
  discordAuthorization: '',

  port: Number(process.env.NANO_TEST_API_PORT || 8085),

  jwt: {
    secret: 'xxxxx',
    algorithms: ['HS256'],
    credentialsRequired: false
  },

  url: '',

  production_postgres: {
    client: 'pg',
    connection: {
      host: '127.0.0.1',
      port: Number(process.env.NANO_TEST_PG_PORT || 5432),
      user: 'postgres',
      database: 'nano_test'
    }
  },

  nanodbAPI: '',
  nanodbAPI_experimental: '',
  trustedAddresses: ['http://nano:7076'],
  rpcAddresses: ['http://nano:7076'],
  network_observer_data_directory: '/tmp/nano-community-network-observer-test',

  network_event_delivery: {
    resend_api_key: '',
    resend_webhook_signing_secret: '',
    email_from_address: 'nano.community alerts <alerts@alerts.nano.community>',
    site_url: 'https://nano.community',
    // Cloudflare's documented always-pass Turnstile test secret.
    turnstile_secret_key: '1x0000000000000000000000000000000AA',
    // Test-only keys: 32 bytes of 0x01 and 0x02.
    webhook_signing_secret_encryption_keys: {
      test_key_1: Buffer.alloc(32, 1).toString('base64'),
      test_key_2: Buffer.alloc(32, 2).toString('base64')
    },
    webhook_signing_secret_encryption_key_id: 'test_key_1',
    visitor_hash_key: 'test-visitor-hash-key'
  }
}
