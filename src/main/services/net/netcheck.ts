import { execFile } from 'node:child_process'
import type { ChannelFinding, PingStats } from '@shared/types'
import type { Samples } from './channel'

/**
 * Проверки ПК игрока из сетевой проверки DriveUP: пинг своего роутера (шлюза), программы, которые перехватывают
 * трафик, интернет через VPN, энергосбережение Wi-Fi и Ethernet, обрывы связи за неделю.
 * Всё без прав администратора, одним запуском PowerShell (около секунды).
 */

const PS = (): string => `${process.env.SystemRoot ?? 'C:\\Windows'}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`

/** Шлюз физического адаптера: маршрут по умолчанию с наименьшей метрикой среди настоящих (не виртуальных) адаптеров. */
const GATEWAY_PS = String.raw`
function Get-StreamlyGateway {
  $best = $null
  foreach ($r in @(Get-NetRoute -AddressFamily IPv4 -DestinationPrefix '0.0.0.0/0' -ErrorAction SilentlyContinue)) {
    $ad = Get-NetAdapter -InterfaceIndex $r.ifIndex -ErrorAction SilentlyContinue
    if (-not $ad -or -not $ad.HardwareInterface -or $ad.Status -ne 'Up') { continue }
    if ($r.NextHop -notmatch '^\d{1,3}(\.\d{1,3}){3}$' -or $r.NextHop -eq '0.0.0.0') { continue }
    $ifm = (Get-NetIPInterface -InterfaceIndex $r.ifIndex -AddressFamily IPv4 -ErrorAction SilentlyContinue).InterfaceMetric
    $m = $r.RouteMetric + $ifm
    if (-not $best -or $m -lt $best.m) { $best = @{ m = $m; gw = $r.NextHop; ad = $ad } }
  }
  return $best
}
`

/** Пинги шлюза: строка «g <адрес> <1 — Wi-Fi>», затем по строке на пинг («p 3» или «p x»). */
export function gatewayPingScript(count: number, intervalMs: number, timeoutMs = 900): string {
  const n = Math.max(1, Math.min(2000, Math.floor(count)))
  const iv = Math.max(50, Math.min(5000, Math.floor(intervalMs)))
  return `$ErrorActionPreference = 'SilentlyContinue'
${GATEWAY_PS}
$g = Get-StreamlyGateway
if (-not $g) { [Console]::Out.WriteLine('g none'); exit 0 }
$wifi = if ($g.ad.PhysicalMediaType -match '802\\.11') { 1 } else { 0 }
[Console]::Out.WriteLine('g ' + $g.gw + ' ' + $wifi)
$p = New-Object System.Net.NetworkInformation.Ping
$sw = [Diagnostics.Stopwatch]::StartNew()
for ($i = 0; $i -lt ${n}; $i++) {
  $r = $null
  try { $r = $p.Send($g.gw, ${Math.max(50, Math.min(5000, Math.floor(timeoutMs)))}) } catch {}
  if ($r -and $r.Status -eq 'Success') { [Console]::Out.WriteLine('p ' + $r.RoundtripTime) } else { [Console]::Out.WriteLine('p x') }
  $w = ($i + 1) * ${iv} - $sw.ElapsedMilliseconds
  if ($w -gt 0) { Start-Sleep -Milliseconds $w }
}
`
}

/** Процессы-перехватчики (имена в нижнем регистре, без .exe). */
const DPI = ['winws', 'winws2', 'goodbyedpi', 'byedpi', 'ciadpi', 'zapret', 'tubedpi', 'spoofdpi', 'nodpi', 'greentunnel', 'powertunnel', 'dpitunnel']
const BOOSTERS = [
  'smartbytenetworkservice',
  'smartbyte',
  'killernetworkservice',
  'killeranalyticsservice',
  'kndbwm',
  'cfosspeed',
  'gamefirst',
  'gamefirstvi',
  'nlsvc',
  'nlclientapp',
  'exitlag',
  'wtfast',
  'noping',
  'lagofast'
]

/** Сведения о ПК: JSON одной строкой. */
export const NETINFO_SCRIPT = String.raw`
$ErrorActionPreference = 'SilentlyContinue'
${GATEWAY_PS}
$o = [ordered]@{}
$g = Get-StreamlyGateway
if ($g) {
  $o.gateway = $g.gw
  $o.adapter = $g.ad.InterfaceDescription
  $o.wifi = [bool]($g.ad.PhysicalMediaType -match '802\.11')
}
# Через какой адаптер реально идёт интернет: если не через физический — весь трафик в VPN.
$used = Find-NetRoute -RemoteIPAddress '77.88.8.8' | Where-Object { $_.CimClass.CimClassName -eq 'MSFT_NetRoute' } | Select-Object -First 1
if ($used) {
  $ua = Get-NetAdapter -InterfaceIndex $used.ifIndex -IncludeHidden
  if ($ua -and -not $ua.HardwareInterface) { $o.vpnDefault = if ($ua.InterfaceDescription) { $ua.InterfaceDescription } else { $ua.Name } }
}
$o.drivers = @(Get-CimInstance Win32_SystemDriver -Filter "State='Running'" | Where-Object { $_.Name -match 'divert' -or $_.PathName -match 'windivert' } | ForEach-Object { $_.Name })
$o.procs = @(Get-Process | ForEach-Object { $_.ProcessName.ToLower() } | Sort-Object -Unique | Where-Object { $_ -match '^(${[...DPI, ...BOOSTERS].join('|')})$' })
if ($g -and $o.wifi) {
  $q = (powercfg /q SCHEME_CURRENT 19cbb8fa-5279-450e-9fac-8a3d5fedd0c1 12bbebe6-58d6-4636-95bb-3217ef867c1a) -join "\n"
  $hex = [regex]::Matches($q, '0x([0-9a-fA-F]{8})')
  if ($hex.Count -ge 1) { $o.wifiPowerAc = [Convert]::ToInt32($hex[0].Groups[1].Value, 16) }
}
if ($g -and -not $o.wifi) {
  $o.eee = @(Get-NetAdapterAdvancedProperty -Name $g.ad.Name | Where-Object {
    $_.RegistryKeyword -match '^(\*EEE|EEE|AdvancedEEE|EEELinkAdvertisement|EnableGreenEthernet|GreenEthernet|GigaLite|EnableEEE)$' -and ($_.RegistryValue -join '') -notin @('0', '')
  } | ForEach-Object { $_.RegistryKeyword })
}
# Обрывы связи физического адаптера за 7 дней, кроме первых 4 минут после включения или выхода из сна
# и 2 минут перед выключением или сном.
if ($g) {
  $since = (Get-Date).AddDays(-7)
  $guid = $g.ad.InterfaceGuid.Trim('{}').ToLower()
  $ups = @(Get-WinEvent -FilterHashtable @{ LogName = 'System'; ProviderName = 'Microsoft-Windows-Kernel-General'; Id = 12; StartTime = $since }) +
    @(Get-WinEvent -FilterHashtable @{ LogName = 'System'; ProviderName = 'Microsoft-Windows-Power-Troubleshooter'; Id = 1; StartTime = $since }) | ForEach-Object { $_.TimeCreated }
  $downs = @(Get-WinEvent -FilterHashtable @{ LogName = 'System'; ProviderName = 'Microsoft-Windows-Kernel-Power'; Id = 42; StartTime = $since }) +
    @(Get-WinEvent -FilterHashtable @{ LogName = 'System'; ProviderName = 'Microsoft-Windows-Kernel-General'; Id = 13; StartTime = $since }) +
    @(Get-WinEvent -FilterHashtable @{ LogName = 'System'; ProviderName = 'User32'; Id = 1074; StartTime = $since }) | ForEach-Object { $_.TimeCreated }
  $drops = 0
  foreach ($e in @(Get-WinEvent -FilterHashtable @{ LogName = 'Microsoft-Windows-NetworkProfile/Operational'; Id = 4001; StartTime = $since } -MaxEvents 2000)) {
    if (-not $e.Properties -or $e.Properties.Count -lt 1 -or ([string]$e.Properties[0].Value).ToLower() -ne $guid) { continue }
    $t = $e.TimeCreated
    $boot = $ups | Where-Object { $d = ($t - $_).TotalMinutes; $d -ge -0.5 -and $d -le 4 }
    $sleep = $downs | Where-Object { $d = ($_ - $t).TotalMinutes; $d -ge 0 -and $d -le 2 }
    if (-not $boot -and -not $sleep) { $drops++ }
  }
  $o.drops = $drops
}
[Console]::Out.WriteLine(($o | ConvertTo-Json -Compress -Depth 3))
`

export interface NetInfo {
  gateway?: string
  adapter?: string
  wifi?: boolean
  vpnDefault?: string
  drivers: string[]
  procs: string[]
  /** Энергосбережение Wi-Fi от сети: 0 — макс. производительность … 3 — макс. экономия. */
  wifiPowerAc?: number
  eee: string[]
  drops?: number
}

const strings = (v: unknown): string[] => (Array.isArray(v) ? v : typeof v === 'string' ? [v] : []).filter((x): x is string => typeof x === 'string').slice(0, 20)

export function parseNetInfo(stdout: string): NetInfo | undefined {
  const line = stdout
    .split(/\r?\n/)
    .map((l) => l.trim())
    .reverse()
    .find((l) => l.startsWith('{'))
  if (!line) return undefined
  let j: Record<string, unknown>
  try {
    j = JSON.parse(line) as Record<string, unknown>
  } catch {
    return undefined
  }
  const str = (v: unknown): string | undefined => (typeof v === 'string' && v.length > 0 && v.length < 200 ? v : undefined)
  const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined)
  return {
    gateway: str(j.gateway),
    adapter: str(j.adapter),
    wifi: typeof j.wifi === 'boolean' ? j.wifi : undefined,
    vpnDefault: str(j.vpnDefault),
    drivers: strings(j.drivers),
    procs: strings(j.procs),
    wifiPowerAc: num(j.wifiPowerAc),
    eee: strings(j.eee),
    drops: num(j.drops)
  }
}

export interface GatewayPing {
  gateway?: string
  wifi?: boolean
  samples: Samples
}

export function parseGatewayPing(stdout: string, count: number): GatewayPing {
  const out: GatewayPing = { samples: [] }
  for (const raw of stdout.split(/\r?\n/)) {
    const l = raw.trim()
    const g = /^g (\d{1,3}(?:\.\d{1,3}){3}) ([01])$/.exec(l)
    if (g) {
      out.gateway = g[1]
      out.wifi = g[2] === '1'
      continue
    }
    const p = /^p (\d+|x)$/.exec(l)
    if (p && out.samples.length < count) out.samples.push(p[1] === 'x' ? null : Number(p[1]))
  }
  return out
}

/** Что нашлось у игрока: список для окна проверки. */
export function netFindings(info: NetInfo | undefined, extra: { scanPeriodSec?: number } = {}): ChannelFinding[] {
  const out: ChannelFinding[] = []
  if (!info) return out
  const dpi = info.procs.filter((p) => DPI.includes(p))
  const boosters = info.procs.filter((p) => BOOSTERS.includes(p))
  if (dpi.length || info.drivers.length) out.push({ id: 'dpi', value: [...dpi, ...info.drivers].join(', ') })
  if (boosters.length) out.push({ id: 'booster', value: boosters.join(', ') })
  if (info.vpnDefault) out.push({ id: 'vpnDefault', value: info.vpnDefault })
  if (info.wifi && info.wifiPowerAc !== undefined && info.wifiPowerAc > 0) out.push({ id: 'wifiPower', value: String(info.wifiPowerAc), fix: 'wifiPower' })
  if (!info.wifi && info.eee.length) out.push({ id: 'eee', value: info.eee.join(', ') })
  if (info.drops !== undefined && info.drops >= 3) out.push({ id: 'drops', value: String(info.drops) })
  if (extra.scanPeriodSec) out.push({ id: 'wifiScan', value: String(extra.scanPeriodSec) })
  return out
}

/**
 * Скачет уже до роутера. Пороги — как в DriveUP (Wi-Fi / кабель): потери от 3%, «обычно до» выше 60/15 мс
 * или хотя бы 3 ответа медленнее max(3 × медиана, медиана + 25 мс).
 */
export function gatewayBad(s: PingStats | undefined, samples: Samples | undefined, wifi: boolean): boolean {
  if (!s || !s.sent || s.lost === s.sent) return false
  if (s.lost / s.sent >= 0.03) return true
  if (s.p95Ms > (wifi ? 60 : 15)) return true
  const limit = Math.max(3 * s.medianMs, s.medianMs + 25)
  return (samples ?? []).filter((x) => x !== null && x > limit).length >= 3
}

/**
 * Редкие потери до роутера: по частым пингам (каждые 50 мс), раз в сколько секунд пропадает связь. Четыре пинга в секунду
 * их почти не видят (меньше 1%), а в игре каждая — испорченный кадр: на офисном Wi-Fi ноутбука 12 потерь из 1325 давали
 * рывок раз в 3 с при пинге 1 мс и сигнале 80%. Подряд идущие потери — один эпизод. Реже раза в 6 с — норма для Wi-Fi.
 * Больше 10% — не связь, а роутер, который ограничивает ответы на пинг (настоящие потери такой силы видит gatewayBad).
 */
export function lossPeriod(samples: Samples, seconds: number): number | undefined {
  const lost = samples.filter((x) => x === null).length
  if (samples.length < 100 || lost / samples.length > 0.1) return undefined
  const episodes = samples.filter((x, i) => x === null && (i === 0 || samples[i - 1] !== null)).length
  return episodes >= Math.max(4, seconds / 6) ? Math.max(1, Math.round(seconds / episodes)) : undefined
}

/**
 * Фоновый поиск сетей Wi-Fi: скачки до роутера через ровные промежутки (разброс меньше 20%).
 * Скачки ближе 1,5 с друг к другу — один эпизод. Нужны хотя бы 3 эпизода. Возвращает период в секундах.
 */
export function wifiScanPeriod(samples: Samples, intervalMs: number): number | undefined {
  const ok = samples.filter((x): x is number => x !== null).sort((a, b) => a - b)
  if (ok.length < 20) return undefined
  const median = ok[Math.floor(ok.length / 2)]
  const limit = Math.max(3 * median, median + 25)
  const events: number[] = []
  samples.forEach((x, i) => {
    if (x === null || x <= limit) return
    const t = i * intervalMs
    if (events.length && t - events[events.length - 1] < 1500) return
    events.push(t)
  })
  if (events.length < 3) return undefined
  const gaps = events.slice(1).map((t, i) => t - events[i])
  const mean = gaps.reduce((a, b) => a + b, 0) / gaps.length
  if (mean < 3000) return undefined
  const sd = Math.sqrt(gaps.reduce((a, b) => a + (b - mean) ** 2, 0) / gaps.length)
  return sd / mean < 0.2 ? Math.round(mean / 1000) : undefined
}

function runPs(script: string, timeoutMs: number): Promise<string> {
  return new Promise((resolve) => {
    execFile(
      PS(),
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
      { windowsHide: true, timeout: timeoutMs, encoding: 'utf8', maxBuffer: 1 << 20 },
      (_err, stdout) => resolve(String(stdout ?? ''))
    )
  })
}

export async function netInfo(): Promise<NetInfo | undefined> {
  if (process.platform !== 'win32') return undefined
  return parseNetInfo(await runPs(NETINFO_SCRIPT, 25_000))
}

export async function pingGateway(count: number, intervalMs: number, timeoutMs?: number): Promise<GatewayPing> {
  if (process.platform !== 'win32') return { samples: [] }
  return parseGatewayPing(await runPs(gatewayPingScript(count, intervalMs, timeoutMs), count * intervalMs + 15_000), count)
}

/** Энергосбережение Wi-Fi от сети — «Максимальная производительность». Права администратора не нужны. */
export async function fixWifiPower(): Promise<boolean> {
  if (process.platform !== 'win32') return false
  const out = await runPs(
    String.raw`
$ErrorActionPreference = 'Stop'
try {
  powercfg /setacvalueindex SCHEME_CURRENT 19cbb8fa-5279-450e-9fac-8a3d5fedd0c1 12bbebe6-58d6-4636-95bb-3217ef867c1a 0
  powercfg /setactive SCHEME_CURRENT
  $q = (powercfg /q SCHEME_CURRENT 19cbb8fa-5279-450e-9fac-8a3d5fedd0c1 12bbebe6-58d6-4636-95bb-3217ef867c1a) -join "\n"
  $hex = [regex]::Matches($q, '0x([0-9a-fA-F]{8})')
  if ($hex.Count -ge 1 -and [Convert]::ToInt32($hex[0].Groups[1].Value, 16) -eq 0) { 'ok' } else { 'fail' }
} catch { 'fail' }
`,
    15_000
  )
  return /\bok\b/.test(out)
}
