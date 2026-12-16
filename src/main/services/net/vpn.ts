import { networkInterfaces, type NetworkInterfaceInfo } from 'node:os'
import { DEFAULT_NET_ORDER, type NetSettings, type NetStatus, type VpnKind, type VpnLink, type VpnStatus } from '@shared/types'

export const isRadminIp = (ip: string): boolean => /^26\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(ip)

/** Широковещательный адрес сети Radmin. */
export const RADMIN_BROADCAST = '26.255.255.255'

const ipToInt = (ip: string): number | undefined => {
  const p = ip.split('.').map(Number)
  if (p.length !== 4 || p.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return undefined
  return ((p[0] << 24) | (p[1] << 16) | (p[2] << 8) | p[3]) >>> 0
}
const intToIp = (n: number): string => [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.')
const maskOf = (prefix: number): number => (prefix <= 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0)

/** Адрес из 100.64.0.0/10 (CGNAT): так адресуют NetBird и Tailscale. */
export function isCgnatIp(ip: string): boolean {
  const n = ipToInt(ip.replace(/^::ffff:/, ''))
  return n !== undefined && (n & maskOf(10)) === ipToInt('100.64.0.0')
}

/** Адрес внутри подсети link (ip/prefix). */
export function inLink(ip: string, link: Pick<VpnLink, 'ip' | 'prefix'>): boolean {
  const a = ipToInt(ip.replace(/^::ffff:/, ''))
  const b = ipToInt(link.ip)
  if (a === undefined || b === undefined) return false
  const m = maskOf(link.prefix)
  return (a & m) === (b & m)
}

/** Есть ли в сети широковещательная рассылка: NetBird и Tailscale — сети уровня IP (WireGuard), broadcast не доходит. */
export const hasBroadcast = (kind: VpnKind): boolean => kind !== 'netbird' && kind !== 'tailscale'

/** Широковещательный адрес подсети: для Radmin — вся 26.0.0.0/8 (так его видят остальные участники сети). */
export function broadcastOf(link: Pick<VpnLink, 'kind' | 'ip' | 'prefix'>): string {
  if (link.kind === 'radmin') return RADMIN_BROADCAST
  const b = ipToInt(link.ip) ?? 0
  return intToIp((b | ~maskOf(link.prefix)) >>> 0)
}

/** Через какую из своих сетей идёт адрес (Radmin — вся 26.0.0.0/8, остальные — подсеть адаптера). */
export function linkFor(ip: string, links: VpnLink[]): VpnLink | undefined {
  const v4 = ip.replace(/^::ffff:/, '')
  return links.find((l) => (l.kind === 'radmin' ? isRadminIp(v4) : inLink(v4, l)))
}

/** Порядок сетей по предпочтению пользователя: выбранная первой, дальше — как по умолчанию. */
export function netOrder(prefer: NetSettings['prefer'] = 'auto'): VpnKind[] {
  return prefer === 'auto' ? [...DEFAULT_NET_ORDER] : [prefer, ...DEFAULT_NET_ORDER.filter((k) => k !== prefer)]
}

/** Из нескольких адресов хоста — тот, до которого есть своя сеть, с учётом предпочтения. */
export function pickAddress(addresses: string[], links: VpnLink[], prefer: NetSettings['prefer'] = 'auto'): string | undefined {
  const order = netOrder(prefer)
  const rank = (ip: string): number => {
    const l = linkFor(ip, links)
    return l ? order.indexOf(l.kind) : Infinity
  }
  return [...addresses].filter((a) => rank(a) < Infinity).sort((a, b) => rank(a) - rank(b))[0]
}

const prefixOf = (a: NetworkInterfaceInfo): number => {
  if (a.cidr) {
    const n = Number(a.cidr.split('/')[1])
    if (Number.isInteger(n) && n >= 0 && n <= 32) return n
  }
  const m = ipToInt(a.netmask) ?? 0
  let n = 0
  while (n < 32 && m & (0x80000000 >>> n)) n++
  return n
}

/** Сведения из программ сетей и от помощника, без которых адаптер не всегда узнать по имени. */
export interface DetectOptions {
  /** Адаптеры ZeroTier по описанию драйвера («ZeroTier Virtual Port»): подключение могли переименовать. */
  ztNames?: ReadonlySet<string>
  /** Описания адаптеров от помощника (имя → описание драйвера). */
  descriptions?: ReadonlyMap<string, string>
  /** Адаптеры со шлюзом (выход в интернет) — не кандидаты в «другие сети». */
  gateways?: ReadonlySet<string>
  /** `netbird status --json`: адрес этого ПК и маска сети NetBird. */
  netbird?: { ip: string; prefix: number }
  /** `tailscale status --json`: адреса этого ПК. */
  tailscale?: string[]
  /** Настройки сетей: выключенные и разрешённые вручную. */
  net?: Pick<NetSettings, 'disabled' | 'extraAdapters'>
}

const VIRTUAL = /wireguard|wintun|\btap\b|\btun\b|tunnel|vpn|hamachi|openvpn|lanbro|softether|amnezia/i
const NOT_PLAY = /hyper-v|vethernet|vmware|virtualbox|loopback|bluetooth|wsl|docker|npcap|warp|cloudflare/i

/**
 * Виртуальные сети, через которые играем:
 * - Radmin VPN — адрес 26.x;
 * - ZeroTier — адаптер «ZeroTier One [id сети]» или переименованный (ztNames);
 * - NetBird — адаптер «wt0»/«NetBird» или адрес, который назвал `netbird status`; подсеть — сеть NetBird;
 * - Tailscale — адаптер «Tailscale» или его адрес; подсеть — 100.64.0.0/10 (адрес на адаптере /32);
 * - другие — адаптеры, которые пользователь разрешил сам (WireGuard, LanBro, Hamachi…).
 * Выключенные в настройках сети в links не попадают (статус показывает, что сеть есть, но выключена).
 */
export function detectNetworks(ifaces: NodeJS.Dict<NetworkInterfaceInfo[]> = networkInterfaces(), opts: DetectOptions = {}): NetStatus {
  const links: VpnLink[] = []
  const seen: Partial<Record<VpnKind, string>> = {}
  const candidates: NonNullable<NetStatus['candidates']> = []
  const disabled = new Set(opts.net?.disabled ?? [])
  const extra = new Set(opts.net?.extraAdapters ?? [])
  const nbIp = opts.netbird?.ip
  const tsIps = new Set(opts.tailscale ?? [])
  for (const [name, addrs] of Object.entries(ifaces)) {
    const v4 = (addrs ?? []).filter((a) => a.family === 'IPv4' && !a.internal)
    const usable = v4.filter((a) => !a.address.startsWith('169.254.'))
    const desc = opts.descriptions?.get(name) ?? ''
    const label = `${name} ${desc}`
    const zt = /zerotier/i.test(name) || !!opts.ztNames?.has(name) || /zerotier/i.test(desc)
    const radminAddr = v4.find((a) => isRadminIp(a.address))
    if (radminAddr && !zt) {
      // Как в detectRadmin до 0.6.2: один адрес Radmin (первый найденный), даже если 26.x окажется на двух адаптерах.
      if (!links.some((l) => l.kind === 'radmin')) links.push({ kind: 'radmin', ip: radminAddr.address, prefix: 8, adapterName: name })
      continue
    }
    if (/radmin/i.test(label) && !zt) {
      seen.radmin ??= name
      continue
    }
    if (zt) {
      seen.zerotier ??= name
      // Адрес 169.254.x — сеть ещё не выдала адрес (или не одобрила этот ПК).
      for (const a of usable) links.push({ kind: 'zerotier', ip: a.address, prefix: prefixOf(a), adapterName: name })
      continue
    }
    const netbird = /netbird/i.test(label) || /^wt\d+$/i.test(name) || (!!nbIp && usable.some((a) => a.address === nbIp))
    if (netbird) {
      seen.netbird ??= name
      for (const a of usable) {
        const own = prefixOf(a)
        // Маска сети NetBird (обычно /16 внутри 100.64.0.0/10); если программа не ответила — по адаптеру или весь CGNAT.
        const prefix = nbIp === a.address && opts.netbird ? opts.netbird.prefix : own >= 10 && own <= 24 ? own : 10
        links.push({ kind: 'netbird', ip: a.address, prefix, adapterName: name })
      }
      continue
    }
    const tailscale = /tailscale/i.test(label) || usable.some((a) => tsIps.has(a.address))
    if (tailscale) {
      seen.tailscale ??= name
      for (const a of usable) if (isCgnatIp(a.address)) links.push({ kind: 'tailscale', ip: a.address, prefix: 10, adapterName: name })
      continue
    }
    if (!usable.length) continue
    if (extra.has(name)) {
      // Адрес /32 (часто у WireGuard) подсети не говорит: принимаем соседей по /24.
      for (const a of usable) links.push({ kind: 'other', ip: a.address, prefix: prefixOf(a) >= 31 ? 24 : prefixOf(a), adapterName: name })
      continue
    }
    if (opts.gateways?.has(name) || NOT_PLAY.test(label)) continue
    if (VIRTUAL.test(label)) {
      candidates.push({ name, ...(desc ? { description: desc } : {}), ip: usable[0].address })
    }
  }
  const status = (kind: VpnKind): VpnStatus => {
    const l = links.find((x) => x.kind === kind)
    const off = disabled.has(kind) ? { disabled: true } : {}
    if (l) return { installed: true, connected: true, ip: l.ip, adapterName: l.adapterName, ...off }
    const name = seen[kind]
    return name ? { installed: true, connected: false, adapterName: name, ...off } : { installed: false, connected: false, ...off }
  }
  // Radmin первым: его адрес — основной (старые версии Streamly знают только Radmin). Дальше NetBird, Tailscale, ZeroTier, другие.
  const hostOrder: VpnKind[] = ['radmin', 'netbird', 'tailscale', 'zerotier', 'other']
  links.sort((a, b) => hostOrder.indexOf(a.kind) - hostOrder.indexOf(b.kind))
  const result: NetStatus = {
    radmin: status('radmin'),
    zerotier: status('zerotier'),
    netbird: status('netbird'),
    tailscale: status('tailscale'),
    links: links.filter((l) => !disabled.has(l.kind))
  }
  if (candidates.length) result.candidates = candidates
  return result
}

/** Есть ли хоть одна сеть для игры. */
export const netOnline = (n: NetStatus): boolean => n.links.length > 0
