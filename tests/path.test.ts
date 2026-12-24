import { describe, expect, it } from 'vitest'
import { bestPath, PATH_WAIT_MS, settlePath } from '../src/main/services/net/path'
import { DiscoveryResponder, probeHosts, type ProbeResult } from '../src/main/services/net/discovery'
import { bitrateForCapacity, wireKbps } from '@shared/netprobe'
import { DISCOVERY_REPLY } from '@shared/protocol'
import { CLIENT_TUNING, HOST_TUNING, STREAM_MODES } from '@shared/modes'

const run = (states: (boolean | undefined | null)[], maxMs = PATH_WAIT_MS, cancelled?: () => boolean) => {
  let t = 0
  let i = 0
  return settlePath(async () => states[Math.min(i++, states.length - 1)], { maxMs, cancelled, now: () => t, sleep: async (ms) => void (t += ms) }).then((r) => ({ ...r, polls: i }))
}

describe('waiting for the direct path before the probe', () => {
  it('starts at once when the path is already direct', async () => {
    expect(await run([true])).toEqual({ direct: true, waitedMs: 0, polls: 1 })
  })
  it('waits while the tunnel is idle or relayed, then goes on as soon as it is direct', async () => {
    expect(await run([undefined, false, false, true])).toMatchObject({ direct: true, waitedMs: 2100 })
  })
  it('gives up in time when only the relay works', async () => {
    const r = await run([false])
    expect(r.direct).toBe(false)
    expect(r.waitedMs).toBeLessThanOrEqual(PATH_WAIT_MS)
  })
  it('does not wait for a VPN program that does not answer, nor after a cancel', async () => {
    expect((await run([null])).polls).toBe(1)
    expect((await run([false], PATH_WAIT_MS, () => true)).polls).toBe(1)
  })
})

describe('bitrate and FEC as Apollo counts them', () => {
  it('the whole stream (video with FEC) stays within the share of the channel', () => {
    for (const m of STREAM_MODES)
      for (const fec of [10, 20, 30, 40]) {
        const b = bitrateForCapacity(40_000, fec, m)
        expect(wireKbps(b, fec)).toBeLessThanOrEqual(40_000 * CLIENT_TUNING[m].share)
        expect(wireKbps(b, fec)).toBeGreaterThan(40_000 * CLIENT_TUNING[m].share - 501)
      }
  })
  it('«stable» still gives the encoder a usable bitrate', () => {
    expect(20_000 * HOST_TUNING.stable.capFactor * (1 - HOST_TUNING.stable.fec / 100)).toBeGreaterThanOrEqual(12_000)
  })
})

describe('choosing the network to one host', () => {
  const nb = { address: '100.92.1.1', kind: 'netbird' as const }
  const ts = { address: '100.66.1.1', kind: 'tailscale' as const }
  const rd = { address: '26.1.1.1', kind: 'radmin' as const }
  it('takes the fastest network: Radmin through a relay loses to a direct Tailscale', () => {
    expect(bestPath([{ ...rd, rttMs: 113 }, { ...ts, rttMs: 7 }])?.address).toBe(ts.address)
    expect(bestPath([{ ...nb, rttMs: 90 }, { ...rd, rttMs: 30 }, { ...ts, rttMs: 85 }])?.address).toBe(rd.address)
  })
  it('keeps the usual order while the difference is small, so the choice does not jump', () => {
    expect(bestPath([{ ...ts, rttMs: 7 }, { ...rd, rttMs: 12 }, { ...nb, rttMs: 16 }])?.address).toBe(rd.address)
    // Radmin — основная сеть: небольшая разница в задержке её не меняет.
    expect(bestPath([{ ...ts, rttMs: 3 }, { ...rd, rttMs: 9 }])?.address).toBe(rd.address)
  })
  it('the network chosen by the user wins even if it is slower', () => {
    expect(bestPath([{ ...rd, rttMs: 113 }, { ...ts, rttMs: 7 }], 'radmin')?.address).toBe(rd.address)
  })
  it('without measurements works as before', () => {
    expect(bestPath([ts, nb, rd])?.address).toBe(rd.address)
    expect(bestPath([])).toBeUndefined()
    expect(bestPath([rd, { ...ts, rttMs: 200 }])?.address).toBe(ts.address)
  })
  it('a late answer to the first packet is not taken for a quick answer to the second', async () => {
    // Туннель просыпается: на первый пакет ответ через 750 мс (после второй отправки), на второй ответа нет.
    const { createSocket } = await import('node:dgram')
    const s = createSocket('udp4')
    const reply = Buffer.from(JSON.stringify({ magic: DISCOVERY_REPLY, port: 47900, hostName: 'x', slotsUsed: 0, maxSlots: 4, version: '0.7.2' }))
    let n = 0
    s.on('message', (_m, r) => void (n++ === 0 && setTimeout(() => s.send(reply, r.port, r.address), 750)))
    await new Promise<void>((r) => s.bind(0, '127.0.0.1', r))
    const found: ProbeResult[] = []
    await probeHosts({ links: [], targets: ['127.0.0.1'], port: s.address().port, windowMs: 1100, onFound: (r) => found.push(r) })
    s.close()
    expect(n).toBe(2)
    expect(found).toHaveLength(1)
    expect(found[0].rttMs).toBeGreaterThan(700)
  })
  it('discovery reports the delay of the answer', async () => {
    const host = new DiscoveryResponder(() => ({ hostName: 'x', slotsUsed: 0, maxSlots: 4, version: '0.7.2' }) as never, 0)
    await host.start()
    const found: ProbeResult[] = []
    await probeHosts({ links: [], targets: ['127.0.0.1'], port: host.boundPort, windowMs: 700, onFound: (r) => found.push(r) })
    host.stop()
    expect(found[0]?.address).toBe('127.0.0.1')
    expect(found.at(-1)!.rttMs).toBeLessThan(100)
  })
})
