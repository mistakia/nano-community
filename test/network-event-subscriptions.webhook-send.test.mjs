/* global describe before after it */
import chai from 'chai'
import { execFileSync } from 'child_process'
import fs from 'fs'
import https from 'https'
import os from 'os'
import path from 'path'

import knex from '#db'
import {
  send_network_event_webhook,
  send_network_event_webhook_test
} from '#libs-server/network-event-subscriptions/send-network-event-webhook.mjs'
import {
  generate_webhook_signing_secret,
  verify_standard_webhook
} from '#libs-server/network-event-subscriptions/sign-standard-webhook.mjs'
import { encrypt_with_keyring } from '#libs-server/network-event-subscriptions/network-event-subscription-secrets.mjs'
import { mochaGlobalSetup } from './global.mjs'

const expect = chai.expect

const HOSTNAME = 'hooks.example.com'

// A self-signed certificate for HOSTNAME, made for this run only.
const create_certificate = () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'webhook-send-'))
  const key_file = path.join(directory, 'key.pem')
  const certificate_file = path.join(directory, 'certificate.pem')
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'ec',
      '-pkeyopt',
      'ec_paramgen_curve:prime256v1',
      '-nodes',
      '-days',
      '1',
      '-subj',
      `/CN=${HOSTNAME}`,
      '-addext',
      `subjectAltName=DNS:${HOSTNAME}`,
      '-keyout',
      key_file,
      '-out',
      certificate_file
    ],
    { stdio: 'ignore' }
  )
  const certificate = {
    key: fs.readFileSync(key_file),
    cert: fs.readFileSync(certificate_file)
  }
  fs.rmSync(directory, { recursive: true, force: true })
  return certificate
}

describe('webhook sending', () => {
  let server
  let port
  let certificate
  let respond = (req, res) => res.writeHead(204).end()
  let received = []
  let redirect_target_hits = 0
  const secret = generate_webhook_signing_secret()

  const destination = {
    webhook_url: `https://${HOSTNAME}/nano?channel=alerts`,
    webhook_signing_secret_encrypted: encrypt_with_keyring(secret),
    previous_webhook_signing_secret_encrypted: null,
    previous_webhook_signing_secret_expires_at: null
  }
  const network_event = {
    network_event_id: 'a'.repeat(64),
    network_event_type: 'representative_offline',
    network_event_phase: 'began'
  }

  // Pins every request to the local server; the address vetting itself has
  // its own spec.
  const resolve_address = async ({ webhook_url }) => ({
    url: new URL(webhook_url),
    hostname: HOSTNAME,
    port,
    addresses: [{ address: '127.0.0.1', family: 4 }]
  })
  const post_options = () => ({
    resolve_address,
    agent: new https.Agent({ ca: certificate.cert, keepAlive: false })
  })

  before(async () => {
    await mochaGlobalSetup()
    certificate = create_certificate()
    server = https.createServer(certificate, (req, res) => {
      if (req.url === '/redirect-target') {
        redirect_target_hits += 1
        return res.writeHead(200).end()
      }
      let body = ''
      req.on('data', (chunk) => (body += chunk))
      req.on('end', () => {
        received.push({
          headers: req.headers,
          body,
          path: req.url,
          servername: req.socket.servername
        })
        respond(req, res)
      })
    })
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
    port = server.address().port
  })

  after(() => server.close())

  const send = (overrides = {}) =>
    send_network_event_webhook({
      network_event_delivery_id: 'delivery-1',
      network_event_subscription_destination: destination,
      network_event,
      ...post_options(),
      ...overrides
    })

  it('marks a 2xx delivered and keeps the status code', async () => {
    received = []
    respond = (req, res) => res.writeHead(202).end('accepted')
    const result = await send()
    expect(result.outcome).to.equal('delivered')
    expect(result.response_status_code).to.equal(202)
  })

  it('sends headers that verify, with SNI and Host as the hostname', async () => {
    received = []
    respond = (req, res) => res.writeHead(204).end()
    await send()
    const [request] = received
    expect(request.servername).to.equal(HOSTNAME)
    expect(request.headers.host).to.equal(`${HOSTNAME}:${port}`)
    expect(request.path).to.equal('/nano?channel=alerts')
    expect(request.headers['webhook-id']).to.equal('delivery-1')
    expect(
      verify_standard_webhook({
        secret,
        headers: request.headers,
        payload: request.body
      })
    ).to.equal(true)
    expect(JSON.parse(request.body)).to.deep.equal({
      type: 'network_event',
      network_event
    })
  })

  it('retries a 500 and a timeout', async () => {
    respond = (req, res) => res.writeHead(500).end()
    const failed = await send()
    expect(failed.outcome).to.equal('failed')
    expect(failed.response_status_code).to.equal(500)

    respond = () => {}
    const timed_out = await send({ timeout_ms: 200 })
    expect(timed_out.outcome).to.equal('failed')
    expect(timed_out.error).to.match(/timed out/)
  })

  it('counts a slow name resolution against the timeout', async () => {
    const slow = await send({
      timeout_ms: 200,
      resolve_address: () => new Promise(() => {})
    })
    expect(slow.outcome).to.equal('failed')
    expect(slow.error).to.match(/timed out/)
  })

  it('records a system error by its code, never its message naming the host', async () => {
    const unresolved = await send({
      resolve_address: async () => {
        throw Object.assign(new Error(`getaddrinfo ENOTFOUND ${HOSTNAME}`), {
          code: 'ENOTFOUND'
        })
      }
    })
    expect(unresolved.outcome).to.equal('failed')
    expect(unresolved.error).to.equal('send failed: ENOTFOUND')
  })

  it('treats a 301 as a failure and does not follow it', async () => {
    redirect_target_hits = 0
    respond = (req, res) =>
      res
        .writeHead(301, {
          location: `https://${HOSTNAME}:${port}/redirect-target`
        })
        .end()
    const result = await send()
    expect(result.outcome).to.equal('failed')
    expect(result.response_status_code).to.equal(301)
    expect(redirect_target_hits).to.equal(0)
  })

  it('stops reading a response body after 4 KiB', async () => {
    respond = (req, res) => {
      res.writeHead(200)
      res.write(Buffer.alloc(64 * 1024))
      // Never ends: the cap must close it.
    }
    const result = await send()
    expect(result.outcome).to.equal('delivered')
  })

  it('reports a test send status and duration and writes no delivery row', async () => {
    received = []
    respond = (req, res) => res.writeHead(200).end()
    const before_count = await knex('network_event_deliveries')
      .count('* as count')
      .first()
    const result = await send_network_event_webhook_test({
      network_event_subscription_destination: destination,
      message_id: 'test-1',
      ...post_options()
    })
    expect(result.response_status_code).to.equal(200)
    expect(result.duration_ms).to.be.a('number')
    expect(JSON.parse(received[0].body).type).to.equal('network_event_test')
    const after_count = await knex('network_event_deliveries')
      .count('* as count')
      .first()
    expect(after_count.count).to.equal(before_count.count)
  })

  it('signs with both secrets during a rotation overlap', async () => {
    received = []
    respond = (req, res) => res.writeHead(204).end()
    const previous = generate_webhook_signing_secret()
    await send({
      network_event_subscription_destination: {
        ...destination,
        previous_webhook_signing_secret_encrypted:
          encrypt_with_keyring(previous),
        previous_webhook_signing_secret_expires_at: new Date(
          Date.now() + 60 * 60 * 1000
        )
      }
    })
    const [request] = received
    expect(request.headers['webhook-signature'].split(' ')).to.have.length(2)
    expect(
      verify_standard_webhook({
        secret: previous,
        headers: request.headers,
        payload: request.body
      })
    ).to.equal(true)
  })
})
