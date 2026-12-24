import { describe, expect, it } from 'vitest'
import { CLIENT_TUNING, clientMode, HOST_TUNING, hostEncoder, hostFec, STREAM_MODES } from '@shared/modes'
import { bitrateForCapacity, chooseCodec, wireKbps } from '@shared/netprobe'
import { parseHostMessage } from '@shared/protocol'
import { normalizeSettings } from '../src/main/settings'
import { DEFAULT_SETTINGS, type Settings } from '@shared/types'

const base = { nickname: 'A', deviceId: '00000000-0000-4000-8000-000000000000' }

describe('stream modes (0.7)', () => {
  it('«Balanced» is exactly the 0.6 behaviour, other modes really change the stream', () => {
    expect(HOST_TUNING.balanced).toMatchObject({ fec: 20, encoder: 'latency', twoPass: 'quarter_res', capFactor: 1 })
    expect(CLIENT_TUNING.balanced).toMatchObject({ share: 0.68, framePacing: false, av1: false, lowerAfterMs: 15_000, raiseAfterMs: 300_000 })
    // Стабильно: вдвое больше защиты, плавность и быстрое снижение.
    expect(HOST_TUNING.stable.fec).toBeGreaterThan(HOST_TUNING.balanced.fec)
    expect(CLIENT_TUNING.stable.lowerAfterMs).toBeLessThan(CLIENT_TUNING.balanced.lowerAfterMs)
    // Отклик: без второго прохода и без выравнивания кадров.
    expect(HOST_TUNING.latency.twoPass).toBe('disabled')
    expect(CLIENT_TUNING.latency.framePacing).toBe(false)
    // Качество: P5, потолок выше, AV1.
    expect(HOST_TUNING.quality).toMatchObject({ encoder: 'quality', capFactor: 1.5 })
    expect(CLIENT_TUNING.quality.av1).toBe(true)
    // Поток «Стабильно» вместе с защитой в сумме не тяжелее «Баланса» (Apollo вычитает FEC из битрейта).
    const total = (m: (typeof STREAM_MODES)[number]): number => wireKbps(20000 * HOST_TUNING[m].capFactor, HOST_TUNING[m].fec)
    expect(total('balanced')).toBeCloseTo(19200)
    expect(total('stable')).toBeLessThan(total('balanced'))
  })

  it('manual host settings override the mode, «auto» follows it', () => {
    const h = { ...DEFAULT_SETTINGS.host }
    expect(hostFec({ ...h, mode: 'stable' })).toBe(40)
    expect(hostFec({ ...h, mode: 'stable', lossProtection: 'low' })).toBe(10)
    // Вручную можно выбрать не меньше, чем даёт любой режим.
    expect(hostFec({ ...h, mode: 'balanced', lossProtection: 'max' })).toBe(Math.max(...STREAM_MODES.map((m) => HOST_TUNING[m].fec)))
    expect(hostEncoder({ ...h, mode: 'quality' })).toBe('quality')
    expect(hostEncoder({ ...h, mode: 'quality', encoderPreset: 'latency' })).toBe('latency')
  })

  it('a player follows the host unless they picked their own mode; an old host means «balanced»', () => {
    expect(clientMode('auto', 'stable')).toBe('stable')
    expect(clientMode('auto', undefined)).toBe('balanced')
    expect(clientMode('quality', 'stable')).toBe('quality')
  })

  it('channel share and codec depend on the mode', () => {
    expect(bitrateForCapacity(30000, 20, 'stable')).toBeLessThan(bitrateForCapacity(30000, 20, 'latency'))
    const nv = { vendor: 'nvenc' as const, hevc: true, av1: true }
    const all = { h264: true, hevc: true, av1: true }
    expect(chooseCodec({ setting: 'auto', host: nv, client: all, constrained: false, priority: 'stable', yuv444: false })).toBe('HEVC')
    expect(chooseCodec({ setting: 'auto', host: nv, client: all, constrained: false, priority: 'quality', yuv444: false })).toBe('AV1')
  })

  it('0.6 settings: defaults become «by mode», explicit choices stay', () => {
    const old = normalizeSettings({ ...base, schema: 6, stream: { priority: 'balanced' }, host: { lossProtection: 'normal', encoderPreset: 'latency' } } as unknown as Settings)
    expect(old.stream.priority).toBe('auto')
    expect(old.host).toMatchObject({ mode: 'balanced', lossProtection: 'auto', encoderPreset: 'auto' })
    const chosen = normalizeSettings({ ...base, schema: 6, stream: { priority: 'quality' }, host: { lossProtection: 'high', encoderPreset: 'quality' } } as unknown as Settings)
    expect(chosen.stream.priority).toBe('quality')
    expect(chosen.host).toMatchObject({ lossProtection: 'high', encoderPreset: 'quality' })
    // Выбор в новой версии сохраняется, мусор — к умолчанию.
    const now = normalizeSettings({ ...base, schema: 7, stream: { priority: 'balanced' }, host: { mode: 'latency', lossProtection: 'normal' } } as unknown as Settings)
    expect(now.stream.priority).toBe('balanced')
    expect(now.host).toMatchObject({ mode: 'latency', lossProtection: 'normal' })
    expect(normalizeSettings({ ...base, host: { mode: 'turbo' } } as unknown as Settings).host.mode).toBe('balanced')
  })

  it('an unknown mode from a newer host is dropped, not a reason to reject the policy', () => {
    const policy = { hostAudio: true, maxBitrateKbps: 20000, hostWidth: 1920, hostHeight: 1080, hostFps: 60 }
    const ok = parseHostMessage(JSON.stringify({ t: 'policyUpdate', policy: { ...policy, mode: 'stable' } }))
    expect(ok && ok.t === 'policyUpdate' && ok.policy.mode).toBe('stable')
    const future = parseHostMessage(JSON.stringify({ t: 'policyUpdate', policy: { ...policy, mode: 'hyper' } }))
    expect(future && future.t === 'policyUpdate' && future.policy.mode).toBeUndefined()
  })
})
