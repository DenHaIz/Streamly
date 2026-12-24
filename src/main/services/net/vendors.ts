import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { VpnPeer } from '@shared/types'

/** Что известно о сети NetBird или Tailscale по `status --json` их программы. */
export interface VendorNet {
  /** Адрес этого ПК (и маска сети NetBird). */
  ip?: string
  prefix?: number
  /** Все адреса этого ПК в сети (Tailscale даёт и IPv6). */
  ips: string[]
  /** Программа подключена к своему серверу. */
  online: boolean
  peers: VpnPeer[]
}

const programFiles = process.env.ProgramFiles ?? 'C:\\Program Files'
export const NETBIRD_EXE = join(programFiles, 'NetBird', 'netbird.exe')
export const TAILSCALE_EXE = join(programFiles, 'Tailscale', 'tailscale.exe')

const ipv4 = (s: unknown): string | undefined => (typeof s === 'string' && /^\d{1,3}(\.\d{1,3}){3}$/.test(s) ? s : undefined)

/** Разбор `netbird status --json`. Задержка в JSON — time.Duration в наносекундах. */
export function parseNetbirdStatus(text: string): VendorNet | null {
  let j: Record<string, unknown>
  try {
    j = JSON.parse(text) as Record<string, unknown>
  } catch {
    return null
  }
  if (!j || typeof j !== 'object') return null
  const [addr, bits] = String(j.netbirdIp ?? '').split('/')
  const ip = ipv4(addr)
  const prefix = Number(bits)
  const mgmt = j.management as { connected?: unknown } | undefined
  const details = (j.peers as { details?: unknown } | undefined)?.details
  const peers: VpnPeer[] = []
  if (Array.isArray(details)) {
    for (const d of details as Record<string, unknown>[]) {
      const pip = ipv4(String(d?.netbirdIp ?? '').split('/')[0])
      if (!pip) continue
      const status = String(d.status ?? '')
      const type = String(d.connectionType ?? '')
      const lat = Number(d.latency)
      peers.push({
        ip: pip,
        name: typeof d.fqdn === 'string' ? d.fqdn.split('.')[0] : undefined,
        // «Idle» — ленивое соединение: участник в сети, туннель поднимется при первом пакете.
        online: status === 'Connected' || status === 'Idle' || status === 'Connecting',
        direct: type === 'P2P' ? true : type === 'Relayed' ? false : undefined,
        latencyMs: Number.isFinite(lat) && lat > 0 ? Math.round(lat / 1e6) : undefined
      })
    }
  }
  return {
    ...(ip ? { ip } : {}),
    ...(ip && Number.isInteger(prefix) && prefix >= 8 && prefix <= 32 ? { prefix } : {}),
    ips: ip ? [ip] : [],
    online: mgmt?.connected === true && !!ip,
    peers
  }
}

/** Разбор `tailscale status --json`. CurAddr не пустой — прямое соединение, иначе через DERP. */
export function parseTailscaleStatus(text: string): VendorNet | null {
  let j: Record<string, unknown>
  try {
    j = JSON.parse(text) as Record<string, unknown>
  } catch {
    return null
  }
  if (!j || typeof j !== 'object') return null
  const own = Array.isArray(j.TailscaleIPs) ? (j.TailscaleIPs as unknown[]).map(ipv4).filter((x): x is string => !!x) : []
  const peers: VpnPeer[] = []
  const map = j.Peer && typeof j.Peer === 'object' ? Object.values(j.Peer as Record<string, Record<string, unknown>>) : []
  for (const p of map) {
    const pip = Array.isArray(p?.TailscaleIPs) ? (p.TailscaleIPs as unknown[]).map(ipv4).find((x) => !!x) : undefined
    if (!pip) continue
    const cur = typeof p.CurAddr === 'string' ? p.CurAddr : ''
    const active = p.Active === true
    peers.push({
      ip: pip,
      name: typeof p.HostName === 'string' ? p.HostName : undefined,
      online: p.Online === true,
      // Без трафика Tailscale не держит путь: о прямом соединении судить можно только у активного участника.
      direct: cur ? true : active ? false : undefined
    })
  }
  return { ...(own[0] ? { ip: own[0] } : {}), ips: own, online: j.BackendState === 'Running' && own.length > 0, peers }
}

function runJson(exe: string, timeoutMs: number): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(exe, ['status', '--json'], { timeout: timeoutMs, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (err, stdout) => {
      resolve(err && !stdout ? null : stdout)
    })
  })
}

/** NetBird на этом ПК (null — не установлен или программа не ответила). */
export async function readNetbird(exe = NETBIRD_EXE, timeoutMs = 4000): Promise<VendorNet | null> {
  if (!existsSync(exe)) return null
  const out = await runJson(exe, timeoutMs)
  return out ? parseNetbirdStatus(out) : null
}

/** Tailscale на этом ПК (null — не установлен или программа не ответила). */
export async function readTailscale(exe = TAILSCALE_EXE, timeoutMs = 4000): Promise<VendorNet | null> {
  if (!existsSync(exe)) return null
  const out = await runJson(exe, timeoutMs)
  return out ? parseTailscaleStatus(out) : null
}

/**
 * Разбудить путь Tailscale: без трафика он забывается, и первое соединение могло не установиться и за 10 с.
 * `tailscale ping` сам заканчивается, как только нашёлся прямой путь.
 */
export function wakeTailscale(ip: string, exe = TAILSCALE_EXE): void {
  if (!ipv4(ip) || !existsSync(exe)) return
  execFile(exe, ['ping', '--c=6', '--timeout=3s', ip], { timeout: 20_000, windowsHide: true }, () => undefined)
}

/** Адреса участников для поиска хостов: только в сети и не больше limit (большая корпоративная сеть — не повод слать пакеты всем). */
export function peerTargets(nets: (VendorNet | null | undefined)[], limit = 64): string[] {
  const out: string[] = []
  for (const n of nets) for (const p of n?.peers ?? []) if (p.online && !out.includes(p.ip)) out.push(p.ip)
  return out.slice(0, limit)
}

/** Путь до адреса по данным NetBird/Tailscale. */
export function peerInfo(nets: (VendorNet | null | undefined)[], ip: string): VpnPeer | undefined {
  for (const n of nets) {
    const p = n?.peers.find((x) => x.ip === ip)
    if (p) return p
  }
  return undefined
}
