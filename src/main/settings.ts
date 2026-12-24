import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { hostname } from 'node:os'
import { join } from 'node:path'
import { sanitizeNickname } from '@shared/protocol'
import { DEFAULT_HOTKEYS, DEFAULT_SETTINGS, SETTINGS_SCHEMA, type DeepPartial, type EncoderCustom, type HotkeySettings, type NetMemoryEntry, type QualityProfile, type Settings } from '@shared/types'
import { migratePreset } from '@shared/quality'
import { isAccelerator } from '@shared/hotkeys'
import { deepMerge, JsonFile, type Cipher } from './store'
import type { InputPerms } from '@shared/perms'

const clampInt = (v: unknown, min: number, max: number, fallback: number): number => {
  const n = Math.round(Number(v))
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback
}
const oneOf = <T extends string>(v: unknown, list: readonly T[], fallback: T): T =>
  list.includes(v as T) ? (v as T) : fallback
export const FPS_OPTIONS = [30, 60, 90, 120, 144, 165, 240]
const bool = (v: unknown, fallback: boolean): boolean => (typeof v === 'boolean' ? v : fallback)

function normalizePerms(p: Partial<InputPerms> | undefined, fb: InputPerms): InputPerms {
  return { keyboard: bool(p?.keyboard, fb.keyboard), mouse: bool(p?.mouse, fb.mouse), gamepad: bool(p?.gamepad, fb.gamepad) }
}

const RESOLUTIONS = ['auto', '720', '1080', '1440', '4K'] as const

/** Качество одного хоста: те же ограничения, что у общих настроек. Неверное — null. */
function normalizeProfile(p: Partial<QualityProfile> | null | undefined): QualityProfile | null {
  if (!p || typeof p !== 'object') return null
  return {
    resolution: oneOf(p.resolution, RESOLUTIONS, 'auto'),
    fps: FPS_OPTIONS.includes(Number(p.fps)) ? Number(p.fps) : 60,
    bitrateKbps: p.bitrateKbps === 0 ? 0 : clampInt(p.bitrateKbps, 500, 150000, 0)
  }
}

function normalizeHostQuality(v: unknown): Record<string, QualityProfile> {
  const out: Record<string, QualityProfile> = {}
  if (!v || typeof v !== 'object' || Array.isArray(v)) return out
  for (const [addr, p] of Object.entries(v as Record<string, unknown>).slice(0, 16)) {
    if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(addr)) continue
    const prof = normalizeProfile(p as Partial<QualityProfile>)
    if (prof) out[addr] = prof
  }
  return out
}

/** Память о канале до хостов: адрес → битрейт; не больше 16 хостов, самые свежие. */
export function normalizeNetMemory(v: unknown): Record<string, NetMemoryEntry> {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return {}
  const list: [string, NetMemoryEntry][] = []
  for (const [addr, e] of Object.entries(v as Record<string, Partial<NetMemoryEntry> | null>)) {
    if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(addr) || !e || typeof e !== 'object') continue
    const at = Number(e.at)
    if (!Number.isFinite(at) || at <= 0) continue
    list.push([addr, { kbps: clampInt(e.kbps, 500, 150000, 2500), at, limited: e.limited === true }])
  }
  return Object.fromEntries(list.sort((a, b) => b[1].at - a[1].at).slice(0, 16))
}

function normalizeEncoder(c: Partial<EncoderCustom> | undefined): EncoderCustom {
  const d = DEFAULT_SETTINGS.host.encoderCustom
  return {
    nvPreset: clampInt(c?.nvPreset, 1, 7, d.nvPreset),
    nvTwoPass: oneOf(c?.nvTwoPass, ['disabled', 'quarter_res', 'full_res'] as const, d.nvTwoPass),
    nvSpatialAq: bool(c?.nvSpatialAq, d.nvSpatialAq),
    amdUsage: oneOf(c?.amdUsage, ['ultralowlatency', 'lowlatency', 'lowlatency_high_quality'] as const, d.amdUsage),
    amdQuality: oneOf(c?.amdQuality, ['speed', 'balanced', 'quality'] as const, d.amdQuality),
    amdRc: oneOf(c?.amdRc, ['vbr_latency', 'cbr', 'vbr_peak'] as const, d.amdRc),
    amdPreanalysis: bool(c?.amdPreanalysis, d.amdPreanalysis),
    amdVbaq: bool(c?.amdVbaq, d.amdVbaq),
    qsvPreset: oneOf(c?.qsvPreset, ['veryfast', 'faster', 'fast', 'medium', 'slow'] as const, d.qsvPreset),
    swPreset: oneOf(c?.swPreset, ['ultrafast', 'superfast', 'veryfast', 'faster', 'fast'] as const, d.swPreset),
    swThreads: clampInt(c?.swThreads, 1, 32, d.swThreads)
  }
}

export { isAccelerator }

function normalizeHotkeys(h: Partial<HotkeySettings> | undefined, v7 = false): HotkeySettings {
  const out = { ...DEFAULT_HOTKEYS }
  for (const k of Object.keys(DEFAULT_HOTKEYS) as (keyof HotkeySettings)[]) {
    if (isAccelerator(h?.[k], k === 'clientLeave')) out[k] = h![k]!
  }
  // Версия 7: меню игрока было на Alt+F2 — неудобно тянуться во время игры. Кто его не менял, получает
  // Alt+Q (если Alt+Q не занят другим действием Streamly).
  if (v7 && out.clientMenu === 'Alt+F2' && !(Object.keys(out) as (keyof HotkeySettings)[]).some((k) => out[k] === DEFAULT_HOTKEYS.clientMenu)) {
    out.clientMenu = DEFAULT_HOTKEYS.clientMenu
  }
  // Одно сочетание на два действия не назначаем: повтор выключается.
  const seen = new Set<string>()
  for (const k of Object.keys(out) as (keyof HotkeySettings)[]) {
    if (!out[k]) continue
    if (seen.has(out[k])) out[k] = ''
    else seen.add(out[k])
  }
  return out
}

export const isDisplayId = (v: unknown): v is string => typeof v === 'string' && /^\{[0-9a-fA-F-]{36}\}$/.test(v)

/** Приводит настройки к допустимым значениям (данные приходят из renderer и с диска). */
/** Раскладки геймпадов: ключ — GUID SDL, значение — строка раскладки SDL с этим же GUID (без переводов строк). */
export function normalizePadMappings(v: unknown): Record<string, string> {
  const out: Record<string, string> = {}
  if (!v || typeof v !== 'object') return out
  for (const [guid, m] of Object.entries(v as Record<string, unknown>)) {
    if (!/^[0-9a-f]{32}$/.test(guid) || typeof m !== 'string' || m.length > 1500 || /[\r\n]/.test(m) || !m.startsWith(`${guid},`)) continue
    out[guid] = m
    if (Object.keys(out).length >= 16) break
  }
  return out
}

const NET_KINDS = ['radmin', 'zerotier', 'netbird', 'tailscale', 'other'] as const

/** Настройки сетей: известные значения, имена адаптеров — короткие строки без управляющих символов. */
export function normalizeNet(v: unknown): Settings['net'] {
  const n = (v && typeof v === 'object' ? v : {}) as Partial<Settings['net']>
  const prefer = n.prefer === 'auto' || (NET_KINDS as readonly string[]).includes(String(n.prefer)) ? (n.prefer as Settings['net']['prefer']) : 'auto'
  const disabled = Array.isArray(n.disabled) ? [...new Set(n.disabled.filter((k) => (NET_KINDS as readonly string[]).includes(String(k))))] : []
  const extraAdapters = Array.isArray(n.extraAdapters)
    ? [...new Set(n.extraAdapters.filter((a): a is string => typeof a === 'string' && a.length > 0 && a.length <= 128 && !/[\x00-\x1f]/.test(a)))].slice(0, 8)
    : []
  return { prefer, disabled, extraAdapters }
}

export function normalizeSettings(s: Settings): Settings {
  const d = DEFAULT_SETTINGS
  const st = s.stream
  // Версия 1: эксклюзивный полный экран мешал меню Alt+F2, виртуальный монитор был переключателем.
  const v1 = !(Number(s.schema) >= 2)
  const displayMode = v1 && st?.displayMode === 'fullscreen' ? 'borderless' : st?.displayMode
  const legacyVirtual = (s.host as { useVirtualDisplay?: unknown } | undefined)?.useVirtualDisplay === true
  // Версия 2: наборы качества и потолок битрейта переведены под хост с RTX 40/50.
  const v2 = !(Number(s.schema) >= 3)
  const quality = v2 && st ? migratePreset({ resolution: st.resolution, fps: st.fps, bitrateKbps: st.bitrateKbps }) : st
  const hostQualityIn = v2 && s.hostQuality && typeof s.hostQuality === 'object'
    ? Object.fromEntries(Object.entries(s.hostQuality).map(([k, q]) => [k, q && typeof q === 'object' ? migratePreset(q) : q]))
    : s.hostQuality
  const maxBitrateIn = v2 && s.host?.maxBitrateKbps === 20000 ? -1 : s.host?.maxBitrateKbps
  // Версия 3: «высокая» защита от потерь стояла по умолчанию и вместе с потолком 30 Мбит/с перегружала канал.
  // Её не выбирали сами (настройка в дополнительных), поэтому возвращаем обычную.
  const v3 = !(Number(s.schema) >= 4)
  const lossIn = v3 && s.host?.lossProtection === 'high' ? 'normal' : s.host?.lossProtection
  // Версия 4: пресет кодировщика по умолчанию был «Баланс» (NVENC P3); теперь умолчание Apollo, как в 0.1.
  const v4 = !(Number(s.schema) >= 5)
  const presetIn = v4 && s.host?.encoderPreset === 'balanced' ? 'latency' : s.host?.encoderPreset
  // Версия 5: автоподбор качества был выключен по умолчанию. С 0.6.1 он мерит канал по UDP, следит
  // за перегрузкой и помнит канал до хоста — включаем тем, кто качество сам не выбирал (битрейт «авто»
  // и нет своего качества для хостов): выбранное вручную, например «Экономно» для слабого канала, не трогаем.
  const v5 = !(Number(s.schema) >= 6)
  const manual = (st?.bitrateKbps ?? 0) !== 0 || (!!s.hostQuality && typeof s.hostQuality === 'object' && Object.keys(s.hostQuality).length > 0)
  const autoIn = v5 && !manual ? true : st?.autoQuality
  // Версия 6: в 0.7 появился режим трансляции хоста. Значения по умолчанию прежних версий (FEC «Обычная»,
  // кодировщик «Мин. задержка», приоритет «Баланс») становятся «по режиму» — режим «Баланс» даёт то же самое.
  const v6 = !(Number(s.schema) >= 7)
  const lossAuto = v6 && (lossIn === 'normal' || lossIn === undefined) ? 'auto' : lossIn
  const presetAuto = v6 && (presetIn === 'latency' || presetIn === undefined) ? 'auto' : presetIn
  const priorityIn = v6 && (st?.priority === 'balanced' || st?.priority === undefined) ? 'auto' : st?.priority
  // Версия 7: меню игрока по умолчанию переехало с Alt+F2 на Alt+Q (см. normalizeHotkeys).
  const v7 = !(Number(s.schema) >= 8)
  const display = typeof s.host?.display === 'string' ? s.host.display : legacyVirtual ? 'virtual' : d.host.display
  return {
    schema: SETTINGS_SCHEMA,
    onboarded: bool(s.onboarded, false),
    language: oneOf(s.language, ['ru', 'en'] as const, 'ru'),
    theme: oneOf(s.theme, ['system', 'light', 'dark'] as const, 'system'),
    nickname: sanitizeNickname(String(s.nickname ?? '')),
    deviceId: typeof s.deviceId === 'string' && /^[0-9a-f-]{36}$/.test(s.deviceId) ? s.deviceId : randomUUID(),
    autostart: bool(s.autostart, false),
    closeToTray: bool(s.closeToTray, d.closeToTray),
    stream: {
      resolution: oneOf(quality?.resolution, ['auto', '720', '1080', '1440', '4K'] as const, d.stream.resolution),
      fps: FPS_OPTIONS.includes(Number(quality?.fps)) ? Number(quality!.fps) : d.stream.fps,
      bitrateKbps: quality?.bitrateKbps === 0 ? 0 : clampInt(quality?.bitrateKbps, 500, 150000, 0),
      codec: oneOf(st?.codec, ['auto', 'H.264', 'HEVC', 'AV1'] as const, d.stream.codec),
      displayMode: oneOf(displayMode, ['fullscreen', 'borderless', 'windowed'] as const, d.stream.displayMode),
      vsync: bool(st?.vsync, d.stream.vsync),
      framePacing: bool(st?.framePacing, d.stream.framePacing),
      perfOverlay: bool(st?.perfOverlay, d.stream.perfOverlay),
      packetSize: st?.packetSize === 0 ? 0 : clampInt(st?.packetSize, 1024, 1500, 0),
      captureSystemKeys: oneOf(st?.captureSystemKeys, ['never', 'fullscreen', 'always'] as const, d.stream.captureSystemKeys),
      absoluteMouse: bool(st?.absoluteMouse, d.stream.absoluteMouse),
      volume: clampInt(st?.volume, 0, 100, d.stream.volume),
      muteHostChat: bool(st?.muteHostChat, d.stream.muteHostChat),
      autoQuality: bool(autoIn, d.stream.autoQuality),
      priority: oneOf(priorityIn, ['auto', 'stable', 'latency', 'balanced', 'quality'] as const, d.stream.priority),
      hdr: bool(st?.hdr, d.stream.hdr),
      yuv444: bool(st?.yuv444, d.stream.yuv444),
      singleGamepad: bool(st?.singleGamepad, d.stream.singleGamepad),
      padMappings: normalizePadMappings(st?.padMappings),
      streamScreen: typeof st?.streamScreen === 'string' && /^\d{1,20}$/.test(st.streamScreen) ? st.streamScreen : ''
    },
    host: {
      mode: oneOf(s.host?.mode, ['stable', 'balanced', 'latency', 'quality'] as const, d.host.mode),
      maxPlayers: clampInt(s.host?.maxPlayers, 1, 4, d.host.maxPlayers),
      defaultPerms: normalizePerms(s.host?.defaultPerms, d.host.defaultPerms),
      // id монитора в Apollo — GUID в фигурных скобках.
      display: display === 'primary' || display === 'virtual' || isDisplayId(display) ? display : d.host.display,
      virtualOnly: bool(s.host?.virtualOnly, d.host.virtualOnly),
      maxBitrateKbps: maxBitrateIn === 0 || maxBitrateIn === -1 ? maxBitrateIn : clampInt(maxBitrateIn, 2000, 150000, d.host.maxBitrateKbps),
      keepHostAudio: bool(s.host?.keepHostAudio, d.host.keepHostAudio),
      chatRouting: bool(s.host?.chatRouting, d.host.chatRouting),
      lossProtection: oneOf(lossAuto, ['auto', 'low', 'normal', 'high', 'max'] as const, d.host.lossProtection),
      encoderPreset: oneOf(presetAuto, ['auto', 'latency', 'balanced', 'quality', 'custom'] as const, d.host.encoderPreset),
      encoderCustom: normalizeEncoder(s.host?.encoderCustom),
      notifyRequests: bool(s.host?.notifyRequests, d.host.notifyRequests),
      autoStartHosting: bool(s.host?.autoStartHosting, d.host.autoStartHosting),
      inviteAutoAdmit: bool(s.host?.inviteAutoAdmit, d.host.inviteAutoAdmit),
      requestSound: bool(s.host?.requestSound, d.host.requestSound),
      gameNotify: bool(s.host?.gameNotify, d.host.gameNotify)
    },
    hostQuality: normalizeHostQuality(hostQualityIn),
    netMemory: normalizeNetMemory(s.netMemory),
    updates: {
      auto: bool(s.updates?.auto, d.updates.auto),
      skipped: typeof s.updates?.skipped === 'string' && /^[\w.+-]{0,32}$/.test(s.updates.skipped) ? s.updates.skipped : ''
    },
    showAdvanced: bool(s.showAdvanced, d.showAdvanced),
    hotkeys: normalizeHotkeys(s.hotkeys, v7),
    net: normalizeNet(s.net),
    recentHosts: Array.isArray(s.recentHosts)
      ? s.recentHosts
          .filter((h) => h && typeof h.address === 'string' && /^[\d.]+$/.test(h.address))
          .slice(0, 8)
          .map((h) => ({ address: h.address, name: sanitizeNickname(String(h.name ?? h.address)), lastUsed: Number(h.lastUsed) || 0 }))
      : []
  }
}

export class SettingsService extends EventEmitter {
  private readonly file: JsonFile<Settings>

  constructor(dir: string, systemLocale: string) {
    super()
    this.file = new JsonFile<Settings>(join(dir, 'settings.json'), () => ({
      ...structuredClone(DEFAULT_SETTINGS),
      language: systemLocale.toLowerCase().startsWith('ru') ? 'ru' : 'en',
      nickname: sanitizeNickname(hostname()),
      deviceId: randomUUID()
    }))
    this.file.set(normalizeSettings(this.file.get()))
  }

  get(): Settings {
    return this.file.get()
  }

  /**
   * Частичное обновление. hostQuality (по адресам) и stream.padMappings (по GUID геймпада) — словари:
   * новые ключи добавляются, null (для раскладки — пустая строка) удаляет запись. deepMerge сам новые ключи не добавляет.
   */
  update(patch: DeepPartial<Settings>): Settings {
    const cur = this.file.get()
    const { hostQuality, ...rest } = patch as DeepPartial<Settings> & { hostQuality?: Record<string, Partial<QualityProfile> | null> }
    const merged = deepMerge(cur, rest)
    if (hostQuality && typeof hostQuality === 'object') {
      const hq: Record<string, unknown> = { ...cur.hostQuality }
      for (const [addr, p] of Object.entries(hostQuality)) {
        if (p === null) delete hq[addr]
        else hq[addr] = { ...(cur.hostQuality[addr] ?? {}), ...p }
      }
      merged.hostQuality = hq as Record<string, QualityProfile>
    }
    const pads = (patch.stream as { padMappings?: unknown } | undefined)?.padMappings
    if (pads && typeof pads === 'object') {
      // Новые — первыми: предел на число раскладок не должен отбросить ту, что сохраняют сейчас.
      const all = { ...(pads as Record<string, string>), ...cur.stream.padMappings, ...(pads as Record<string, string>) }
      merged.stream = { ...merged.stream, padMappings: all }
    }
    const next = normalizeSettings(merged)
    this.file.set(next)
    this.emit('change', next)
    return next
  }

  /** Запомнить канал до хоста (null — забыть). */
  rememberNet(address: string, entry: NetMemoryEntry | null): void {
    const cur = this.file.get()
    const mem = { ...cur.netMemory }
    if (entry) mem[address] = entry
    else delete mem[address]
    const next = normalizeSettings({ ...cur, netMemory: mem })
    this.file.set(next)
    this.emit('change', next)
  }

  rememberHost(address: string, name: string): void {
    const rest = this.get().recentHosts.filter((h) => h.address !== address)
    this.update({ recentHosts: [{ address, name, lastUsed: Date.now() }, ...rest].slice(0, 8) })
  }
}

// ---------- Секреты ----------

export interface TrustedFriend {
  deviceId: string
  nickname: string
  /** SHA-256 от токена доверия; сам токен хранится только у друга. */
  tokenHash?: string
  apolloUuid?: string
  apolloName?: string
  perms: InputPerms
  /** Обычные права, пока perms изменены на один сеанс хостинга (зритель, передача управления). */
  basePerms?: InputPerms
  trusted: boolean
  addedAt: number
  lastSeen?: number
}

export interface Secrets {
  apollo?: { username: string; password: string }
  /** Известные хосту друзья (по deviceId). */
  friends: Record<string, TrustedFriend>
  /** Токены доверия, выданные нам хостами (по адресу хоста). */
  hostTokens: Record<string, string>
}

export class SecretsService {
  private readonly file: JsonFile<Secrets>

  constructor(dir: string, cipher?: Cipher) {
    this.file = new JsonFile<Secrets>(join(dir, cipher ? 'secrets.bin' : 'secrets.json'), () => ({ friends: {}, hostTokens: {} }), cipher)
    // Форма данных с диска не гарантирована: словари обязаны быть объектами.
    const s = this.file.get()
    const isDict = (v: unknown): boolean => !!v && typeof v === 'object' && !Array.isArray(v)
    if (!isDict(s.friends) || !isDict(s.hostTokens)) {
      this.file.set({ ...s, friends: isDict(s.friends) ? s.friends : {}, hostTokens: isDict(s.hostTokens) ? s.hostTokens : {} })
    }
  }

  get(): Secrets {
    return this.file.get()
  }

  update(fn: (s: Secrets) => void): Secrets {
    return this.file.update(fn)
  }
}

