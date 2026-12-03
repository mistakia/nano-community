/* global describe it */
import chai from 'chai'

import resolve_public_webhook_address, {
  WebhookAddressRefused,
  is_public_address
} from '#libs-server/network-event-subscriptions/resolve-public-webhook-address.mjs'

const expect = chai.expect

const lookup_returning = (addresses) => async (hostname, options) => {
  expect(options.all).to.equal(true)
  return addresses.map((address) => ({
    address,
    family: address.includes(':') ? 6 : 4
  }))
}

const refusal = async (promise) => {
  try {
    await promise
  } catch (error) {
    return error
  }
  return null
}

describe('webhook public address resolution', () => {
  it('refuses every listed IPv4 range', () => {
    for (const address of [
      '0.1.2.3',
      '10.1.2.3',
      '100.64.0.1',
      '127.0.0.1',
      '169.254.1.1',
      '172.16.0.1',
      '172.31.255.255',
      '192.0.0.8',
      '192.0.2.1',
      '192.168.1.1',
      '198.18.0.1',
      '198.19.255.255',
      '198.51.100.7',
      '203.0.113.9',
      '224.0.0.1',
      '240.0.0.1',
      '255.255.255.255'
    ]) {
      expect(is_public_address(address), address).to.equal(false)
    }
  })

  it('refuses every listed IPv6 range', () => {
    for (const address of [
      '::',
      '::1',
      'fc00::1',
      'fd12:3456::1',
      'fe80::1',
      'fec0::1',
      'ff02::1',
      '2001:db8::1',
      '64:ff9b:1::a00:1',
      '100::1',
      '100::ffff:ffff:ffff:ffff',
      '::ffff:0:a00:1',
      '::ffff:0:808:808'
    ]) {
      expect(is_public_address(address), address).to.equal(false)
    }
  })

  it('refuses IPv4 embedded in IPv6', () => {
    // Teredo: server 192.0.2.1 is refused on its own, so use a public
    // server and a client of 10.0.0.1 stored inverted (f5ff:fffe).
    for (const address of [
      '::ffff:10.0.0.1',
      '::10.0.0.1',
      '64:ff9b::a00:1',
      '2002:0a00:0001::',
      '2001:0:808:808::f5ff:fffe'
    ]) {
      expect(is_public_address(address), address).to.equal(false)
    }
  })

  it('accepts public addresses', () => {
    for (const address of [
      '8.8.8.8',
      '1.1.1.1',
      '2606:4700:4700::1111',
      '100:0:0:1::1',
      '::ffff:8.8.8.8',
      '64:ff9b::808:808',
      '2002:0808:0808::'
    ]) {
      expect(is_public_address(address), address).to.equal(true)
    }
  })

  it('refuses a host resolving to a mix of public and private addresses', async () => {
    const error = await refusal(
      resolve_public_webhook_address({
        webhook_url: 'https://hooks.example.com/nano',
        lookup: lookup_returning(['8.8.8.8', '10.0.0.1'])
      })
    )
    expect(error).to.be.instanceOf(WebhookAddressRefused)
    // The message is stored and logged, so it never names the host.
    expect(error.message).to.not.include('example.com')
  })

  it('refuses nano.community hosts, other ports, http and credentials', async () => {
    for (const webhook_url of [
      'https://nano.community/api',
      'https://relay.nano.community/x',
      'https://NANO.community./x',
      'https://hooks.example.com:8443/x',
      'http://hooks.example.com/x',
      'https://user:pass@hooks.example.com/x',
      'https://127.0.0.1/x',
      'https://[::1]/x'
    ]) {
      const error = await refusal(
        resolve_public_webhook_address({
          webhook_url,
          lookup: lookup_returning(['8.8.8.8'])
        })
      )
      expect(error, webhook_url).to.be.instanceOf(WebhookAddressRefused)
    }
  })

  it('accepts a public host and returns every address', async () => {
    const resolved = await resolve_public_webhook_address({
      webhook_url: 'https://hooks.example.com:443/nano',
      lookup: lookup_returning(['8.8.8.8', '2606:4700:4700::1111'])
    })
    expect(resolved.hostname).to.equal('hooks.example.com')
    expect(resolved.port).to.equal(443)
    expect(resolved.addresses.map(({ address }) => address)).to.deep.equal([
      '8.8.8.8',
      '2606:4700:4700::1111'
    ])
  })
})
