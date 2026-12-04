// Path (not the key) to this host's mode-0600 age identity, which
// config.js exports to `sops` to decrypt config.production.json. Its own
// identity (not the shared /root/.config-encryption-key) — resolving the
// fleet-vs-nano keyfile-path collision. sops/age migration, Phase C.
const SOPS_AGE_KEY_FILE = '/root/.config/sops/age/keys.txt'

module.exports = {
  apps: [
    {
      // The site and API. No file watch: watching the checkout restarted
      // production on every git command run in it (`git status` writes
      // .git/index.lock), dropping requests and the in-process cache. A deploy
      // restarts it by name.
      name: 'server',
      script: 'server.mjs',
      watch: false,
      env_production: {
        NODE_ENV: 'production',
        SOPS_AGE_KEY_FILE
      },
      max_memory_restart: '2G'
    },
    {
      // The long-lived nano-node-light observer. No file watch: its spool and
      // state live outside the checkout, and a deploy restarts it by name.
      name: 'network-observer',
      script: 'network-observer.mjs',
      watch: false,
      env_production: {
        NODE_ENV: 'production',
        SOPS_AGE_KEY_FILE,
        // report_job sends the heartbeat only when BASE_API_URL is set.
        BASE_API_URL: 'https://base.tint.space',
        BASE_MACHINE_SLUG: 'nano-community'
      },
      max_memory_restart: '1G',
      // time to save state and drain the spool on stop
      kill_timeout: 15000
    },
    {
      // Network event subscription delivery. No file watch: a deploy
      // restarts it by name.
      name: 'network-event-delivery',
      script: 'network-event-delivery.mjs',
      watch: false,
      env_production: {
        NODE_ENV: 'production',
        SOPS_AGE_KEY_FILE,
        BASE_API_URL: 'https://base.tint.space',
        BASE_MACHINE_SLUG: 'nano-community'
      },
      max_memory_restart: '512M',
      // time for an in-flight cycle to finish its sends (each webhook times
      // out after 10 s; emails send one after another)
      kill_timeout: 120000
    }
  ]
}
