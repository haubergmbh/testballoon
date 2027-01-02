import { test } from 'node:test'
import assert from 'node:assert/strict'
import { gatewaysOf, isBlocked, nameServers, networks, rules, targetBlocked } from '../src/netfilter.mjs'

test('networks: single addresses and lists, anything else is refused', () => {
  assert.deepEqual(networks(' 10.1.0.0/16, 192.168.1.20 fd00::/8'), ['10.1.0.0/16', '192.168.1.20/32', 'fd00::/8'])
  assert.deepEqual(networks(''), [])
  for (const bad of ['all', '10.0.0.0/33', '10.0.0/8', '10.0.0.0/8/8', '10.0.0.0/', 'fe80::1%eth0', '10.0.0.1;accept', 'fd00::/129'])
    assert.throws(() => networks(bad), /TEST_NETWORKS/, bad)
})

test('gateways are read from the routing tables', () => {
  const route = 'Iface Destination Gateway Flags\neth0 00000000 010012AC 0003\neth0 000012AC 00000000 0001\n'
  const route6 = `${'0'.repeat(32)} 00 ${'0'.repeat(32)} 00 fd000000000000000000000000000001 400 1 0 3 eth0\n`
  assert.deepEqual(gatewaysOf(route, route6), ['172.18.0.1/32', 'fd00:0000:0000:0000:0000:0000:0000:0001/128'])
  assert.deepEqual(gatewaysOf('', ''), [])
})

test('the order of the rules: own services first, closed networks before the allowed ones', () => {
  const text = rules({
    own: ['172.18.0.4/16'],
    gateways: ['172.18.0.1/32'],
    allowed: ['10.1.0.0/16'],
    ports: [8091, 8080],
    dns: ['172.18.0.1/32'],
  })
  const at = (line) => {
    assert.ok(text.includes(line), line)
    return text.indexOf(line)
  }
  const order = [
    'ip daddr 172.18.0.1/32 meta l4proto { tcp, udp } th dport 53 accept',
    'th dport 53 reject',
    'ip daddr 172.18.0.1/32 reject',
    'ip daddr 172.18.0.4/16 tcp dport { 8091, 8080 } accept',
    'ip daddr 172.18.0.4/16 reject',
    'ip daddr 169.254.0.0/16 reject',
    'ip daddr 10.1.0.0/16 accept',
    'ip daddr 10.0.0.0/8 reject',
    'meta l4proto tcp accept',
  ].map(at)
  assert.deepEqual(
    order,
    [...order].sort((a, b) => a - b),
  )
})

test('name servers: only the ones in use, all when Docker does not tell', () => {
  const docker = 'nameserver 127.0.0.11\noptions ndots:0\n'
  assert.deepEqual(nameServers(`${docker}# ExtServers: [192.168.9.9 host(127.0.0.53) 2001:db8::1]\n`), ['127.0.0.11/32', '192.168.9.9/32', '2001:db8::1/128'])
  assert.deepEqual(nameServers(`${docker}# ExtServers: [host(127.0.0.53)]\n`), ['127.0.0.11/32'])
  assert.deepEqual(nameServers('nameserver 10.89.0.1\nnameserver fe80::1%eth0\n'), ['10.89.0.1/32', 'fe80::1/128'])
  assert.equal(nameServers(docker), null)
  const of = (dns) => rules({ own: [], gateways: [], allowed: [], ports: [8091], dns }).match(/\S+ th dport 53 \w+|ip daddr \S+ meta.* 53 \w+/g)
  assert.deepEqual(of(null), ['} th dport 53 accept'])
  assert.deepEqual(of([]), ['} th dport 53 reject'])
  assert.deepEqual(of(['10.89.0.1/32']), ['ip daddr 10.89.0.1/32 meta l4proto { tcp, udp } th dport 53 accept', '} th dport 53 reject'])
})

test('a site in a closed network is named before the run', async () => {
  const own = ['172.18.0.4/16']
  for (const ip of ['10.0.0.1', '172.18.0.9', '169.254.169.254', '::1', 'fd00::1', '::ffff:10.0.0.1']) assert.ok(isBlocked(ip, { own }), ip)
  for (const ip of ['1.1.1.1', '172.32.0.1', '2606:4700::1111']) assert.ok(!isBlocked(ip, { own }), ip)
  const allowed = ['10.0.0.0/8', '172.16.0.0/12', '169.254.0.0/16']
  assert.ok(!isBlocked('10.0.0.1', { own, allowed }))
  assert.ok(isBlocked('172.18.0.9', { own, allowed }) && isBlocked('169.254.169.254', { own, allowed }))

  const site =
    (...ips) =>
    () =>
      Promise.resolve(ips.map((address) => ({ address })))
  const on = { NETFILTER: 'on' }
  assert.equal(await targetBlocked('https://a.example/', on, site('10.0.0.1')), true)
  assert.equal(await targetBlocked('https://a.example/', on, site('10.0.0.1', '1.1.1.1')), false)
  assert.equal(await targetBlocked('https://a.example/', { ...on, TEST_NETWORKS: '10.0.0.0/24' }, site('10.0.0.1')), false)
  assert.equal(await targetBlocked('https://a.example/', { NETFILTER: 'off' }, site('10.0.0.1')), false)
  assert.equal(await targetBlocked('https://a.example/', on, () => Promise.reject(new Error('ENOTFOUND'))), false)
})
