import { createSocket, type Socket } from 'node:dgram'
import { DISCOVERY_MAGIC, DISCOVERY_PORT, parseDiscoveryReply } from '@shared/protocol'
import type { ChannelVerdict, PingStats } from '@shared/types'
import { run } from '../../elevate'

/** Задержки по порядку отправки: null — ответ не пришёл за секунду. */
export type Samples = (number | null)[]

const REPLY_TIMEOUT_MS = 1000

/** Сводка по замерам. Всплеск — ответ медленнее медианы больше чем на 100 мс. */
export function pingStats(samples: Samples): PingStats | undefined {
  if (!samples.length) return undefined
  const ok = samples.filter((x): x is number => x !== null).sort((a, b) => a - b)
  const lost = samples.length - ok.length
  if (!ok.length) return { sent: samples.length, lost, minMs: 0, medianMs: 0, p95Ms: 0, maxMs: 0, spikes: 0 }
  const at = (q: number): number => ok[Math.min(ok.length - 1, Math.floor(ok.length * q))]
  const median = at(0.5)
  return {
    sent: samples.length,
    lost,
    minMs: Math.round(ok[0]),
    medianMs: Math.round(median),
    p95Ms: Math.round(at(0.95)),
    maxMs: Math.round(ok[ok.length - 1]),
    spikes: ok.filter((x) => x > median + 100).length
  }
}

/** Связь «дёргается»: всплески, потери или большой разброс. */
export function unstable(s: PingStats | undefined): boolean {
  if (!s || s.sent === 0) return false
  if (s.lost === s.sent) return true
  return s.spikes >= 2 || s.lost / s.sent >= 0.05 || s.maxMs - s.medianMs > 150
}

/**
 * Вывод «Проверки канала»: сравниваем путь до хоста с путём до интернета и до своего роутера в то же время.
 * Скачет уже до роутера — дело в Wi-Fi или домашней сети; до роутера ровно, а до интернета нет — в провайдере;
 * скачет только хост — в пути через сеть.
 */
export function channelVerdict(r: {
  host?: PingStats
  internet?: PingStats
  wifi: boolean
  signal?: number
  direct?: boolean
  /** Скачет уже до роутера (gatewayBad); undefined — роутер не замерен. */
  homeBad?: boolean
}): ChannelVerdict {
  const hostDown = !r.host || r.host.lost === r.host.sent
  const netDown = !r.internet || r.internet.lost === r.internet.sent
  if (hostDown) return netDown ? 'no_internet' : 'host_down'
  const hostBad = unstable(r.host)
  const netBad = !netDown && unstable(r.internet)
  const weakWifi = r.wifi && r.signal !== undefined && r.signal < 60
  const home = r.wifi ? 'wifi' : 'home'
  if ((hostBad || netBad) && r.homeBad) return home
  if (hostBad && (netBad || netDown)) return r.homeBad === false ? 'line' : r.wifi ? 'wifi' : 'line'
  if (hostBad) return weakWifi ? 'wifi' : r.direct === false ? 'relay' : 'route'
  if (r.host!.medianMs > 80) return r.direct === false ? 'relay' : 'far'
  if (netBad && r.wifi && r.homeBad !== false) return 'wifi'
  return 'ok'
}

/**
 * Пинг хоста через его порт поиска (UDP 47901): хост отвечает на каждый запрос, как при поиске.
 * Отправка с адреса своей сети (bindIp), иначе Windows может выбрать другой адаптер.
 */
export function pingHost(address: string, opts: { bindIp?: string; count: number; intervalMs: number; port?: number }): Promise<Samples> {
  // В запросе поиска нет номера, и хост его не вернёт. Если отвечать «самому раннему из ждущих», одна потеря
  // сдвигала все следующие ответы на интервал (250 мс) — скачки, которых не было. Поэтому у каждого запроса
  // свой сокет (свой порт): ответ приходит ровно на него.
  return new Promise((resolve) => {
    const out: Samples = []
    const open = new Set<Socket>()
    let timer: NodeJS.Timeout | null = null
    let done = false
    const close = (s: Socket): void => {
      open.delete(s)
      try {
        s.close()
      } catch {
        /* уже закрыт */
      }
    }
    const finish = (): void => {
      if (done) return
      done = true
      if (timer) clearInterval(timer)
      for (const s of [...open]) close(s)
      while (out.length < opts.count) out.push(null)
      resolve(out)
    }
    const payload = Buffer.from(DISCOVERY_MAGIC)
    const one = (i: number): void => {
      const s = createSocket('udp4')
      open.add(s)
      let at = 0
      const expire = setTimeout(() => close(s), REPLY_TIMEOUT_MS)
      s.on('error', () => (clearTimeout(expire), close(s)))
      s.on('message', (msg, rinfo) => {
        if (rinfo.address !== address || !parseDiscoveryReply(msg) || !at) return
        out[i] = performance.now() - at
        clearTimeout(expire)
        close(s)
      })
      s.bind(0, opts.bindIp, () => {
        if (done) return close(s)
        at = performance.now()
        try {
          s.send(payload, opts.port ?? DISCOVERY_PORT, address)
        } catch {
          /* адрес сети пропал — останется потерей */
        }
      })
    }
    timer = setInterval(() => {
      if (out.length >= opts.count) {
        if (timer) clearInterval(timer)
        timer = null
        setTimeout(finish, REPLY_TIMEOUT_MS + 50)
        return
      }
      out.push(null)
      one(out.length - 1)
    }, opts.intervalMs)
  })
}

/** Запрос DNS (A ya.ru) с номером id: по нему ответ сопоставляется точно. */
function dnsQuery(id: number): Buffer {
  const name = Buffer.from([2, 0x79, 0x61, 2, 0x72, 0x75, 0]) // ya.ru
  const head = Buffer.from([id >> 8, id & 255, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0])
  return Buffer.concat([head, name, Buffer.from([0, 1, 0, 1])])
}

/**
 * «Пинг» интернета запросами DNS по UDP: как и игра, это UDP, а ICMP часть сетей режет или пропускает вне очереди.
 * Первый сервер не ответил ни разу за 4 запроса — переходим на запасной.
 */
export function pingInternet(opts: { count: number; intervalMs: number; servers?: string[] }): Promise<Samples> {
  const servers = opts.servers ?? ['77.88.8.8', '1.1.1.1']
  return new Promise((resolve) => {
    const s = createSocket('udp4')
    const sentAt = new Map<number, number>()
    const out: Samples = []
    let server = 0
    /** Первые запросы, на которые не ответил закрытый сервер: это не потери канала. */
    let skip = 0
    let timer: NodeJS.Timeout | null = null
    const base = Math.floor(Math.random() * 30000)
    const finish = (): void => {
      if (timer) clearInterval(timer)
      try {
        s.close()
      } catch {
        /* уже закрыт */
      }
      while (out.length < opts.count) out.push(null)
      resolve(out.slice(skip))
    }
    s.on('error', finish)
    s.on('message', (msg) => {
      if (msg.length < 12) return
      const id = msg.readUInt16BE(0)
      const t = sentAt.get(id)
      if (t === undefined) return
      const rtt = performance.now() - t
      if (rtt <= REPLY_TIMEOUT_MS) out[id - base] = rtt
      sentAt.delete(id)
    })
    s.bind(0, () => {
      timer = setInterval(() => {
        const i = out.length
        if (i >= opts.count) {
          if (timer) clearInterval(timer)
          timer = null
          setTimeout(finish, REPLY_TIMEOUT_MS)
          return
        }
        if (i === 4 && out.every((x) => x === null) && server < servers.length - 1) {
          server++
          skip = i
        }
        const id = base + i
        sentAt.set(id, performance.now())
        out.push(null)
        try {
          s.send(dnsQuery(id), 53, servers[server])
        } catch {
          /* нет сети — потеря */
        }
      }, opts.intervalMs)
    })
  })
}

/** Уровень сигнала Wi-Fi, % (`netsh wlan show interfaces`; строка с процентом есть в любом языке Windows). */
export function parseWifiSignal(stdout: string): number | undefined {
  for (const line of stdout.split(/\r?\n/)) {
    const m = /:\s*(\d{1,3})\s*%/.exec(line)
    if (m) {
      const v = Number(m[1])
      if (v >= 0 && v <= 100) return v
    }
  }
  return undefined
}

export async function wifiSignal(): Promise<number | undefined> {
  const res = await run('netsh', ['wlan', 'show', 'interfaces'], 4000).catch(() => null)
  return res ? parseWifiSignal(res.stdout) : undefined
}
