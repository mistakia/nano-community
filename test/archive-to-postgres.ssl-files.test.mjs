/* global describe it */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import chai from 'chai'

import { create_archive_writer } from '#root/scripts/archive-to-postgres.mjs'

const expect = chai.expect

describe('archive writer ssl files', () => {
  it('reads ca, cert and key from the named files and keeps servername', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'archive-ssl-'))
    const files = {}
    for (const name of ['root.crt', 'leaf.crt', 'leaf.key']) {
      files[name] = path.join(dir, name)
      fs.writeFileSync(files[name], `contents of ${name}`)
    }
    try {
      const client = create_archive_writer({
        host: '10.27.0.103',
        database: 'nano_community_archive',
        ssl: {
          servername: 'database.localdomain',
          ca_file: files['root.crt'],
          cert_file: files['leaf.crt'],
          key_file: files['leaf.key']
        }
      })
      // node-postgres keeps ssl.key non-enumerable, so it is read directly.
      const { ssl } = client.connectionParameters
      expect(ssl).to.deep.equal({
        servername: 'database.localdomain',
        ca: 'contents of root.crt',
        cert: 'contents of leaf.crt'
      })
      expect(ssl.key).to.equal('contents of leaf.key')
      expect(client.connectionParameters.host).to.equal('10.27.0.103')
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('leaves a connection without ssl as it was', () => {
    const client = create_archive_writer({
      host: 'localhost',
      database: 'nano_community_archive'
    })
    expect(client.connectionParameters.ssl).to.equal(false)
  })

  it('fails loudly when a named file is missing', () => {
    expect(() =>
      create_archive_writer({
        host: '10.27.0.103',
        ssl: { key_file: '/nonexistent/leaf.key' }
      })
    ).to.throw(/ENOENT/)
  })
})
