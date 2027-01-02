// What the runner may reach: the dashboard and the ingest, the DNS, and public addresses. Private networks only when
// TEST_NETWORKS names them, the own services and the addresses of cloud providers for their servers never. By address, not
// by name, so neither a redirect nor a changed DNS answer gets past it. The entrypoint starts this file as root before
// anything else; the runner itself has no rights to change the rules.
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { lookup } from 'node:dns/promises'
import { BlockList, isIP } from 'node:net'
import { networkInterfaces } from 'node:os'
import { fileURLToPath } from 'node:url'

// Link-local with the metadata service of most clouds, and the ones of Azure, Alibaba and AWS (IPv6).
const NEVER = ['0.0.0.0/8', '127.0.0.0/8', '169.254.0.0/16', '168.63.129.16/32', '100.100.100.200/32', '224.0.0.0/3']
const NEVER6 = ['::/127', 'fe80::/10', 'fd00:ec2::/32', 'ff00::/8', '64:ff9b::7f00:0/104', '64:ff9b::a9fe:0/112']
const PRIVATE = ['10.0.0.0/8', '100.64.0.0/10', '172.16.0.0/12', '192.0.0.0/24', '192.168.0.0/16', '198.18.0.0/15']
// fc00::/7, and the private IPv4 networks behind NAT64.
const PRIVATE6 = ['fc00::/7', '64:ff9b::a00:0/104', '64:ff9b::ac10:0/108', '64:ff9b::c0a8:0/112']

// "10.1.0.0/16, 192.168.1.20" → ['10.1.0.0/16', '192.168.1.20/32']; throws on anything else.
export function networks(text) {
  return String(text || '')
    .split(/[\s,]+/)
    .filter(Boolean)
    .map((item) => {
      const [address, size, more] = item.split('/')
      const bits = { 4: 32, 6: 128 }[isIP(address)]
      const prefix = size === undefined ? bits : /^\d{1,3}$/.test(size) ? Number(size) : -1
      if (!bits || address.includes('%') || more !== undefined || prefix < 0 || prefix > bits) throw new Error(`TEST_NETWORKS: "${item}" is not a network`)
      return `${address}/${prefix}`
    })
}

const isV6 = (cidr) => cidr.includes(':')
const port = (url, fallback) => Number(new URL(url || fallback).port) || 80

// own: networks the container is part of, gateways: their routers, which are the server itself.
// dns: the name servers in use, null if unknown.
export function rules({ own, gateways, allowed, ports, dns }) {
  const out = []
  const each = (list, verdict) => {
    const [v4, v6] = [list.filter((c) => !isV6(c)), list.filter(isV6)]
    // One line each: nft refuses overlapping networks within one set.
    for (const c of v4) out.push(`ip daddr ${c} ${verdict}`)
    for (const c of v6) out.push(`ip6 daddr ${c} ${verdict}`)
  }
  out.push('oif "lo" accept', 'ct state established,related accept')
  out.push('icmpv6 type { nd-router-solicit, nd-neighbor-solicit, nd-neighbor-advert } accept')
  if (dns) each(dns, 'meta l4proto { tcp, udp } th dport 53 accept')
  out.push(`meta l4proto { tcp, udp } th dport 53 ${dns ? 'reject' : 'accept'}`)
  each(gateways, 'reject')
  each(own, `tcp dport { ${[...new Set(ports)].join(', ')} } accept`)
  each([...own, ...NEVER, ...NEVER6], 'reject')
  each(allowed, 'accept')
  each([...PRIVATE, ...PRIVATE6], 'reject')
  out.push('meta l4proto tcp accept', 'udp dport 443 accept', 'reject')
  return `table inet testballoon {\n  chain output {\n    type filter hook output priority 0; policy drop;\n${out.map((l) => `    ${l}\n`).join('')}  }\n}\n`
}

// The routers of the default routes, from /proc/net/route (IPv4, little endian) and /proc/net/ipv6_route.
export function gatewaysOf(route, route6) {
  const v4 = route
    .split('\n')
    .slice(1)
    .map((l) => l.trim().split(/\s+/)[2])
    .filter((h) => h && h !== '00000000')
    .map(
      (h) =>
        h
          .match(/../g)
          .reverse()
          .map((b) => parseInt(b, 16))
          .join('.') + '/32',
    )
  const v6 = route6
    .split('\n')
    .map((l) => l.trim().split(/\s+/)[4])
    .filter((h) => h && !/^0+$/.test(h))
    .map((h) => h.match(/..../g).join(':') + '/128')
  return [...new Set([...v4, ...v6])]
}

// The name servers from /etc/resolv.conf. Docker puts its own one on the loopback there, which asks the servers named in the comment
// "ExtServers" from this container, or from the server itself for host(…). Older versions of Docker write no such comment: null.
export function nameServers(text) {
  const listed = [...text.matchAll(/^\s*nameserver\s+(\S+)/gm)].map((m) => m[1])
  const asked = text.match(/^#\s*ExtServers:\s*\[(.*)\]/m)
  if (listed.includes('127.0.0.11') && !asked) return null
  const all = [...listed, ...(asked ? asked[1].split(/\s+/) : [])].map((a) => a.split('%')[0])
  return [...new Set(all.filter(isIP).map((a) => `${a}/${isIP(a) === 6 ? 128 : 32}`))]
}

const ownNetworks = () =>
  Object.values(networkInterfaces())
    .flat()
    .filter((i) => !i.internal && i.cidr)
    .map((i) => i.cidr)
// As at the start, like the rules: a network connected later is not one of them.
const OWN = ownNetworks()

function blockList(list) {
  const out = new BlockList()
  for (const c of list) {
    const [address, prefix] = c.split('/')
    out.addSubnet(address, Number(prefix), isV6(c) ? 'ipv6' : 'ipv4')
  }
  return out
}

// Whether the filter keeps the runner from this address. Only for a clear message, the rules above decide.
export function isBlocked(address, { own = OWN, allowed = [] } = {}) {
  const has = (list) => blockList(list).check(address, isIP(address) === 6 ? 'ipv6' : 'ipv4')
  return has([...own, ...NEVER, ...NEVER6]) || (has([...PRIVATE, ...PRIVATE6]) && !has(allowed))
}

// True when the site of a run only has addresses the filter blocks. env.NETFILTER is set by the entrypoint.
export async function targetBlocked(url, env = process.env, resolve = lookup) {
  if (env.NETFILTER !== 'on') return false
  try {
    const found = await resolve(new URL(url).hostname.replace(/^\[|\]$/g, ''), { all: true })
    return found.length > 0 && found.every((a) => isBlocked(a.address, { allowed: networks(env.TEST_NETWORKS) }))
  } catch {
    return false // the run itself reports an unknown name
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const read = (file) => {
    try {
      return readFileSync(file, 'utf8')
    } catch {
      return ''
    }
  }
  try {
    const text = rules({
      own: OWN,
      gateways: gatewaysOf(read('/proc/net/route'), read('/proc/net/ipv6_route')),
      allowed: networks(process.env.TEST_NETWORKS),
      dns: nameServers(read('/etc/resolv.conf')),
      ports: [port(process.env.DASHBOARD_RUNNER_URL, 'http://dashboard:8091'), port(process.env.INGEST_URL, 'http://ingest:8080')],
    })
    execFileSync('nft', [text], { stdio: ['ignore', 'ignore', 'inherit'] })
  } catch (e) {
    console.error(`The network filter of the runner could not be set: ${e.message}`)
    process.exit(1)
  }
}
