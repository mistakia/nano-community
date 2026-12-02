module.exports = {
  discord_authorization: '', // user authorization header bearer token

  port: 8085, // api port

  // jwt token config
  jwt: {
    secret: 'xxxxx',
    algorithms: ['HS256'],
    credentials_required: false
  },

  url: '', // url

  // VPS production database -- consumed by db/index.mjs (the app's single
  // Knex instance).
  production_postgres: {
    client: 'pg',
    connection: {
      host: '127.0.0.1',
      port: 5432,
      user: 'nano_production_app',
      password: '',
      database: 'nano_production'
    },
    pool: {
      min: 2,
      max: 20
    }
  },

  // Storage-side: VPS PG via the autossh tunnel (nano-community-vps-pg-tunnel
  // forwards localhost:15432 -> nano.community:5432). Read-only role; consumed
  // by scripts/archive-to-postgres.mjs delta-mode after VPS cutover.
  vps_postgres: {
    client: 'pg',
    connection: {
      host: '127.0.0.1',
      port: 15432,
      user: 'nano_production_reader',
      password: '',
      database: 'nano_production'
    }
  },

  // Archive PG on database-server (see schema.archive.postgres.sql). Consumed
  // by the scripts/archive-to-postgres.mjs writer.
  archive_postgres: {
    client: 'pg',
    connection: {
      host: 'database',
      port: 5432,
      user: 'nano_archive_writer',
      password: '',
      database: 'nano_community_archive'
    }
  },

  // Reddit app-only OAuth (client_credentials) for scripts/import-subreddit.mjs.
  // In production on the storage host these are decrypted lazily from the
  // host-local sops/age file config.reddit.sops.json; this stanza is the shape
  // reference and a dev override. user_agent must be unique + descriptive per
  // Reddit's format: platform:app-id:version (by /u/username).
  reddit: {
    client_id: '',
    client_secret: '',
    user_agent: 'linux:nano.community-subreddit-import:v1 (by /u/username)'
  },

  nanodb_api: '',
  nanodb_api_experimental: '',
  trusted_addresses: [],
  rpc_addresses: [],

  // Spool, saved detector state and cached inputs of network-observer.mjs.
  // Keep it outside the checkout: the site server's pm2 file watch restarts
  // it on any write inside.
  network_observer_data_directory: '/var/lib/nano-community/network-observer',

  // Network event subscriptions: the network-event-delivery worker and the
  // /api/network/subscriptions routes. Production values are sealed in
  // config.production.json. With resend_api_key empty the worker leaves alert
  // and account emails pending, which its backlog alarm surfaces.
  network_event_delivery: {
    resend_api_key: '', // sending key restricted to alerts.nano.community
    resend_webhook_signing_secret: '', // whsec_ secret of the Resend event webhook
    email_from_address: 'nano.community alerts <alerts@alerts.nano.community>',
    site_url: 'https://nano.community',
    turnstile_secret_key: '',
    // key id -> base64 32-byte AES-256-GCM key. Encrypts webhook signing
    // secrets, subscription tokens and pending recovery addresses. Rotate by
    // adding a key and naming it current; the worker re-encrypts rows, then
    // the old key is dropped.
    webhook_signing_secret_encryption_keys: {},
    webhook_signing_secret_encryption_key_id: '',
    visitor_hash_key: '' // HMAC key for the visitor IP and email-address hashes
  }
}
