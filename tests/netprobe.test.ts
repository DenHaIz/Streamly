import { describe, expect, it } from 'vitest'
import {
  analyzeStep,
  bitrateForCapacity,
  chooseCodec,
  CongestionWatch,
  confirmOutcome,
  naturalBitrate,
  PROBE_PACKET,
  PROBE_STEP_MS,
  probeOutcome,
  probeRates,
  probeTarget,
  wireKbps,
  medianDelay,
  startBitrate,
  type ProbeSample
} from '../src/shared/netprobe'
import { measureChannel, ProbeClient, ProbeHost } from '../src/main/services/net/probe'
import { createSocket } from 'node:dgram'
import { lowerProfile } from '../src/main/services/client/quality'
import { normalizeNetMemory, normalizeSettings } from '../src/main/settings'
import type { Settings } from '../src/shared/types'

/**
 * Канал с узким местом: ступень со скоростью rate через канал capKbps. Пока rate ≤ cap — всё доходит
 * с постоянной задержкой; выше — очередь растёт, а то, что не влезло в буфер (bufferMs), теряется.
 */
function bottleneck(
  rate: number,
  capKbps: number,
  opts: { randomLoss?: number; bufferMs?: number; delay?: number; jitter?: number; ms?: number } = {}
): { sent: number; samples: ProbeSample[] } {
  const stepMs = opts.ms ?? PROBE_STEP_MS
  const sent = Math.floor((rate * stepMs) / (PROBE_PACKET * 8))
  const samples: ProbeSample[] = []
  const service = (PROBE_PACKET * 8) / capKbps // мс на пакет
  const buffer = opts.bufferMs ?? 150
  let free = 0
  for (let i = 0; i < sent; i++) {
    const sentAt = (i * stepMs) / sent
    if (opts.randomLoss && (i * 7919) % 100 < opts.randomLoss * 100) continue
    const start = Math.max(sentAt, free)
    if (start - sentAt > buffer) continue
    free = start + service
    // Разброс задержки сети (ретранслятор, Wi-Fi): не зависит от скорости.
    const jitter = opts.jitter ? ((i * 104729) % 1000) / 1000 * opts.jitter : 0
    samples.push({ sentAt: 1000 + sentAt, arrivedAt: 5000 + (opts.delay ?? 20) + free + jitter })
  }
  return { sent, samples }
}

function run(capKbps: number, target: number, opts: { randomLoss?: number; jitter?: number } = {}) {
  const steps = []
  let base: number | undefined
  for (const rate of probeRates(target)) {
    const { sent, samples } = bottleneck(rate, capKbps, opts)
    if (base === undefined) base = medianDelay(samples)
    const r = analyzeStep(rate, sent, samples, base ?? 0, PROBE_STEP_MS)
    steps.push(r)
    const out = probeOutcome(steps)
    if (out?.saturated) return out
  }
  return probeOutcome(steps)
}

describe('UDP channel probe', () => {
  it('plans steps up to the host cap with FEC and headroom', () => {
    expect(probeTarget(20000, 20)).toBe(34286)
    expect(probeRates(probeTarget(20000, 20))).toEqual([6000, 9600, 15360, 24576, 39322])
    expect(probeRates(probeTarget(0, 20)).at(-1)).toBe(100000)
  })

  it('finds the bottleneck: the fastest step without loss or a growing queue', () => {
    const slow = run(15000, probeTarget(20000, 20))!
    expect(slow.saturated).toBe(true)
    expect(slow.capacityKbps).toBeGreaterThanOrEqual(13000)
    expect(slow.capacityKbps).toBeLessThanOrEqual(15400)
    // На таком канале видео — около 10 Мбит/с, а не потолок хоста 20.
    // Весь поток (видео вместе с FEC, как считает Apollo) занимает не больше 70% настоящего канала.
    expect(wireKbps(bitrateForCapacity(slow.capacityKbps, 20, 'balanced'), 20)).toBeLessThanOrEqual(15000 * 0.7)

    const fast = run(200000, probeTarget(20000, 20))!
    expect(fast.saturated).toBe(false)
    expect(fast.capacityKbps).toBe(39322)
    expect(bitrateForCapacity(fast.capacityKbps, 20, 'balanced')).toBeGreaterThanOrEqual(20000)

    // Совсем слабый канал (4 Мбит/с): уже первая ступень не проходит — оценка по тому, что дошло.
    const weak = run(4000, probeTarget(20000, 20))!
    expect(weak.saturated).toBe(true)
    expect(weak.capacityKbps).toBeGreaterThan(2500)
    expect(weak.capacityKbps).toBeLessThanOrEqual(4000)
  })

  it('tells constant losses (Wi-Fi) from congestion', () => {
    // 2% потерь на любой скорости: канал при этом широкий, замер не должен упасть до первой ступени.
    const wifi = run(200000, probeTarget(20000, 20), { randomLoss: 0.02 })!
    expect(wifi.capacityKbps).toBe(39322)
    expect(wifi.baseLossPct).toBeGreaterThan(0)
  })

  it('does not take network jitter (Radmin relay) for a queue', () => {
    // Разброс до 100 мс на широком канале: от минимума это выглядело бы как очередь 50 мс, но замер не должен упереться.
    const relay = run(200000, probeTarget(20000, 20), { jitter: 100 })!
    expect(relay.saturated).toBe(false)
    // А настоящее узкое место с тем же разбросом находится.
    const slow = run(15000, probeTarget(20000, 20), { jitter: 100 })!
    expect(slow.saturated).toBe(true)
    expect(slow.capacityKbps).toBeLessThanOrEqual(15400)
  })

  it('gives less of the channel to video when latency matters more', () => {
    expect(bitrateForCapacity(30000, 20, 'latency')).toBeLessThan(bitrateForCapacity(30000, 20, 'balanced'))
    expect(bitrateForCapacity(30000, 20, 'balanced')).toBeLessThan(bitrateForCapacity(30000, 20, 'quality'))
    expect(bitrateForCapacity(1000, 20, 'balanced')).toBe(2500)
  })

  it('runs over real UDP sockets: host paces steps, client collects them and pings', async () => {
    const hostSock = createSocket('udp4')
    await new Promise<void>((r) => hostSock.bind(0, '127.0.0.1', () => r()))
    const port = hostSock.address().port
    const probe = new ProbeHost((b, p, a) => hostSock.send(b, p, a))
    hostSock.on('message', (m, rinfo) => probe.onPacket(m, rinfo))
    const token = probe.open('127.0.0.1')
    // Чужой токен не регистрируется.
    const stranger = new ProbeClient('127.0.0.1', port, 'x'.repeat(16))
    expect(await stranger.start(400)).toBe(false)
    stranger.close()

    const pc = new ProbeClient('127.0.0.1', port, token)
    expect(await pc.start()).toBe(true)
    const out = await measureChannel(
      pc,
      async (id, kbps, ms) => ({ sent: await probe.step(token, id, kbps, ms), kbps }),
      probeTarget(5000, 20),
      () => false
    )
    expect(out).not.toBeNull()
    expect(out!.steps[0].received).toBeGreaterThan(0)
    expect(out!.capacityKbps).toBeGreaterThanOrEqual(6000)

    const rtts: (number | null)[] = []
    pc.startPings(20, (r) => rtts.push(r))
    await new Promise((r) => setTimeout(r, 300))
    expect(rtts.filter((r) => r !== null).length).toBeGreaterThan(3)
    // Хост закрыл токен (игрок ушёл): ответов больше нет — пинги считаются потерянными.
    probe.close(token)
    rtts.length = 0
    await new Promise((r) => setTimeout(r, 1300))
    expect(rtts.some((r) => r === null)).toBe(true)
    expect(await probe.step(token, 0, 6000, 100)).toBe(0)
    pc.close()
    hostSock.close()
  }, 15000)
})

describe('probe retry', () => {
  /** Замер через фейковый канал: steps[id] — какой канал видит ступень с этим номером. */
  async function measure(capFor: (id: number) => number) {
    const store = new Map<number, ProbeSample[]>()
    const asked: number[] = []
    const pc = { expect: (id: number) => store.set(id, []), samples: (id: number) => store.get(id) ?? [] } as unknown as ProbeClient
    const out = await measureChannel(
      pc,
      async (id, kbps) => {
        asked.push(id)
        const b = bottleneck(kbps, capFor(id), { bufferMs: 60 })
        store.set(id, b.samples)
        return { sent: b.sent, kbps }
      },
      probeTarget(20000, 20),
      () => false,
      { retryPauseMs: 0 }
    )
    return { out: out!, asked }
  }

  it('measures again when even the first step fails (relay → direct switch), keeps the better result', async () => {
    // Первая попытка — ретранслятор на 2 Мбит/с, вторая — прямой путь на 30 Мбит/с.
    const { out, asked } = await measure((id) => (id < 16 ? 2000 : 30000))
    expect(out.retried).toBe(true)
    expect(out.firstKbps).toBeLessThan(2500)
    expect(out.capacityKbps).toBeGreaterThan(15000)
    expect(asked[0]).toBe(0)
    expect(asked[1]).toBe(16)
    // У хоста 10 ступеней на замер: первая попытка потратила одну.
    expect(asked.length).toBeLessThanOrEqual(10)
  })

  it('keeps the first result if the channel really is that slow, and does not retry a normal probe', async () => {
    const slow = await measure(() => 2000)
    expect(slow.out.retried).toBe(true)
    expect(slow.out.capacityKbps).toBeLessThan(2500)
    const normal = await measure(() => 12000)
    expect(normal.out.retried).toBeUndefined()
    expect(normal.asked.every((id) => id < 16)).toBe(true)
  })
})

describe('probe confirm step', () => {
  /**
   * Канал, который отдаёт пачку быстро, а держит медленно (Wi-Fi, ретранслятор, шейпер провайдера):
   * первые burstMs мс — burstKbps, дальше — sustainedKbps.
   */
  async function measure(o: { burstKbps: number; sustainedKbps: number; burstMs?: number; jitter?: number; randomLoss?: number; hostMaxMs?: number; share?: number }) {
    const store = new Map<number, ProbeSample[]>()
    const asked: { id: number; kbps: number; ms: number }[] = []
    const pc = { expect: (id: number) => store.set(id, []), samples: (id: number) => store.get(id) ?? [] } as unknown as ProbeClient
    const out = await measureChannel(
      pc,
      async (id, kbps, ms) => {
        const dur = Math.min(ms, o.hostMaxMs ?? 2000)
        asked.push({ id, kbps, ms: dur })
        const cap = dur > (o.burstMs ?? 600) ? o.sustainedKbps : o.burstKbps
        const b = bottleneck(kbps, cap, { bufferMs: 80, ms: dur, jitter: o.jitter, randomLoss: o.randomLoss })
        store.set(id, b.samples)
        return { sent: b.sent, kbps }
      },
      probeTarget(20000, 20),
      () => false,
      { retryPauseMs: 0, share: (uneven) => (uneven ? 0.68 : (o.share ?? 0.8)) }
    )
    return { out: out!, asked }
  }

  it('holds the found rate for 2 s and keeps the estimate when the channel sustains it', async () => {
    const { out, asked } = await measure({ burstKbps: 200000, sustainedKbps: 200000 })
    expect(out.confirmed).toBe(true)
    expect(out.capacityKbps).toBe(39322)
    expect(out.uneven).toBe(false)
    const c = asked.filter((a) => a.id >= 32)
    expect(c).toHaveLength(1)
    expect(c[0].ms).toBe(2000)
    // Проверка — на той скорости, что пойдёт видео: 80% канала.
    expect(c[0].kbps).toBe(Math.round(39322 * 0.8))
  })

  it('brings a burst-only estimate down to what the channel holds (laptop on office Wi-Fi)', async () => {
    // Короткие ступени видят 30 Мбит/с, а держит канал 7.
    const { out, asked } = await measure({ burstKbps: 30000, sustainedKbps: 7000 })
    expect(out.confirms!.length).toBeGreaterThanOrEqual(1)
    expect(out.capacityKbps * 0.8).toBeLessThanOrEqual(7000)
    expect(out.capacityKbps * 0.8).toBeGreaterThan(4000)
    expect(bitrateForCapacity(out.capacityKbps, 20, 'balanced')).toBeLessThanOrEqual(5000)
    // Не больше 10 ступеней на замер (лимит хоста) и не больше 8 с ступеней.
    expect(asked.length).toBeLessThanOrEqual(10)
    expect(asked.reduce((t, a) => t + a.ms, 0)).toBeLessThanOrEqual(8000)
  })

  it('does not lower the estimate for random Wi-Fi losses without a queue, but marks the channel uneven', () => {
    const o = { capacityKbps: 9600, saturated: true, baseLossPct: 0, steps: [] }
    const step = (loss: number, queueMs: number) => ({ rateKbps: 4800, sent: 1000, received: Math.round(1000 * (1 - loss)), loss, queueMs, deliveredKbps: Math.round(4800 * (1 - loss)) })
    const wifi = confirmOutcome(o, step(0.05, 0), 0.5)
    expect(wifi).toMatchObject({ capacityKbps: 9600, confirmed: true, uneven: true })
    // Очередь растёт — канал не держит: оценка вниз.
    const full = confirmOutcome(o, step(0.05, 120), 0.5)
    expect(full.confirmed).toBe(false)
    expect(full.capacityKbps).toBeLessThan(9600)
    // Потери большие — тоже не случайность.
    expect(confirmOutcome(o, step(0.2, 0), 0.5).confirmed).toBe(false)
  })

  it('works with a host that cuts steps to 1 s (0.6)', async () => {
    const { out, asked } = await measure({ burstKbps: 30000, sustainedKbps: 7000, burstMs: 600, hostMaxMs: 1000 })
    expect(asked.filter((a) => a.id >= 32).every((a) => a.ms === 1000)).toBe(true)
    expect(out.capacityKbps * 0.8).toBeLessThanOrEqual(7000)
  })

  it('gives video less of an uneven channel (Wi-Fi jitter, constant losses)', async () => {
    const even = await measure({ burstKbps: 200000, sustainedKbps: 200000 })
    const jittery = await measure({ burstKbps: 200000, sustainedKbps: 200000, jitter: 60 })
    expect(jittery.out.uneven).toBe(true)
    const lossy = await measure({ burstKbps: 200000, sustainedKbps: 200000, randomLoss: 0.02 })
    expect(lossy.out.uneven).toBe(true)
    for (const m of ['stable', 'balanced', 'latency', 'quality'] as const) {
      expect(bitrateForCapacity(30000, 20, m, true)).toBeLessThan(bitrateForCapacity(30000, 20, m))
    }
    expect(even.out.uneven).toBe(false)
  })
})

describe('host probe budget', () => {
  it('cuts steps to 2 s and 8 s per measurement', async () => {
    const sent: number[] = []
    const host = new ProbeHost(() => sent.push(1))
    const token = host.open('127.0.0.1')
    host.onPacket(Buffer.concat([Buffer.from('SPRBR'), Buffer.from(token, 'latin1')]), { address: '127.0.0.1', port: 5000, family: 'IPv4', size: 21 })
    const t0 = performance.now()
    await host.step(token, 0, 1000, 5000)
    const took = performance.now() - t0
    expect(took).toBeLessThan(2600)
    expect(took).toBeGreaterThan(1800)
    for (let i = 1; i < 4; i++) await host.step(token, i, 1000, 2000)
    expect(host.canStep(token)).toBe(false)
    host.resetSteps(token)
    expect(host.canStep(token)).toBe(true)
  }, 15000)
})

describe('congestion watch', () => {
  it('sees that the network came back after a long gap, but not after a short one, sleep or a new path', () => {
    const run = (gapMs: number, lost: boolean, before = true): number | undefined => {
      const w = new CongestionWatch()
      if (before) for (let t = 0; t <= 5000; t += 200) w.add(t, 7)
      // Потерянные отмечаются через секунду и перемешаны с новыми ответами.
      const list: [number, number | null][] = []
      if (lost) for (let t = 5200; t < 5000 + gapMs; t += 200) list.push([t + 1000, null])
      for (let t = 5000 + gapMs; t <= 6000 + gapMs; t += 200) list.push([t + 7, 7])
      for (const [at, rtt] of list.sort((a, b) => a[0] - b[0])) w.add(at, rtt)
      return w.returned(6000 + gapMs, 5000)
    }
    expect(run(6000, true)).toBe(6007)
    expect(run(3000, true)).toBeUndefined()
    expect(run(20_000, false)).toBeUndefined()
    expect(run(6000, true, false)).toBeUndefined()
  })
  it('flags a queue that holds for 3 seconds, not a single spike', () => {
    const w = new CongestionWatch()
    let t = 0
    for (; t < 10_000; t += 200) w.add(t, 30)
    expect(w.congested(t)).toBe(false)
    // Один всплеск.
    w.add(t, 300)
    expect(w.congested(t)).toBe(false)
    // Очередь 4 с (поиск сетей Wi-Fi, загрузка у хоста) — переждать, а не перезапускать игру.
    for (let i = 0; i < 20; i++) {
      t += 200
      w.add(t, 120)
      expect(w.congested(t)).toBe(false)
    }
    for (let i = 0; i < 20; i++) {
      t += 200
      w.add(t, 30)
      w.congested(t)
    }
    // Очередь держится: 90 мс сверх основы 30.
    for (let i = 0; i < 50; i++) {
      t += 200
      w.add(t, 120)
      w.congested(t)
    }
    expect(w.current(t).queueMs).toBeGreaterThanOrEqual(45)
    expect(w.congested(t)).toBe(true)
    // Отсчёт сбрасывается, когда игра не идёт.
    w.clearHold()
    expect(w.congested(t)).toBe(false)
  })

  it('does not flag constant jitter as congestion', () => {
    const w = new CongestionWatch()
    let t = 0
    // Задержка 30–90 мс вразброс (ретранслятор): медиана выше минимума на 30, но выше 10-го процентиля меньше чем на 45.
    for (let i = 0; i < 300; i++) {
      t += 200
      w.add(t, 30 + ((i * 37) % 61))
      w.congested(t)
    }
    expect(w.congested(t)).toBe(false)
  })

  it('does not take a short outage for congestion, but sees a real queue in 4 s', () => {
    // Обрыв: все пинги потеряны, потом ответы снова идут; потерянные отмечаются на секунду позже.
    for (const gapMs of [1500, 3000, 4800]) {
      const w = new CongestionWatch()
      const list: [number, number | null][] = []
      for (let t = 0; t <= 25_000; t += 200) list.push(t > 10_000 && t < 10_000 + gapMs ? [t + 1000, null] : [t + 7, 7])
      let hit = false
      for (const [at, rtt] of list.sort((a, b) => a[0] - b[0])) {
        w.add(at, rtt)
        hit ||= w.congested(at, 4000)
      }
      expect(hit).toBe(false)
    }
    const w = new CongestionWatch()
    let t = 0
    for (; t < 10_000; t += 200) w.add(t, 7)
    const start = t
    while (!w.congested(t, 4000) && t < start + 12_000) w.add((t += 200), 150)
    expect(t - start).toBeLessThan(6500)
  })

  it('flags lost pings', () => {
    const w = new CongestionWatch()
    let t = 0
    for (; t < 4000; t += 200) w.add(t, 20)
    for (let i = 0; i < 50; i++) {
      t += 200
      w.add(t, i % 2 ? 20 : null)
      w.congested(t)
    }
    expect(w.current(t).loss).toBeGreaterThanOrEqual(0.25)
    expect(w.congested(t)).toBe(true)
  })

  it('does not take a lost UDP path (all pings lost) for congestion', () => {
    const w = new CongestionWatch()
    let t = 0
    for (; t < 4000; t += 200) w.add(t, 20)
    for (let i = 0; i < 25; i++) {
      t += 200
      w.add(t, null)
      w.congested(t)
    }
    expect(w.congested(t)).toBe(false)
  })
})

describe('memory of the channel to a host', () => {
  it('climbs back carefully after trouble, 15% per connection', () => {
    const now = Date.now()
    expect(startBitrate(18000, undefined, now)).toBe(18000)
    expect(startBitrate(18000, { kbps: 10000, at: now, limited: true }, now)).toBe(11500)
    expect(startBitrate(9000, { kbps: 10000, at: now, limited: true }, now)).toBe(9000)
    // Но не ниже половины сегодняшнего замера: один плохой вечер не держит качество низким неделями.
    expect(startBitrate(18000, { kbps: 3000, at: now, limited: true }, now)).toBe(9000)
    // Без предела (связь не упиралась) или старая запись — решает замер.
    expect(startBitrate(18000, { kbps: 10000, at: now, limited: false }, now)).toBe(18000)
    expect(startBitrate(18000, { kbps: 10000, at: now - 30 * 24 * 3600_000, limited: true }, now)).toBe(18000)
    // Замер не удался: стартуем по памяти.
    expect(startBitrate(undefined, { kbps: 10000, at: now, limited: true }, now)).toBe(11500)
  })

  it('keeps only valid entries in the settings and turns auto quality on once', () => {
    const now = Date.now()
    expect(normalizeNetMemory({ '26.1.2.3': { kbps: 9000, at: now, limited: true }, bad: { kbps: 1, at: now }, '26.1.2.4': { kbps: 9000 } })).toEqual({
      '26.1.2.3': { kbps: 9000, at: now, limited: true }
    })
    const old = normalizeSettings({ schema: 5, nickname: 'A', stream: { autoQuality: false } } as unknown as Settings)
    expect(old.stream.autoQuality).toBe(true)
    expect(old.stream.priority).toBe('auto')
    // Кто выбрал качество сам (например, «Экономно» для слабого канала), автоподбор не получает.
    expect(normalizeSettings({ schema: 5, nickname: 'A', stream: { autoQuality: false, bitrateKbps: 6000, resolution: '720', fps: 60 } } as unknown as Settings).stream.autoQuality).toBe(false)
    expect(
      normalizeSettings({ schema: 5, nickname: 'A', stream: { autoQuality: false }, hostQuality: { '26.1.2.3': { resolution: '720', fps: 60, bitrateKbps: 6000 } } } as unknown as Settings).stream.autoQuality
    ).toBe(false)
    // Выключенный после обновления автоподбор остаётся выключенным.
    expect(normalizeSettings({ ...old, stream: { ...old.stream, autoQuality: false } }).stream.autoQuality).toBe(false)
  })

  it('lowers by a given step', () => {
    expect(lowerProfile({ resolution: 'auto', fps: 60, bitrateKbps: 20000 }, { resolution: 'auto', fps: 60 }, 0.75)?.bitrateKbps).toBe(15000)
    expect(lowerProfile({ resolution: 'auto', fps: 60, bitrateKbps: 20000 }, { resolution: 'auto', fps: 60 })?.bitrateKbps).toBe(14000)
  })
})

describe('codec choice', () => {
  const nv = { vendor: 'nvenc' as const, hevc: true, av1: true }
  const all = { h264: true, hevc: true, av1: true }
  it('picks HEVC when both sides decode it, AV1 only when the player chose quality', () => {
    expect(chooseCodec({ setting: 'auto', host: nv, client: all, constrained: false, priority: 'balanced', yuv444: false })).toBe('HEVC')
    // На слабом канале AV1 через Radmin не проверен: по умолчанию HEVC.
    expect(chooseCodec({ setting: 'auto', host: nv, client: all, constrained: true, priority: 'balanced', yuv444: false })).toBe('HEVC')
    expect(chooseCodec({ setting: 'auto', host: nv, client: all, constrained: false, priority: 'quality', yuv444: false })).toBe('AV1')
    // Игрок без аппаратного AV1 — HEVC; без HEVC — решает Moonlight.
    expect(chooseCodec({ setting: 'auto', host: nv, client: { ...all, av1: false }, constrained: true, priority: 'quality', yuv444: false })).toBe('HEVC')
    expect(chooseCodec({ setting: 'auto', host: nv, client: { h264: true, hevc: false, av1: false }, constrained: true, priority: 'balanced', yuv444: false })).toBe('auto')
    // Хост без AV1 (RTX 30 и старше).
    expect(chooseCodec({ setting: 'auto', host: { ...nv, av1: false }, client: all, constrained: true, priority: 'quality', yuv444: false })).toBe('HEVC')
  })

  it('leaves the choice to the player or Moonlight when it should', () => {
    expect(chooseCodec({ setting: 'H.264', host: nv, client: all, constrained: true, priority: 'quality', yuv444: false })).toBe('H.264')
    expect(chooseCodec({ setting: 'auto', host: undefined, client: all, constrained: true, priority: 'quality', yuv444: false })).toBe('auto')
    expect(chooseCodec({ setting: 'auto', host: nv, client: undefined, constrained: true, priority: 'quality', yuv444: false })).toBe('auto')
    expect(chooseCodec({ setting: 'auto', host: nv, client: all, constrained: true, priority: 'quality', yuv444: true })).toBe('auto')
    // Кодирование процессором: H.264 быстрее.
    expect(chooseCodec({ setting: 'auto', host: { vendor: 'software', hevc: true, av1: false }, client: all, constrained: false, priority: 'balanced', yuv444: false })).toBe('H.264')
    expect(naturalBitrate(1920, 1080, 60)).toBe(20000)
  })
})

describe('probe step repeat on random loss', () => {
  /** Чистый канал 200 Мбит/с; lossAt — на какой по счёту ступени (с 0) потерять долю пакетов без очереди. */
  async function measure(o: { lossAt?: number[]; loss?: number; policerKbps?: number }) {
    const store = new Map<number, ProbeSample[]>()
    const asked: { id: number; kbps: number }[] = []
    const pc = { expect: (id: number) => store.set(id, []), samples: (id: number) => store.get(id) ?? [] } as unknown as ProbeClient
    const out = await measureChannel(
      pc,
      async (id, kbps, ms) => {
        const n = asked.length
        asked.push({ id, kbps })
        const b = bottleneck(kbps, 200000, { ms: Math.min(ms, 2000) })
        let samples = b.samples
        // Ограничитель скорости: всё выше policerKbps отбрасывается сразу, без очереди.
        if (o.policerKbps && kbps > o.policerKbps) samples = samples.filter((_, i) => i % Math.ceil(kbps / (kbps - o.policerKbps!)) !== 0)
        if (o.lossAt?.includes(n)) samples = samples.filter((_, i) => i % Math.round(1 / (o.loss ?? 0.04)) !== 0)
        store.set(id, samples)
        return { sent: b.sent, kbps }
      },
      probeTarget(20000, 20),
      () => false,
      { retryPauseMs: 0, share: (uneven) => (uneven ? 0.68 : 0.8) }
    )
    return { out: out!, asked }
  }

  it('repeats a step that failed on losses alone and goes on (wire: one burst of losses at 9.6 Mbit/s)', async () => {
    const { out, asked } = await measure({ lossAt: [1], loss: 0.04 })
    expect(asked[1].kbps).toBe(asked[2].kbps)
    expect(new Set(asked.map((a) => a.id)).size).toBe(asked.length)
    expect(out.saturated).toBe(false)
    expect(out.capacityKbps).toBe(39322)
    expect(out.confirmed).toBe(true)
    expect(out.repeatedKbps).toBe(9600)
  })

  it('a rate policer that drops without a queue fails the repeat too', async () => {
    const { out, asked } = await measure({ policerKbps: 8000 })
    expect(asked[1].kbps).toBe(asked[2].kbps)
    expect(out.saturated).toBe(true)
    expect(out.capacityKbps).toBeLessThan(9600)
  })

  it('repeats only once per measurement', async () => {
    const { out, asked } = await measure({ lossAt: [1, 3], loss: 0.05 })
    const rates = asked.filter((a) => a.id < 32).map((a) => a.kbps)
    expect(rates.length).toBe(new Set(rates).size + 1)
    // Вторая пачка потерь — не предел канала: ступени идут дальше, но запас под видео больше.
    expect(out).toMatchObject({ saturated: false, capacityKbps: 39322, randomLoss: true, uneven: true, confirmed: true })
  })

  it('bad Wi-Fi: losses on both tries of a step do not stop the measurement at 8 Mbit/s', async () => {
    const { out } = await measure({ lossAt: [1, 2], loss: 0.05 })
    expect(out.capacityKbps).toBe(39322)
    expect(out.uneven).toBe(true)
  })

  it('a policer just below a step looks like random losses there, but the next step shows it', async () => {
    const { out } = await measure({ policerKbps: 23_000 })
    expect(out.saturated).toBe(true)
    expect(out.capacityKbps).toBeGreaterThan(20_000)
    expect(out.capacityKbps).toBeLessThan(24_000)
    // Потери у самого предела — не признак неровного канала: лишнего запаса не нужно (Radmin по кабелю, 39 Мбит/с).
    expect(out.randomLoss).toBeUndefined()
    expect(out.uneven).toBe(false)
  })
})
