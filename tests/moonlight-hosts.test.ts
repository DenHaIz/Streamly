import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { disableMdns, hostUuid, MOONLIGHT_INI, pinAddress, pinHostAddress } from '../src/main/services/moonlight/hosts'

const RADMIN = '26.4.1.2'
const TAILSCALE = '100.66.1.2'
const ini = [
  '[General]',
  'certificate="@ByteArray(-----BEGIN\\n26.4.1.2\\n)"',
  '',
  '[hosts]',
  '1\\hostname=\\x41b',
  '1\\uuid=AAA',
  `1\\localaddress=${RADMIN}`,
  '1\\localport=47989',
  '1\\remoteaddress=1.2.3.4',
  '1\\ipv6address=',
  `1\\manualaddress=${TAILSCALE}`,
  '1\\srvcert=@ByteArray(\xff\xfe)',
  '2\\uuid=BBB',
  '2\\localaddress=26.9.9.9',
  '2\\manualaddress=26.9.9.9',
  'size=2',
  ''
].join('\r\n')

describe('Moonlight streams through the network Streamly chose', () => {
  it('puts the chosen address first and leaves other hosts, keys and line ends alone', () => {
    const out = pinAddress(ini, TAILSCALE)
    expect(out).toContain(`1\\localaddress=${TAILSCALE}\r\n`)
    expect(out).toContain(`1\\manualaddress=${TAILSCALE}\r\n`)
    expect(out).toContain('1\\remoteaddress=\r\n')
    expect(out).toContain('2\\localaddress=26.9.9.9\r\n')
    const rest = (s: string): string[] => s.split('\n').filter((l) => !/address=/.test(l))
    expect(rest(out)).toEqual(rest(ini))
    // И обратно: пользователь выбрал Radmin.
    const seen = ini.replace(`1\\manualaddress=${TAILSCALE}`, `1\\manualaddress=${RADMIN}`)
    expect(pinAddress(seen, RADMIN)).toContain(`1\\localaddress=${RADMIN}\r\n`)
  })
  it('finds the host by its id when the network is new', () => {
    const zt = '10.147.1.2'
    const out = pinAddress(ini, zt, 'aaa')
    expect(out).toContain(`1\\localaddress=${zt}\r\n`)
    expect(out).toContain('2\\localaddress=26.9.9.9\r\n')
    // Адрес теперь у другого ПК: по ID меняем только его запись.
    expect(pinAddress(ini, RADMIN, 'bbb')).toContain(`2\\localaddress=${RADMIN}\r\n`)
    expect(pinAddress(ini, RADMIN, 'ccc')).toBe(ini)
  })
  it('asks the host for its id and does not wait for a silent one', async () => {
    const srv = createServer((req, res) => {
      if (req.url === '/serverinfo') res.end('<root><uniqueid>D19658E0-504E-C207-B311-268414E756BD</uniqueid></root>')
    })
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r))
    const port = (srv.address() as AddressInfo).port
    expect(await hostUuid('127.0.0.1', port)).toBe('D19658E0-504E-C207-B311-268414E756BD')
    await new Promise((r) => srv.close(r))
    // Ответ оборвался после ID.
    const cut = createServer((_req, res) => {
      res.writeHead(200, { 'content-length': '5000' })
      res.write('<root><uniqueid>D19658E0-504E-C207-B311-268414E756BD</uniqueid>', () => setTimeout(() => res.destroy(), 20))
    })
    await new Promise<void>((r) => cut.listen(0, '127.0.0.1', r))
    expect(await hostUuid('127.0.0.1', (cut.address() as AddressInfo).port)).toBe('D19658E0-504E-C207-B311-268414E756BD')
    cut.close()
    expect(await hostUuid('127.0.0.1', port, 300)).toBeUndefined()
    const silent = createServer(() => undefined)
    await new Promise<void>((r) => silent.listen(0, '127.0.0.1', r))
    const t = Date.now()
    expect(await hostUuid('127.0.0.1', (silent.address() as AddressInfo).port, 300)).toBeUndefined()
    expect(Date.now() - t).toBeLessThan(1500)
    silent.closeAllConnections()
    silent.close()
  })
  it('an unknown address changes nothing; repeated call changes nothing', () => {
    expect(pinAddress(ini, '10.0.0.1')).toBe(ini)
    const once = pinAddress(ini, TAILSCALE)
    expect(pinAddress(once, TAILSCALE)).toBe(once)
  })
  it('turns off the search for hosts in Moonlight and touches nothing else', () => {
    const out = disableMdns(ini)
    expect(out.replace('mdns=false\r\n', '')).toBe(ini)
    expect(out.indexOf('mdns=false')).toBeLessThan(out.indexOf('[hosts]'))
    expect(disableMdns(out)).toBe(out)
    expect(disableMdns(out.replace('mdns=false', 'mdns=true'))).toBe(out)
    // Группы General нет: появляется, остальное на месте.
    expect(disableMdns('[hosts]\r\nsize=0\r\n')).toBe('[General]\r\nmdns=false\r\n\r\n[hosts]\r\nsize=0\r\n')
  })
  it('rewrites the file byte for byte except the addresses', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ml-'))
    try {
      // Первый запуск: файла ещё нет — создаём с выключенным поиском.
      const file = join(dir, MOONLIGHT_INI)
      expect(pinHostAddress(dir, TAILSCALE)).toBe(true)
      expect(readFileSync(file, 'latin1')).toBe('[General]\r\nmdns=false\r\n')
      writeFileSync(file, ini, 'latin1')
      expect(pinHostAddress(dir, TAILSCALE)).toBe(true)
      expect(readFileSync(file, 'latin1')).toBe(disableMdns(pinAddress(ini, TAILSCALE)))
      expect(pinHostAddress(dir, TAILSCALE)).toBe(false)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
