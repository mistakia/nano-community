/* global describe it */
import chai from 'chai'
import crypto from 'crypto'
import jwt from 'jsonwebtoken'

import mint_github_installation_token, {
  build_app_jwt,
  GithubAppError
} from '#libs-server/mint-github-installation-token.mjs'

const expect = chai.expect

describe('mint_github_installation_token', () => {
  it('signs an RS256 App JWT backdated for clock drift and under ten minutes', () => {
    const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', {
      modulusLength: 2048
    })
    const private_key = privateKey.export({ type: 'pkcs1', format: 'pem' })
    const now_seconds = 1_700_000_000

    const token = build_app_jwt({
      client_id: 'Iv23test',
      private_key,
      now_seconds
    })
    const claims = jwt.verify(token, publicKey, {
      algorithms: ['RS256'],
      clockTimestamp: now_seconds
    })

    expect(claims.iss).to.equal('Iv23test')
    expect(claims.iat).to.equal(now_seconds - 60)
    expect(claims.exp - now_seconds).to.be.at.most(600)
  })

  it('fails with a GithubAppError naming the missing config keys', async () => {
    let error
    try {
      await mint_github_installation_token()
    } catch (err) {
      error = err
    }

    expect(error).to.be.instanceOf(GithubAppError)
    expect(error.message).to.include('github_app.client_id')
    expect(error.message).to.include('github_app.private_key')
  })
})
