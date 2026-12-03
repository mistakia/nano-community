import dns from 'dns'
import net from 'net'

// Vets a webhook URL and resolves it to the addresses a request may connect
// to. Every attempt resolves afresh and refuses the URL when any address is
// not public, so a DNS answer cannot be swapped between check and connect:
// the request pins its socket to exactly these addresses.

export class WebhookAddressRefused extends Error {}

const WEBHOOK_PORT = 443
const SITE_HOSTNAME = 'nano.community'

const REFUSED_IPV4_RANGES = [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
  ['255.255.255.255', 32]
]

// 64:ff9b:1::/48 is local-use NAT64 (RFC 8215), whose IPv4 sits at a
// prefix-dependent offset, so the whole range is refused rather than parsed.
// ::ffff:0:0:0/96 is IPv4-translated (RFC 2765) and only ever names a host
// behind a local translator, so it is refused whole too.
const REFUSED_IPV6_RANGES = [
  ['::', 128],
  ['::1', 128],
  ['::ffff:0:0:0', 96],
  ['100::', 64],
  ['fc00::', 7],
  ['fe80::', 10],
  ['fec0::', 10],
  ['ff00::', 8],
  ['2001:db8::', 32],
  ['64:ff9b:1::', 48]
]

const refused_addresses = new net.BlockList()
for (const [network, prefix] of REFUSED_IPV4_RANGES) {
  refused_addresses.addSubnet(network, prefix, 'ipv4')
}
for (const [network, prefix] of REFUSED_IPV6_RANGES) {
  refused_addresses.addSubnet(network, prefix, 'ipv6')
}

// An IPv6 address as 16 bytes, including a trailing dotted-quad form.
const parse_ipv6_bytes = (address) => {
  let text = address.toLowerCase()
  const bytes = []
  const dotted = text.match(/(\d+\.\d+\.\d+\.\d+)$/)
  let tail = []
  if (dotted) {
    tail = dotted[1].split('.').map(Number)
    text = `${text.slice(0, -dotted[1].length)}0:0`
  }
  const [head, rest] = text.split('::')
  const head_groups = head ? head.split(':') : []
  const rest_groups = rest !== undefined && rest !== '' ? rest.split(':') : []
  const missing = 8 - head_groups.length - rest_groups.length
  const groups =
    rest === undefined
      ? head_groups
      : [...head_groups, ...Array(missing).fill('0'), ...rest_groups]
  for (const group of groups) {
    const value = parseInt(group, 16)
    bytes.push(value >> 8, value & 0xff)
  }
  if (dotted) bytes.splice(12, 4, ...tail)
  return bytes
}

const ipv4_from_bytes = (bytes) => bytes.join('.')

const starts_with = (bytes, prefix) =>
  prefix.every((byte, index) => bytes[index] === byte)

// The IPv4 addresses an IPv6 address carries, by every embedding the list
// names: mapped and compatible (::ffff:0:0/96, ::/96), NAT64 (64:ff9b::/96),
// 6to4 (2002::/16) and Teredo (2001::/32: the server, and the client stored
// inverted).
export const get_embedded_ipv4_addresses = (address) => {
  const bytes = parse_ipv6_bytes(address)
  const last_four = bytes.slice(12, 16)
  const embedded = []
  const zeros = (count) => Array(count).fill(0)
  if (starts_with(bytes, [...zeros(10), 0xff, 0xff])) {
    embedded.push(ipv4_from_bytes(last_four))
  }
  if (starts_with(bytes, zeros(12))) embedded.push(ipv4_from_bytes(last_four))
  if (starts_with(bytes, [0x00, 0x64, 0xff, 0x9b, ...zeros(8)])) {
    embedded.push(ipv4_from_bytes(last_four))
  }
  if (starts_with(bytes, [0x20, 0x02])) {
    embedded.push(ipv4_from_bytes(bytes.slice(2, 6)))
  }
  if (starts_with(bytes, [0x20, 0x01, 0x00, 0x00])) {
    embedded.push(ipv4_from_bytes(bytes.slice(4, 8)))
    embedded.push(ipv4_from_bytes(last_four.map((byte) => byte ^ 0xff)))
  }
  return embedded
}

export const is_public_address = (address) => {
  const family = net.isIP(address)
  if (family === 4) return !refused_addresses.check(address, 'ipv4')
  if (family !== 6) return false
  if (refused_addresses.check(address, 'ipv6')) return false
  return get_embedded_ipv4_addresses(address).every(
    (embedded) => !refused_addresses.check(embedded, 'ipv4')
  )
}

// Checks the URL's shape: https on 443, no credentials, not this site.
export const parse_webhook_url = (webhook_url) => {
  let url
  try {
    url = new URL(webhook_url)
  } catch {
    throw new WebhookAddressRefused('not a URL')
  }
  if (url.protocol !== 'https:') {
    throw new WebhookAddressRefused('only https URLs are accepted')
  }
  if (url.port !== '' && Number(url.port) !== WEBHOOK_PORT) {
    throw new WebhookAddressRefused('only port 443 is accepted')
  }
  if (url.username || url.password) {
    throw new WebhookAddressRefused('URLs with credentials are refused')
  }
  const hostname = url.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '')
  if (hostname === SITE_HOSTNAME || hostname.endsWith(`.${SITE_HOSTNAME}`)) {
    throw new WebhookAddressRefused('nano.community hosts are refused')
  }
  return { url, hostname }
}

// Resolves every address with the { all: true } contract and refuses the URL
// when any is not public. lookup is injectable for specs.
const resolve_public_webhook_address = async ({
  webhook_url,
  lookup = dns.promises.lookup
}) => {
  const { url, hostname } = parse_webhook_url(webhook_url)
  const addresses = net.isIP(hostname)
    ? [{ address: hostname, family: net.isIP(hostname) }]
    : await lookup(hostname, { all: true, verbatim: true })
  if (!addresses.length) {
    throw new WebhookAddressRefused('the host has no addresses')
  }
  const refused = addresses.filter(({ address }) => !is_public_address(address))
  if (refused.length) {
    throw new WebhookAddressRefused('the host resolves to a non-public address')
  }
  return { url, hostname, port: WEBHOOK_PORT, addresses }
}

export default resolve_public_webhook_address
