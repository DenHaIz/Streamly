import { Socket } from 'node:net'
import { SIGNALING_PORT } from '@shared/protocol'
import type { CheckItem, CheckReport, NetStatus, VpnKind, VpnPeer } from '@shared/types'
import { run } from '../../elevate'
import { isCgnatIp, isRadminIp, linkFor } from './vpn'

export type PortState = 'open' | 'refused' | 'timeout'

/** Пробует открыть TCP-соединение: открыт порт, отклонён (ПК отвечает, но никто не слушает) или нет ответа. */
export function probePort(host: string, port: number, timeoutMs = 2500): Promise<PortState> {
  return new Promise((resolve) => {
    const s = new Socket()
    const done = (r: PortState): void => {
      s.destroy()
      resolve(r)
    }
    s.setTimeout(timeoutMs, () => done('timeout'))
    s.once('connect', () => done('open'))
    s.once('error', (e: NodeJS.ErrnoException) => done(e.code === 'ECONNREFUSED' ? 'refused' : 'timeout'))
    s.connect(port, host)
  })
}

/**
 * Задержки из вывода ping. Ни слова, ни единицы не читаем: ping пишет в кодировке консоли, и «мс» приходит
 * нечитаемым (до 0.7.2 на русской Windows задержка не определялась никогда). Число перед TTL есть в любом языке.
 */
export function parsePing(stdout: string): number[] {
  return [...stdout.matchAll(/[=<]\s*(\d+)[^\d\r\n]{0,12}TTL=/gi)].map((m) => Number(m[1]))
}

/** Средняя задержка по ping (мс) или undefined, если ответа нет (ICMP часто закрыт файрволом Windows). */
export async function pingHost(host: string): Promise<number | undefined> {
  const res = await run('ping', ['-n', '3', '-w', '1500', host], 10_000)
  const times = parsePing(res.stdout)
  if (!times.length) return undefined
  return Math.round(times.reduce((a, b) => a + b, 0) / times.length)
}

/** Задержка, выше которой Radmin, скорее всего, гонит трафик через ретранслятор. */
export const RELAY_RTT_MS = 80

const APOLLO_PORTS = [47984, 47989, 48010]

export interface DiagnoseDeps {
  net: NetStatus
  moonlightAvailable: boolean
  probe?: typeof probePort
  ping?: typeof pingHost
  /** Хост по данным NetBird/Tailscale: напрямую или через ретранслятор. */
  peer?: Pick<VpnPeer, 'direct' | 'online'>
}

/** Id пункта «сеть на этом ПК» по виду сети (diag.checks.*). */
const NET_ITEM: Record<VpnKind, string> = { radmin: 'radmin', zerotier: 'zerotier', netbird: 'netbird', tailscale: 'tailscale', other: 'otherNet' }

/**
 * Проверка связи клиента с хостом: что именно не так и что исправить.
 * Ключи пунктов и подсказок переводятся в интерфейсе (diag.checks.*, diag.hints.*).
 */
export async function diagnoseHost(address: string, d: DiagnoseDeps): Promise<CheckReport> {
  const probe = d.probe ?? probePort
  const ping = d.ping ?? pingHost
  const items: CheckItem[] = []
  const add = (id: string, status: CheckItem['status'], hint?: string, value?: string): void => {
    items.push({ id, status, hint: status === 'ok' ? undefined : hint, value })
  }

  // Через какую сеть идём к хосту: адрес Radmin (26.x), подсеть своего NetBird, Tailscale, ZeroTier или разрешённого адаптера.
  const link = linkFor(address, d.net.links)
  const radminAddr = isRadminIp(address)
  // 100.64.0.0/10 — адрес NetBird или Tailscale: какой из двух, по адресу не понять.
  const overlayAddr = !link && isCgnatIp(address)
  const online = !!link || (radminAddr ? d.net.radmin.connected : d.net.links.length > 0 && !overlayAddr)
  if (link) add(NET_ITEM[link.kind], 'ok', undefined, link.ip)
  else if (radminAddr) add('radmin', d.net.radmin.connected ? 'ok' : 'fail', d.net.links.length ? 'radminOrZt' : 'radmin', d.net.radmin.ip ?? d.net.links[0]?.ip)
  else if (overlayAddr) add('overlay', 'fail', 'overlay', d.net.netbird.ip ?? d.net.tailscale.ip)
  else add('network', d.net.links.length ? 'ok' : 'fail', 'noNetwork', d.net.links[0]?.ip)
  add('radminAddress', link || radminAddr || overlayAddr ? 'ok' : 'warn', 'notInNetwork', address)
  add('moonlight', d.moonlightAvailable ? 'ok' : 'fail', 'moonlight')
  // NetBird и Tailscale знают, напрямую ли соединение: через ретранслятор задержка выше и скачет.
  if ((link?.kind === 'netbird' || link?.kind === 'tailscale') && d.peer?.direct !== undefined) {
    add('path', d.peer.direct ? 'ok' : 'warn', 'relayed')
  }

  const [rtt, streamly, ...apollo] = await Promise.all([
    ping(address),
    probe(address, SIGNALING_PORT),
    ...APOLLO_PORTS.map((p) => probe(address, p))
  ])
  if (rtt === undefined) add('ping', 'warn', 'pingBlocked')
  else add('ping', rtt > RELAY_RTT_MS ? 'warn' : 'ok', link?.kind === 'radmin' || (!link && radminAddr) ? 'highLatency' : 'highLatencyNet', `${rtt} ms`)

  const reachable = rtt !== undefined || streamly !== 'timeout' || apollo.some((s) => s !== 'timeout')
  add(
    'streamly',
    streamly === 'open' ? 'ok' : 'fail',
    streamly === 'refused' ? 'notHosting' : reachable ? 'streamlyFirewall' : 'noRoute',
    String(SIGNALING_PORT)
  )
  const closed = APOLLO_PORTS.filter((_, i) => apollo[i] !== 'open')
  add(
    'apollo',
    closed.length === 0 ? 'ok' : 'fail',
    apollo.every((s) => s === 'refused') ? 'apolloNotRunning' : reachable ? 'apolloFirewall' : 'noRoute',
    closed.length ? closed.join(', ') : APOLLO_PORTS.join(', ')
  )

  let summary = 'allGood'
  if (!online) summary = 'noRadmin'
  else if (!reachable) summary = 'noRoute'
  else if (streamly === 'refused') summary = 'notHosting'
  else if (streamly !== 'open') summary = 'streamlyBlocked'
  else if (closed.length) summary = 'apolloBlocked'
  else if (!d.moonlightAvailable) summary = 'moonlightMissing'
  else if (rtt !== undefined && rtt > RELAY_RTT_MS) summary = 'slow'
  return { target: address, items, summary }
}
