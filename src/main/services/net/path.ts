import { type NetSettings, type VpnKind } from '@shared/types'
import { netOrder } from './vpn'

/** Путь до хоста через одну из сетей. */
export interface HostPath {
  address: string
  kind?: VpnKind
  /** Задержка ответа на поиск; нет — не измерена. */
  rttMs?: number
}

/**
 * Лучший из путей до одного хоста. Пользователь выбрал сеть сам — берём её. Иначе — самый быстрый: одна программа
 * может вести напрямую (7 мс), другая через ретранслятор (110 мс). Почти равные по задержке — в обычном порядке (первым
 * Radmin), чтобы выбор не менялся от замера к замеру.
 */
export function bestPath<T extends HostPath>(paths: T[], prefer: NetSettings['prefer'] = 'auto'): T | undefined {
  const order = netOrder(prefer)
  const rank = (p: T): number => (p.kind ? order.indexOf(p.kind) : order.length)
  const byOrder = (list: T[]): T | undefined => [...list].sort((a, b) => rank(a) - rank(b) || (a.address < b.address ? -1 : 1))[0]
  if (prefer !== 'auto') return byOrder(paths)
  const fastest = Math.min(...paths.map((p) => p.rttMs ?? Infinity))
  if (!Number.isFinite(fastest)) return byOrder(paths)
  const close = fastest + Math.max(10, fastest * 0.5)
  return byOrder(paths.filter((p) => (p.rttMs ?? Infinity) <= close))
}

/** Сколько ждём прямой путь до хоста перед замером канала. */
export const PATH_WAIT_MS = 6000
/** Если в прошлый раз прямого пути так и не появилось: второй раз зря не ждём. */
export const PATH_WAIT_RELAYED_MS = 2000
const PATH_STEP_MS = 700

/**
 * NetBird и Tailscale начинают соединение через ретранслятор и только через несколько секунд переходят на прямой путь
 * (NetBird к тому же закрывает простаивающие туннели). Замер, начатый раньше, мерил бы ретранслятор, и вся игра шла бы
 * с заниженным качеством. Ждём прямой путь, но недолго: у части игроков его не бывает вовсе.
 * probe читает состояние заново: true — напрямую, false — через ретранслятор, undefined — ещё неизвестно,
 * null — программа сети не отвечает (ждать нечего).
 */
export async function settlePath(
  probe: () => Promise<boolean | undefined | null>,
  opts: { maxMs: number; cancelled?: () => boolean; now?: () => number; sleep?: (ms: number) => Promise<void> }
): Promise<{ direct?: boolean; waitedMs: number }> {
  const now = opts.now ?? Date.now
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  const start = now()
  for (;;) {
    const direct = await probe()
    const waitedMs = now() - start
    if (direct === true) return { direct, waitedMs }
    if (direct === null || opts.cancelled?.()) return { waitedMs }
    if (waitedMs + PATH_STEP_MS > opts.maxMs) return { ...(direct === false ? { direct } : {}), waitedMs }
    await sleep(PATH_STEP_MS)
  }
}
