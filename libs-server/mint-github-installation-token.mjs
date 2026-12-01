import jwt from 'jsonwebtoken'

import config from '#config'

const GITHUB_API = 'https://api.github.com'

// GitHub rejects an App JWT whose exp is more than ten minutes out.
const APP_JWT_LIFETIME_SECONDS = 9 * 60

// Backdated because GitHub checks iat against its own clock: a host a few
// seconds fast would otherwise get a 401 that reads as a bad key.
const APP_JWT_CLOCK_DRIFT_SECONDS = 60

export class GithubAppError extends Error {
  constructor(message, { status = null } = {}) {
    super(message)
    this.name = 'GithubAppError'
    this.status = status
  }
}

const read_app_config = () => {
  const { client_id, installation_id, private_key } = config.github_app || {}
  const missing = [
    ['client_id', client_id],
    ['installation_id', installation_id],
    ['private_key', private_key]
  ]
    .filter(([, value]) => !value)
    .map(([key]) => `github_app.${key}`)

  if (missing.length) {
    throw new GithubAppError(
      `GitHub App config unavailable: ${missing.join(', ')}`
    )
  }

  return { client_id, installation_id, private_key }
}

export const build_app_jwt = ({ client_id, private_key, now_seconds }) => {
  const issued_at =
    (now_seconds ?? Math.floor(Date.now() / 1000)) - APP_JWT_CLOCK_DRIFT_SECONDS

  return jwt.sign(
    {
      iat: issued_at,
      exp: issued_at + APP_JWT_LIFETIME_SECONDS,
      iss: client_id
    },
    private_key,
    { algorithm: 'RS256' }
  )
}

// Mints a one-hour installation token for the nano-community-importer App
// (Discussions and Metadata read on mistakia/nano-community). The token is
// returned, never logged and never persisted. Every failure throws a
// GithubAppError so the calling job reports a failed run.
const mint_github_installation_token = async ({ timeout_ms = 30000 } = {}) => {
  const { client_id, installation_id, private_key } = read_app_config()
  const app_jwt = build_app_jwt({ client_id, private_key })

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeout_ms)

  try {
    const response = await fetch(
      `${GITHUB_API}/app/installations/${installation_id}/access_tokens`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${app_jwt}`,
          Accept: 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2022-11-28',
          'User-Agent': 'nano-community-importer'
        },
        signal: controller.signal
      }
    )

    if (!response.ok) {
      // 401 is usually clock drift or a deleted key; 404 is an installation
      // id that no longer resolves.
      const body = await response.text().catch(() => '')
      throw new GithubAppError(
        `GitHub App installation token request failed: ${response.status} ${body.slice(0, 200)}`,
        { status: response.status }
      )
    }

    const { token, expires_at } = await response.json()
    return { token, expires_at }
  } catch (error) {
    if (error instanceof GithubAppError) throw error
    if (error.name === 'AbortError') {
      throw new GithubAppError(
        `GitHub App installation token request timed out after ${timeout_ms}ms`
      )
    }
    throw new GithubAppError(
      `GitHub App installation token request could not reach GitHub: ${error.message}`
    )
  } finally {
    clearTimeout(timer)
  }
}

export default mint_github_installation_token
