import { describe, expect, it } from 'vitest'
import type { NetworkInterfaceInfo } from 'node:os'
import { detectNetworks, hasBroadcast, isCgnatIp, linkFor, pickAddress } from '../src/main/services/net/vpn'
import { isAllowedPeer } from '../src/main/services/net/discovery'
import { parseNetbirdStatus, parseTailscaleStatus, peerInfo, peerTargets } from '../src/main/services/net/vendors'
import { channelVerdict, parseWifiSignal, pingStats, unstable } from '../src/main/services/net/channel'
import { CongestionWatch, VPN_PACKET } from '@shared/netprobe'
import { normalizeNet } from '../src/main/settings'

const base = { netmask: '255.255.255.0', mac: '00:00:00:00:00:00', internal: false, cidr: null } as const
const v4 = (address: string, netmask = '255.255.255.0'): NetworkInterfaceInfo => ({ ...base, address, netmask, family: 'IPv4', cidr: null })

describe('networks: NetBird, Tailscale, other adapters (0.7)', () => {
  it('detects NetBird by adapter name and by address from its program, with the network mask', () => {
    const n = detectNetworks({ wt0: [v4('100.92.14.7', '255.255.0.0')] })
    expect(n.netbird).toEqual({ installed: true, connected: true, ip: '100.92.14.7', adapterName: 'wt0' })
    expect(n.links).toEqual([{ kind: 'netbird', ip: '100.92.14.7', prefix: 16, adapterName: 'wt0' }])
    // Переименованный адаптер — по адресу из `netbird status`, маска оттуда же.
    const r = detectNetworks({ Работа: [v4('100.92.14.7', '255.255.255.255')] }, { netbird: { ip: '100.92.14.7', prefix: 16 } })
    expect(r.links[0]).toMatchObject({ kind: 'netbird', prefix: 16 })
  })

  it('detects Tailscale (/32 on the adapter) and accepts the whole 100.64.0.0/10', () => {
    const n = detectNetworks({ Tailscale: [v4('100.66.250.26', '255.255.255.255')] })
    expect(n.links).toEqual([{ kind: 'tailscale', ip: '100.66.250.26', prefix: 10, adapterName: 'Tailscale' }])
    expect(linkFor('100.103.53.61', n.links)?.kind).toBe('tailscale')
    expect(linkFor('10.0.0.5', n.links)).toBeUndefined()
    expect(isCgnatIp('100.127.255.1')).toBe(true)
    expect(isCgnatIp('100.128.0.1')).toBe(false)
  })

  it('other adapters: only when allowed; WireGuard /32 → /24; candidates listed', () => {
    const ifaces = { LanBro: [v4('10.66.0.5', '255.255.255.255')], Ethernet: [v4('192.168.1.5')] }
    const descriptions = new Map([['LanBro', 'WireGuard Tunnel'], ['Ethernet', 'Realtek PCIe 2.5GbE']])
    const gateways = new Set(['Ethernet'])
    const off = detectNetworks(ifaces, { descriptions, gateways })
    expect(off.links).toEqual([])
    expect(off.candidates).toEqual([{ name: 'LanBro', description: 'WireGuard Tunnel', ip: '10.66.0.5' }])
    const on = detectNetworks(ifaces, { descriptions, gateways, net: { disabled: [], extraAdapters: ['LanBro'] } })
    expect(on.links).toEqual([{ kind: 'other', ip: '10.66.0.5', prefix: 24, adapterName: 'LanBro' }])
    expect(on.candidates).toBeUndefined()
  })

  it('disabled network: status shows it, links do not use it (corporate NetBird)', () => {
    const n = detectNetworks(
      { wt0: [v4('100.92.14.7', '255.255.0.0')], 'Radmin VPN': [v4('26.4.1.2', '255.0.0.0')] },
      { net: { disabled: ['netbird'], extraAdapters: [] } }
    )
    expect(n.netbird.disabled).toBe(true)
    expect(n.links.map((l) => l.kind)).toEqual(['radmin'])
  })

  it('host order keeps Radmin first (invite compatibility); client picks by preference', () => {
    const n = detectNetworks({
      wt0: [v4('100.92.14.7', '255.255.0.0')],
      'Radmin VPN': [v4('26.4.1.2', '255.0.0.0')],
      'ZeroTier One [x]': [v4('10.147.17.4')]
    })
    expect(n.links.map((l) => l.kind)).toEqual(['radmin', 'netbird', 'zerotier'])
    const host = ['26.9.9.9', '100.92.1.1', '10.147.17.9']
    expect(pickAddress(host, n.links)).toBe('100.92.1.1') // auto: NetBird first
    expect(pickAddress(host, n.links, 'radmin')).toBe('26.9.9.9')
    expect(pickAddress(host, n.links, 'zerotier')).toBe('10.147.17.9')
    expect(pickAddress(['1.2.3.4'], n.links)).toBeUndefined()
  })

  it('allowed peers: any own network subnet, not plain LAN; no broadcast in WireGuard networks', () => {
    const links = detectNetworks({ wt0: [v4('100.92.14.7', '255.255.0.0')], Tailscale: [v4('100.66.250.26', '255.255.255.255')] }).links
    expect(isAllowedPeer('100.92.200.1', [], links)).toBe(true)
    expect(isAllowedPeer('100.100.4.78', [], links)).toBe(true)
    expect(isAllowedPeer('192.168.1.7', [], links)).toBe(false)
    expect(hasBroadcast('netbird')).toBe(false)
    expect(hasBroadcast('tailscale')).toBe(false)
    expect(hasBroadcast('zerotier')).toBe(true)
  })

  it('parses netbird status --json (P2P / Relayed / Idle, latency in ns)', () => {
    const nb = parseNetbirdStatus(
      JSON.stringify({
        netbirdIp: '100.92.14.7/16',
        management: { connected: true },
        peers: {
          total: 3,
          connected: 2,
          details: [
            { fqdn: 'dima.netbird.cloud', netbirdIp: '100.92.1.1', status: 'Connected', connectionType: 'P2P', latency: 23_000_000 },
            { fqdn: 'kate.netbird.cloud', netbirdIp: '100.92.1.2', status: 'Connected', connectionType: 'Relayed', latency: 0 },
            { fqdn: 'old.netbird.cloud', netbirdIp: '100.92.1.3', status: 'Idle', connectionType: '-' }
          ]
        }
      })
    )!
    expect(nb).toMatchObject({ ip: '100.92.14.7', prefix: 16, online: true })
    expect(nb.peers).toEqual([
      { ip: '100.92.1.1', name: 'dima', online: true, direct: true, latencyMs: 23 },
      { ip: '100.92.1.2', name: 'kate', online: true, direct: false, latencyMs: undefined },
      { ip: '100.92.1.3', name: 'old', online: true, direct: undefined, latencyMs: undefined }
    ])
    expect(parseNetbirdStatus('not json')).toBeNull()
    expect(parseNetbirdStatus(JSON.stringify({ netbirdIp: '', management: { connected: false }, peers: { details: [] } }))).toMatchObject({ online: false, peers: [] })
  })

  it('parses tailscale status --json (CurAddr = direct)', () => {
    const ts = parseTailscaleStatus(
      JSON.stringify({
        BackendState: 'Running',
        TailscaleIPs: ['100.66.250.26', 'fd7a:115c::1'],
        Peer: {
          a: { HostName: 'laptop', TailscaleIPs: ['100.65.69.119'], Online: true, Active: true, CurAddr: '1.2.3.4:41641' },
          b: { HostName: 'srv', TailscaleIPs: ['100.103.53.61'], Online: true, Active: true, CurAddr: '', Relay: 'fra' },
          c: { HostName: 'off', TailscaleIPs: ['100.1.2.3'], Online: false, Active: false, CurAddr: '' }
        }
      })
    )!
    expect(ts).toMatchObject({ ip: '100.66.250.26', ips: ['100.66.250.26'], online: true })
    expect(ts.peers.map((p) => [p.ip, p.online, p.direct])).toEqual([
      ['100.65.69.119', true, true],
      ['100.103.53.61', true, false],
      ['100.1.2.3', false, undefined]
    ])
    expect(peerTargets([ts])).toEqual(['100.65.69.119', '100.103.53.61'])
    expect(peerTargets([ts], 1)).toEqual(['100.65.69.119'])
    expect(peerInfo([null, ts], '100.103.53.61')?.direct).toBe(false)
  })

  it('settings: unknown values dropped', () => {
    expect(normalizeNet(undefined)).toEqual({ prefer: 'auto', disabled: [], extraAdapters: [] })
    expect(normalizeNet({ prefer: 'netbird', disabled: ['netbird', 'x', 'netbird'], extraAdapters: ['LanBro', 5, 'a\nb', ''] })).toEqual({
      prefer: 'netbird',
      disabled: ['netbird'],
      extraAdapters: ['LanBro']
    })
    expect(normalizeNet({ prefer: 'evil' }).prefer).toBe('auto')
  })

  it('video packet over WireGuard networks fits MTU 1280', () => {
    expect(VPN_PACKET + 28 + 28 + 28).toBeLessThanOrEqual(1280)
  })
})

describe('channel check (0.7)', () => {
  const flat = (ms: number, n = 80): (number | null)[] => Array.from({ length: n }, () => ms)

  it('stats: median, p95, spikes, losses', () => {
    const s = pingStats([...flat(30, 76), 600, 900, null, null])!
    expect(s).toMatchObject({ sent: 80, lost: 2, minMs: 30, medianMs: 30, maxMs: 900, spikes: 2 })
    expect(unstable(s)).toBe(true)
    expect(unstable(pingStats(flat(30)))).toBe(false)
    expect(pingStats([])).toBeUndefined()
  })

  it('verdicts: line vs route vs wifi vs relay', () => {
    const good = pingStats(flat(30))
    const bad = pingStats([...flat(30, 75), 500, 700, 800, null, null])
    const netGood = pingStats(flat(6))
    const netBad = pingStats([...flat(6, 76), 400, 600, null, null])
    expect(channelVerdict({ host: good, internet: netGood, wifi: false })).toBe('ok')
    expect(channelVerdict({ host: bad, internet: netBad, wifi: false })).toBe('line')
    expect(channelVerdict({ host: bad, internet: netBad, wifi: true })).toBe('wifi')
    expect(channelVerdict({ host: bad, internet: netGood, wifi: false })).toBe('route')
    expect(channelVerdict({ host: bad, internet: netGood, wifi: false, direct: false })).toBe('relay')
    expect(channelVerdict({ host: bad, internet: netGood, wifi: true, signal: 40 })).toBe('wifi')
    expect(channelVerdict({ host: pingStats(flat(120)), internet: netGood, wifi: false })).toBe('far')
    expect(channelVerdict({ host: pingStats([null, null]), internet: netGood, wifi: false })).toBe('host_down')
    expect(channelVerdict({ host: pingStats([null]), internet: pingStats([null]), wifi: false })).toBe('no_internet')
  })

  it('Wi-Fi signal from netsh in any language', () => {
    expect(parseWifiSignal('    Состояние              : подключено\r\n    Сигнал                 : 86%\r\n')).toBe(86)
    expect(parseWifiSignal('    Signal                 : 54% \n')).toBe(54)
    expect(parseWifiSignal('There is no wireless interface on the system.')).toBeUndefined()
  })

  it('spikes during play: several slow answers in a minute, not a dead path', () => {
    const w = new CongestionWatch()
    let t = 0
    for (let i = 0; i < 100; i++) w.add((t += 200), i % 30 === 5 ? 700 : 30)
    expect(w.spikes(t)).toEqual({ count: 4, maxMs: 700 })
    const calm = new CongestionWatch()
    for (let i = 0; i < 100; i++) calm.add(i * 200, 30)
    expect(calm.spikes(100 * 200)).toBeUndefined()
    const dead = new CongestionWatch()
    for (let i = 0; i < 100; i++) dead.add(i * 200, i < 10 ? 30 : null)
    expect(dead.spikes(100 * 200)).toBeUndefined()
  })
})
