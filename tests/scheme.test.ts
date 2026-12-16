import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS, type StreamPolicy } from '@shared/types'
import { buildStreamArgs, pickBitrate, pickResolution } from '../src/main/services/moonlight/runner'
import { diagnoseHost, type PortState } from '../src/main/services/net/diagnose'
import type { NetStatus } from '@shared/types'

const policy: StreamPolicy = { hostAudio: true, maxBitrateKbps: 15000, hostWidth: 1920, hostHeight: 1080, hostFps: 60 }
const arg = (args: string[], flag: string): string | undefined => {
  const i = args.indexOf(flag)
  return i >= 0 ? args[i + 1] : undefined
}

describe('stream policy from the host', () => {
  it('never streams above the host monitor', () => {
    expect(pickResolution({ width: 2560, height: 1440 }, policy)).toEqual([1920, 1080])
    expect(pickResolution({ width: 1280, height: 720 }, policy)).toEqual([1280, 720])
    expect(pickResolution(undefined, policy)).toEqual([1920, 1080])
    expect(pickResolution({ width: 2560, height: 1440 })).toEqual([2560, 1440])
  })

  it('keeps bitrate under the host cap', () => {
    const s = { ...DEFAULT_SETTINGS.stream }
    expect(pickBitrate({ ...s, bitrateKbps: 40000 }, [1920, 1080], 60, policy)).toBe(15000)
    expect(pickBitrate({ ...s, bitrateKbps: 8000 }, [1920, 1080], 60, policy)).toBe(8000)
    // «Авто» у клиента: оценка как у Moonlight, но не выше потолка
    expect(pickBitrate(s, [1280, 720], 30, policy)).toBeLessThan(15000)
    expect(pickBitrate(s, [3840, 2160], 60, policy)).toBe(15000)
    expect(pickBitrate(s, [1920, 1080], 60)).toBeUndefined()
  })

  it('keeps game audio on the host and caps fps by the host monitor', () => {
    const s = { ...DEFAULT_SETTINGS.stream, fps: 144 }
    const args = buildStreamArgs('26.1.1.1', s, { width: 2560, height: 1440 }, policy)
    expect(args).toContain('--audio-on-host')
    expect(arg(args, '--resolution')).toBe('1920x1080')
    expect(arg(args, '--fps')).toBe('60')
    expect(arg(args, '--bitrate')).toBe('15000')
    expect(buildStreamArgs('26.1.1.1', s, undefined, { ...policy, hostAudio: false })).toContain('--no-audio-on-host')
  })
})

describe('connection test', () => {
  const off = { installed: false, connected: false }
  const net: NetStatus = {
    radmin: { installed: true, connected: true, ip: '26.0.0.2' },
    zerotier: off,
    netbird: off,
    tailscale: off,
    links: [{ kind: 'radmin', ip: '26.0.0.2', prefix: 8, adapterName: 'Radmin VPN' }]
  }
  const run = (ports: Record<number, PortState>, rtt?: number, extra: Partial<Parameters<typeof diagnoseHost>[1]> = {}, address = '26.0.0.5') =>
    diagnoseHost(address, {
      net,
      moonlightAvailable: true,
      ping: async () => rtt,
      probe: async (_h, p) => ports[p] ?? 'timeout',
      ...extra
    })
  const all = (s: PortState): Record<number, PortState> => ({ 47900: s, 47984: s, 47989: s, 48010: s })

  it('everything open', async () => {
    const r = await run(all('open'), 20)
    expect(r.summary).toBe('allGood')
    expect(r.items.every((i) => i.status === 'ok')).toBe(true)
  })

  it('host PC unreachable over Radmin', async () => {
    const r = await run(all('timeout'), undefined)
    expect(r.summary).toBe('noRoute')
    expect(r.items.find((i) => i.id === 'streamly')?.hint).toBe('noRoute')
  })

  it('host is up but not hosting', async () => {
    const r = await run({ 47900: 'refused', 47984: 'refused', 47989: 'refused', 48010: 'refused' }, 15)
    expect(r.summary).toBe('notHosting')
    expect(r.items.find((i) => i.id === 'apollo')?.hint).toBe('apolloNotRunning')
  })

  it('Apollo blocked by the host firewall while ping is blocked too', async () => {
    const r = await run({ 47900: 'open' }, undefined)
    expect(r.summary).toBe('apolloBlocked')
    expect(r.items.find((i) => i.id === 'ping')?.status).toBe('warn')
    expect(r.items.find((i) => i.id === 'apollo')?.hint).toBe('apolloFirewall')
  })

  it('slow relay connection', async () => {
    const r = await run(all('open'), 140)
    expect(r.summary).toBe('slow')
    expect(r.items.find((i) => i.id === 'ping')?.hint).toBe('highLatency')
  })

  it('no Radmin on this PC', async () => {
    const r = await run(all('open'), 10, { net: { radmin: off, zerotier: off, netbird: off, tailscale: off, links: [] } })
    expect(r.summary).toBe('noRadmin')
  })

  it('host over ZeroTier while this PC has no Radmin', async () => {
    const zt: NetStatus = {
      radmin: off,
      zerotier: { installed: true, connected: true, ip: '10.147.17.4' },
      netbird: off,
      tailscale: off,
      links: [{ kind: 'zerotier', ip: '10.147.17.4', prefix: 24, adapterName: 'ZeroTier One [abc]' }]
    }
    const r = await run(all('open'), 20, { net: zt }, '10.147.17.9')
    expect(r.summary).toBe('allGood')
    expect(r.items.find((i) => i.id === 'zerotier')?.status).toBe('ok')
    expect(r.items.some((i) => i.id === 'radmin')).toBe(false)
    // Адрес Radmin, а Radmin нет — только ZeroTier: подсказка про обе сети.
    const r2 = await run(all('timeout'), undefined, { net: zt })
    expect(r2.summary).toBe('noRadmin')
    expect(r2.items.find((i) => i.id === 'radmin')?.hint).toBe('radminOrZt')
  })

  it('NetBird and Tailscale hosts (0.7)', async () => {
    const nb: NetStatus = {
      radmin: off,
      zerotier: off,
      netbird: { installed: true, connected: true, ip: '100.92.1.2' },
      tailscale: off,
      links: [{ kind: 'netbird', ip: '100.92.1.2', prefix: 16, adapterName: 'wt0' }]
    }
    const r = await run(all('open'), 30, { net: nb, peer: { direct: true, online: true } }, '100.92.7.7')
    expect(r.summary).toBe('allGood')
    expect(r.items.find((i) => i.id === 'netbird')?.status).toBe('ok')
    expect(r.items.find((i) => i.id === 'path')?.status).toBe('ok')
    // Через ретранслятор и с большой задержкой: подсказки про ретранслятор, а не про Radmin.
    const relayed = await run(all('open'), 140, { net: nb, peer: { direct: false, online: true } }, '100.92.7.7')
    expect(relayed.items.find((i) => i.id === 'path')).toMatchObject({ status: 'warn', hint: 'relayed' })
    expect(relayed.items.find((i) => i.id === 'ping')?.hint).toBe('highLatencyNet')
    // Адрес Tailscale (100.64/10, но не из подсети NetBird) у игрока без Tailscale.
    const ts = await run(all('timeout'), undefined, { net: nb }, '100.66.250.26')
    expect(ts.summary).toBe('noRadmin')
    expect(ts.items.find((i) => i.id === 'overlay')).toMatchObject({ status: 'fail', hint: 'overlay' })
    // Адрес не из сетей вообще.
    const lan = await run(all('open'), 2, { net: nb }, '192.168.1.5')
    expect(lan.items.find((i) => i.id === 'radminAddress')).toMatchObject({ status: 'warn', hint: 'notInNetwork' })
  })
})

describe('elevated setup script', () => {
  it('fits the Windows command line even with long Cyrillic paths', async () => {
    const { elevatedCommand, minifyPs, MAX_ELEVATED_COMMAND } = await import('../src/main/elevate')
    const { SETUP_SCRIPT } = await import('../src/main/services/apollo/installer')
    const user = 'C:\Users\Очень Длинное Имя Пользователя Windows Для Проверки\AppData\Local\Programs\Streamly'
    const cmd = elevatedCommand(
      SETUP_SCRIPT,
      {
        Installer: `${user}\resources\vendor\apollo\Apollo-setup.exe`,
        ExpectedHash: 'A'.repeat(64),
        Program: `${user}\Streamly.exe`,
        InstallApollo: true,
        Firewall: true,
        StartService: true,
        InstallGamepad: true,
        ServiceControl: true
      },
      `${user}\Temp\streamly-00000000-0000-0000-0000-000000000000.json`
    )
    // Запас: скрипт ещё будет расти.
    expect(cmd.length).toBeLessThan(MAX_ELEVATED_COMMAND * 0.5)
    // Идёт в командную строку открытым текстом: двойная кавычка сломала бы разбор аргументов.
    expect(cmd).not.toContain('"')
    // Без комментариев и отступов, но все команды на месте.
    const min = minifyPs(SETUP_SCRIPT)
    expect(min).not.toMatch(/^\s|^#/m)
    expect(min).toContain('New-NetFirewallRule')
    expect(min.split('\n').length).toBeLessThan(SETUP_SCRIPT.split('\n').length)
  })

  it('sees the Apollo service right in any order sc prints it (no UAC on every host start)', async () => {
    const { hasServiceAce, SERVICE_ACE, SERVICE_ACE_RE, SETUP_SCRIPT } = await import('../src/main/services/apollo/installer')
    // Так sc sdshow выводит запись, которую мы добавили как (A;;RPWPLCLO;;;AU).
    const real = 'D:(A;;CCLCSWRPWPDTLOCRRC;;;SY)(A;;CCDCLCSWRPWPDTLOCRSDRCWDWO;;;BA)(A;;CCLCSWLOCRRC;;;IU)(A;;LCRPWPLO;;;AU)S:(AU;FA;CCDCLCSWRPWPDTLOCRSDRCWDWO;;;WD)'
    expect(hasServiceAce(real)).toBe(true)
    expect(hasServiceAce(`D:${SERVICE_ACE}`)).toBe(true)
    // Без права остановки (WP) или не для AU — нет.
    expect(hasServiceAce('D:(A;;LCRPLO;;;AU)')).toBe(false)
    expect(hasServiceAce('D:(A;;CCLCSWRPWPDTLOCRRC;;;SY)(A;;CCLCSWLOCRRC;;;IU)')).toBe(false)
    // «RP» на стыке двух прав не считается: CR + PW.
    expect(hasServiceAce('D:(A;;CRPWLO;;;AU)')).toBe(false)
    // Скрипт настройки проверяет тем же выражением, а не строкой.
    expect(SETUP_SCRIPT).toContain(`-cnotmatch '${SERVICE_ACE_RE}'`)
  })
})
