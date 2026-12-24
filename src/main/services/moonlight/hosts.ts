import { get } from 'node:http'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

/** Файл настроек портативного Moonlight (QSettings) внутри его папки данных. */
export const MOONLIGHT_INI = join('Moonlight Game Streaming Project', 'Moonlight.ini')

/**
 * Moonlight узнаёт хост по ID, а не по адресу из командной строки: адреса одного ПК он перебирает сам, по порядку —
 * localaddress (откуда хост ответил в прошлый раз), remoteaddress, ipv6address и только потом manualaddress, то есть
 * наш. Если у друзей две сети, Streamly выбирал и мерил Tailscale, а видео шло через Radmin (замер 2026-12-24:
 * намерили 100 Мбит/с, поставили 60, Radmin пропускал 40 — терялось 90% кадров).
 *
 * Поэтому у записи хоста ставим этот адрес первым и единственным. Запись ищем по ID хоста (новой сети в ней ещё нет),
 * а если он неизвестен — по адресу. Меняем только строки с адресами:
 * остальное (ключи, сертификат хоста, список приложений) остаётся байт в байт.
 */
export function pinAddress(ini: string, address: string, uuid?: string): string {
  const FIELD = /^(\d+)\\(local|remote|manual|ipv6)address=(.*?)(\r?)$/
  const lines = ini.split('\n')
  let section = ''
  const inHosts = lines.map((l) => {
    const s = /^\[(.+)\]\r?$/.exec(l)
    if (s) section = s[1]
    return section === 'hosts' || section === 'hostsbackup' ? section : ''
  })
  const entries = new Set<string>()
  lines.forEach((l, i) => {
    if (!inHosts[i]) return
    const u = uuid ? /^(\d+)\\uuid=(.*?)\r?$/.exec(l) : null
    if (u && u[2].toLowerCase() === uuid!.toLowerCase()) entries.add(`${inHosts[i]}/${u[1]}`)
    const f = uuid ? null : FIELD.exec(l)
    if (f && f[3] === address) entries.add(`${inHosts[i]}/${f[1]}`)
  })
  if (!entries.size) return ini
  return lines
    .map((l, i) => {
      const f = inHosts[i] && FIELD.exec(l)
      if (!f || !entries.has(`${inHosts[i]}/${f[1]}`)) return l
      return `${f[1]}\\${f[2]}address=${f[2] === 'local' || f[2] === 'manual' ? address : ''}${f[4]}`
    })
    .join('\n')
}

/**
 * Выключить собственный поиск хостов Moonlight (mDNS): он видит тот же ПК через Radmin (там общая локальная сеть) и уже
 * после запуска подменяет адрес найденным. Streamly всегда подключается по точному адресу, поиск ему не нужен.
 */
export function disableMdns(ini: string): string {
  const nl = !ini || ini.includes('\r\n') ? '\r\n' : '\n'
  const head = /^\[General\](\r?\n|$)/m.exec(ini)
  if (!head) return `[General]${nl}mdns=false${nl}${ini ? nl + ini : ''}`
  const start = head.index + head[0].length
  const next = ini.slice(start).search(/^\[/m)
  const end = next < 0 ? ini.length : start + next
  const body = ini.slice(start, end)
  if (/^mdns=false\r?$/m.test(body)) return ini
  const rest = body.replace(/^mdns=.*(\r?\n|$)/m, '')
  return `${ini.slice(0, head.index)}[General]${nl}mdns=false${nl}${rest}${ini.slice(end)}`
}

/** Поставить адрес первым в файле Moonlight и выключить его поиск. Сбой не мешает запуску: Moonlight выберет адрес сам, как раньше. */
export function pinHostAddress(dataDir: string, address: string, uuid?: string): boolean {
  const file = join(dataDir, MOONLIGHT_INI)
  try {
    // latin1 сохраняет байты как есть: в файле ключи и имена в кодировке Qt.
    const before = existsSync(file) ? readFileSync(file, 'latin1') : ''
    const after = disableMdns(pinAddress(before, address, uuid))
    if (after === before) return false
    mkdirSync(dirname(file), { recursive: true })
    const tmp = `${file}.streamly`
    writeFileSync(tmp, after, 'latin1')
    renameSync(tmp, file)
    return true
  } catch {
    return false
  }
}

/** ID хоста, под которым его знает Moonlight: /serverinfo у Apollo без авторизации. Не ответил — undefined. */
export function hostUuid(address: string, port = 47989, timeoutMs = 1500): Promise<string | undefined> {
  return new Promise((resolve) => {
    const req = get({ host: address, port, path: '/serverinfo', timeout: timeoutMs, agent: false }, (res) => {
      let body = ''
      res.setEncoding('utf8')
      res.on('data', (c: string) => {
        body += c
        // Не ждём конца ответа: на плохой связи он может оборваться, а ID уже пришёл.
        const id = /<uniqueid>([0-9A-Fa-f-]{8,64})<\/uniqueid>/.exec(body)?.[1]
        if (id) resolve(id)
        if (id || body.length > 65_536) req.destroy()
      })
      res.on('close', () => resolve(undefined))
    })
    req.on('timeout', () => req.destroy())
    req.on('error', () => resolve(undefined))
    // timeout сокета считает простой, а не всё время ответа.
    setTimeout(() => req.destroy(), timeoutMs + 500).unref()
  })
}
