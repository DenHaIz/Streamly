// Устойчивость к сбоям Windows: занятые и повреждённые файлы, нерусские символы в путях, вывод команд на разных языках.
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { inviteMessage, inviteParams } from '@shared/invite'
import { isAccelerator, isReserved } from '@shared/hotkeys'
import { DailyLog } from '../src/main/logger'
import { physicalSize } from '../src/main/display'
import { psQuote } from '../src/main/elevate'
import { SettingsService } from '../src/main/settings'
import { JsonFile, storeLog } from '../src/main/store'
import { isDemandStart } from '../src/main/services/apollo/installer'
import { fitResolution } from '../src/main/services/moonlight/runner'
import { parsePing } from '../src/main/services/net/diagnose'

const dirs: string[] = []
const tmp = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'streamly-robust-'))
  dirs.push(d)
  return d
}
afterEach(() => {
  storeLog.write = () => undefined
  vi.useRealTimers()
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

describe('gamepad mappings in the settings', () => {
  const guid = (n: number): string => String(n).padStart(32, '0')
  const map = (n: number, tail = 'a:b0'): string => `${guid(n)},Pad,${tail},`

  it('saves a new mapping, keeps the others and removes one with an empty string', () => {
    const dir = tmp()
    const s = new SettingsService(dir, 'ru')
    s.update({ stream: { padMappings: { [guid(1)]: map(1) } } })
    s.update({ stream: { padMappings: { [guid(2)]: map(2) } } })
    expect(Object.keys(s.get().stream.padMappings).sort()).toEqual([guid(1), guid(2)])
    s.update({ stream: { padMappings: { [guid(1)]: map(1, 'a:b3') } } })
    expect(s.get().stream.padMappings[guid(1)]).toContain('a:b3')
    s.update({ stream: { volume: 40 } })
    expect(Object.keys(s.get().stream.padMappings)).toHaveLength(2)
    s.update({ stream: { padMappings: { [guid(1)]: '' } } })
    expect(Object.keys(new SettingsService(dir, 'ru').get().stream.padMappings)).toEqual([guid(2)])
  })

  it('a full list does not reject the mapping being saved', () => {
    const s = new SettingsService(tmp(), 'ru')
    for (let i = 1; i <= 17; i++) s.update({ stream: { padMappings: { [guid(i)]: map(i) } } })
    expect(s.get().stream.padMappings[guid(17)]).toBe(map(17))
    expect(Object.keys(s.get().stream.padMappings)).toHaveLength(16)
  })
})

describe('settings file', () => {
  const defaults = (): { n: number } => ({ n: 0 })

  it('keeps a copy of a damaged file and starts with defaults', () => {
    const dir = tmp()
    writeFileSync(join(dir, 'a.json'), '{"n": 5')
    const f = new JsonFile(join(dir, 'a.json'), defaults)
    expect(f.get()).toEqual({ n: 0 })
    f.set({ n: 1 })
    expect(JSON.parse(readFileSync(join(dir, 'a.json'), 'utf8'))).toEqual({ n: 1 })
    expect(readdirSync(dir).length).toBeGreaterThan(1)
  })

  it('a save that fails does not throw: the data stays in memory and is written later', () => {
    vi.useFakeTimers()
    const dir = tmp()
    const errors: string[] = []
    storeLog.write = (m) => void errors.push(m)
    // Вместо папки данных — файл: создать в ней ничего нельзя.
    const blocker = join(dir, 'data')
    writeFileSync(blocker, '')
    const f = new JsonFile(join(blocker, 'a.json'), defaults)
    f.set({ n: 7 })
    expect(f.get()).toEqual({ n: 7 })
    expect(errors).toHaveLength(1)
    rmSync(blocker)
    vi.advanceTimersByTime(10_000)
    expect(JSON.parse(readFileSync(join(blocker, 'a.json'), 'utf8'))).toEqual({ n: 7 })
  })
})

describe('Windows commands', () => {
  it('quotes paths with an apostrophe, also a typographic one', () => {
    expect(psQuote("C:\\Users\\O'Brien")).toBe("'C:\\Users\\O''Brien'")
    expect(psQuote('C:\\Users\\O\u2019Brien')).toBe("'C:\\Users\\O\u2019\u2019Brien'")
  })

  it('reads the service start type in any Windows language', () => {
    expect(isDemandStart('        START_TYPE         : 3   DEMAND_START')).toBe(true)
    expect(isDemandStart('        Тип_запуска        : 3   DEMAND_START')).toBe(true)
    expect(isDemandStart('        Тип_запуска        : 2   AUTO_START')).toBe(false)
  })

  it('reads ping times in any Windows language', () => {
    expect(parsePing('Reply from 1.1.1.1: bytes=32 time=12ms TTL=57\r\nReply from 1.1.1.1: bytes=32 time<1ms TTL=57')).toEqual([12, 1])
    // Русская Windows отдаёт cp866: буквы превращаются в мусор, числа и TTL остаются.
    expect(parsePing('\ufffd\ufffd\ufffd\ufffd\ufffd \ufffd\ufffd 1.1.1.1: \ufffd\ufffd\ufffd\ufffd \ufffd\ufffd\ufffd\ufffd=32 \ufffd\ufffd\ufffd\ufffd\ufffd=48\ufffd\ufffd TTL=57')).toEqual([48])
    expect(parsePing('Request timed out.')).toEqual([])
  })
})

describe('screens', () => {
  it('turns the rounded-up size of a scaled monitor back into real pixels', () => {
    // 2560×1600 при 150% Chromium отдаёт как 1707×1067.
    expect(physicalSize({ width: 1707, height: 1067 }, 1.5)).toEqual({ width: 2560, height: 1600 })
    expect(physicalSize({ width: 1536, height: 864 }, 1.25)).toEqual({ width: 1920, height: 1080 })
    expect(physicalSize({ width: 1920, height: 1080 }, 1)).toEqual({ width: 1920, height: 1080 })
  })

  it('a lowered resolution never becomes higher than the monitor', () => {
    expect(fitResolution('1080', { width: 1280, height: 720 })).toBe('auto')
    expect(fitResolution('720', { width: 1920, height: 1080 })).toBe('720')
    expect(fitResolution('auto', { width: 1920, height: 1080 })).toBe('auto')
  })
})

describe('invite text', () => {
  const addresses = [
    { ip: '100.66.1.2', kind: 'netbird' as const },
    { ip: '26.1.2.3', kind: 'radmin' as const },
    { ip: '10.147.1.2', kind: 'zerotier' as const }
  ]

  it('names the network of the main address and lists the others under their own names', () => {
    const p = inviteParams({ hostName: 'ПК', address: '100.66.1.2', addresses } as never, 'streamly://join/x')
    expect(p.net).toBe('NetBird')
    const text = inviteMessage('ru', p)
    expect(text).toContain('NetBird: наша общая сеть')
    expect(text).toContain('Через Radmin VPN — адрес 26.1.2.3')
    expect(text).toContain('Через ZeroTier — адрес 10.147.1.2')
    expect(inviteMessage('en', p)).toContain('Over ZeroTier — address 10.147.1.2')
  })
})

describe('hotkeys and log', () => {
  it('tells a combination taken by Windows from one that lacks a modifier', () => {
    expect(isReserved('Alt+Tab')).toBe(true)
    expect(isAccelerator('Alt+Tab')).toBe(false)
    expect(isReserved('F5')).toBe(false)
    expect(isAccelerator('F5')).toBe(false)
  })

  it('reads only the end of a big log, from a whole line', () => {
    const log = new DailyLog(tmp())
    for (let i = 0; i < 3000; i++) log.write(`строка ${i} ${'x'.repeat(60)}`, true)
    const tail = log.tail(5).split('\n')
    expect(tail).toHaveLength(5)
    expect(tail[4]).toMatch(/^строка 2999 /)
    expect(tail[0]).toMatch(/^строка 2995 /)
  })
})
