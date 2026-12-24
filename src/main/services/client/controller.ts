import { EventEmitter } from 'node:events'
import WebSocket from 'ws'
import { NO_INPUT, type InputPerms } from '@shared/perms'
import { parseHostMessage, PROTOCOL_VERSION, RESUME_WINDOW_MS, SIGNALING_PORT, validIp, type ClientMessage, type HostMessage } from '@shared/protocol'
import { AUTO_BITRATE_CAP_MAX } from '@shared/quality'
import { type ClientState, type DiscoveredHost, type ErrorCode, type NetMemoryEntry, type HostSource, type NetSettings, type PingStats, type QualityProfile, type StreamPolicy, type StreamPriority, type StreamSettings, type VpnKind } from '@shared/types'
import { CLIENT_TUNING, clientMode, netTuning, type ClientTuning, type NetTuning } from '@shared/modes'
import type { SecretsService, SettingsService } from '../../settings'
import { fitResolution, streamParams, type MoonlightProcess } from '../moonlight/runner'
import { autoProfile, lowerProfile, MIN_BITRATE, profileForBitrate, relaySuspect } from './quality'
import type { ProbeResult } from '../net/discovery'
import { bestPath } from '../net/path'
import { measureChannel, ProbeClient, type AskStep } from '../net/probe'
import {
  bitrateForCapacity,
  isUneven,
  videoShare,
  chooseCodec,
  CongestionWatch,
  naturalBitrate,
  NET_MEMORY_TTL_MS,
  probeTarget,
  startBitrate,
  VPN_PACKET,
  ZEROTIER_PACKET,
  type DecoderCaps,
  type ProbeOutcome,
  type StepResult
} from '@shared/netprobe'

export interface MoonlightLike {
  /** Узнать хост по этому адресу до запуска (см. MoonlightRunner.prepare). */
  prepare?(host: string): Promise<void>
  readonly available: boolean
  pair(host: string, pin: string): MoonlightProcess
  list(host: string): MoonlightProcess
  stream(host: string, settings: StreamSettings, native?: { width: number; height: number }, policy?: StreamPolicy): MoonlightProcess
}

export interface ClientDeps {
  settings: SettingsService
  secrets: SecretsService
  moonlight: MoonlightLike
  appVersion: string
  /** Разрешение основного экрана клиента (для режима «авто»). */
  nativeResolution?: () => { width: number; height: number; fps?: number } | undefined
  /** Поиск хостов. */
  probe: (targets: string[], onFound: (r: ProbeResult) => void) => Promise<ProbeResult[]>
  neighbors: () => Promise<string[]>
  signalingPort?: number
  connectTimeoutMs?: number
  /** Сколько ждать, пока хост увидит стрим после запуска Moonlight. */
  streamStartTimeoutMs?: number
  /** Сколько можно ждать своей очереди на запуск стрима. */
  queueTimeoutMs?: number
  /** Сколько ждать восстановления, если хост перестал видеть стрим. */
  streamLostGraceMs?: number
  /** Сколько может длиться сопряжение целиком. */
  pairTimeoutMs?: number
  /** Без ответов хоста дольше этого соединение считается потерянным. */
  hostSilenceMs?: number
  /** Хвост лога Moonlight с момента since (для подробностей ошибки). */
  moonlightLog?: (since: number) => string | undefined
  /** Пауза перед закрытием окна сопряжения, чтобы Moonlight успел сохранить сертификат хоста. */
  pairSettleMs?: number
  /** Сколько связь должна быть нормальной, прежде чем снять пометку «плохая связь». */
  poorNetworkClearMs?: number
  /** Автоподбор: сколько связь должна оставаться плохой, прежде чем снизить качество. */
  autoLowerAfterMs?: number
  /** Автоподбор: сколько связь должна быть хорошей после снижения, чтобы вернуть замеренное качество. */
  autoRaiseAfterMs?: number
  /** Сколько держать соединение с хостом после окончания стрима (место у хоста занято). */
  endedIdleMs?: number
  /** Сколько ждать результата замера скорости (старый хост замер не поддерживает). */
  speedTestTimeoutMs?: number
  /** Подключён ли этот ПК к сети по Wi-Fi (для подсказок). */
  wifi?: () => Promise<boolean | undefined>
  /** Окно Moonlight не отвечает (зависло). */
  isHung?: (pid: number) => Promise<boolean>
  /** Как часто проверять, не завис ли Moonlight. */
  hungCheckMs?: number
  /** Сколько пытаться вернуться к хосту после обрыва сигнального соединения. */
  resumeWindowMs?: number
  /** Какие кодеки видеокарта этого ПК декодирует аппаратно (для выбора HEVC или AV1). */
  decoders?: () => Promise<DecoderCaps | undefined>
  /** Через какую свою сеть идём к адресу (Radmin, ZeroTier, NetBird…) — для размера видеопакета. */
  linkKind?: (address: string) => VpnKind | undefined
  /** Дождаться прямого пути до хоста (NetBird, Tailscale) перед замером канала. */
  settlePath?: (address: string, cancelled: () => boolean) => Promise<void>
  /** Какую сеть предпочитать, когда хост виден через несколько. */
  netPrefer?: () => NetSettings['prefer']
  /** Разбудить туннель до хоста (NetBird, Tailscale). true — их программа видит хоста в сети. */
  wakePath?: (address: string) => Promise<boolean>
  /** NetBird/Tailscale: до адреса напрямую (true), через ретранслятор (false) или неизвестно. */
  pathDirect?: (address: string) => boolean | undefined
  /** Пинг интернета за seconds секунд (для причины скачков пинга во время игры). */
  internetSample?: (seconds: number) => Promise<PingStats | undefined>
  /** Пинги до хоста по UDP (слежение за перегрузкой), мс. */
  pingIntervalMs?: number
  /** Сколько связь должна идти без проблем, чтобы запомнить битрейт удачным. */
  netCleanMs?: number
  /** Не чаще: снижение качества из-за забитого канала. */
  congestionLowerGapMs?: number
  /** Через сколько проверять, помогло ли снижение качества (тесты — меньше). */
  lowerCheckMs?: number
  /** Пауза перед повтором замера (тесты — 0). */
  probeRetryPauseMs?: number
  log?: (msg: string, err?: unknown) => void
}

const ACTIVE: ClientState['phase'][] = ['connecting', 'waitingApproval', 'pairing', 'launching', 'streaming']

type TimerName = 'start' | 'lost' | 'pair' | 'queue' | 'hello' | 'idle' | 'resume'

/** Moonlight пишет в лог «Connection status update: N»: 1 — плохая связь, 0 — нормальная. */
export function parseConnectionStatus(line: string): boolean | undefined {
  const m = /Connection status update: (\d+)/.exec(line)
  if (!m) return undefined
  return m[1] !== '0'
}

/** Moonlight сам закончил трансляцию из-за потери связи с хостом (а не игрок закрыл окно). */
export const STREAM_DROPPED = /Connection terminated|lack of video traffic/i

/** Автопереподключений за RECONNECT_WINDOW_MS: больше — связь слишком плохая, показываем ошибку. */
const RECONNECT_BUDGET = 3
const RECONNECT_WINDOW_MS = 180_000

/** Насколько битрейт может быть выше нового потолка хоста, прежде чем ради него перезапускать трансляцию. */
const CAP_SLACK = 1.4

/** Окно, в котором суммируется плохая связь у Moonlight (см. poorMsWithin). */
export const POOR_WINDOW_MS = 60_000
/** Когда проверять, помогло ли снижение (минута на новом битрейте плюс перезапуск), и что считать «помогло». */
export const LOWER_CHECK_MS = 90_000
export const LOWER_HELPED = 0.6
/**
 * Битрейт, который держит почти любой путь между друзьями (потолок «Авто» одному игроку). Потери выше него — почти
 * всегда нехватка канала: Radmin поверх TCP упирается в ~40 Мбит/с, хотя короткий замер видит больше. Поэтому с потерями
 * опускаемся сразу до него, а не ступенями ×0,7 раз в минуту (60 → 42 → 29 → 20 — три минуты испорченной картинки).
 */
export const SAFE_KBPS = 20_000
/** Очередь в канале вместе с потерями у Moonlight: столько подряд — и снижаем. */
const FULL_HOLD_MS = 4000
/** Обрыв связи не короче этого Moonlight сам не переживает (checkReturned). */
const RETURN_MIN_MS = 5000

/**
 * Сколько миллисекунд из последних windowMs Moonlight сообщал о плохой связи. На Wi-Fi потери идут короткими
 * частыми эпизодами («poor» — «okay» через несколько секунд): ни один не длится 8–20 с подряд, а кадров
 * теряется 10% и больше. Поэтому снижаем по сумме за минуту, а не только по одному долгому эпизоду.
 */
export function poorMsWithin(spans: { from: number; to?: number }[], now: number, windowMs = POOR_WINDOW_MS): number {
  const start = now - windowMs
  let sum = 0
  for (const sp of spans) sum += Math.max(0, Math.min(sp.to ?? now, now) - Math.max(sp.from, start))
  return sum
}

/** Разброс задержки: среднее отклонение соседних замеров. */
export function jitter(samples: number[]): number | undefined {
  if (samples.length < 3) return undefined
  let sum = 0
  for (let i = 1; i < samples.length; i++) sum += Math.abs(samples[i] - samples[i - 1])
  return Math.round(sum / (samples.length - 1))
}

/**
 * Сопряжён ли Moonlight с хостом — по выводу `Moonlight list`. Код выхода сам по себе ненадёжен:
 * Moonlight может завершиться с 0 и после окна ошибки. Список приложений Apollo (в том числе
 * заглушка «Permission Denied», если у клиента пока нет прав) означает, что сопряжение есть.
 */
export function parseListOutput(code: number, lines: string[]): boolean {
  if (code !== 0) return false
  const text = lines.join('\n')
  // Целыми словами: в списке есть и названия приложений хоста («Terror…» — не ошибка).
  if (/\bnot (been )?paired\b|\b(failed|error|unable|could not|timed out)\b/i.test(text)) return false
  return true
}

/** Признаки идущей игры, которые вне неё не имеют смысла: сбрасываются при любом окончании подключения. */
const CLEARED: Partial<ClientState> = {
  restarting: false,
  reconnecting: false,
  measuring: false,
  signalLost: false,
  congested: false,
  poorNetwork: false,
  inputPaused: false,
  inputRequest: undefined,
  padIdentify: undefined
}

/** Сколько раз пробуем снова, пока туннель до хоста просыпается (с первой попыткой — около 28 с). */
const WAKE_TRIES = 3

export class ClientController extends EventEmitter {
  private state: ClientState = { phase: 'idle' }
  private ws: WebSocket | null = null
  private pairProc: MoonlightProcess | null = null
  private streamProc: MoonlightProcess | null = null
  private listProc: MoonlightProcess | null = null
  private timers: Partial<Record<TimerName, NodeJS.Timeout>> = {}
  private pingTimer: NodeJS.Timeout | null = null
  private lastPong = 0
  private connectedAt = 0
  private streamStartedAt = 0
  private launchAddress: string | null = null
  /** Адрес хоста, который нас уже допустил (соединение открыто): повторный запуск без нового одобрения. */
  private admittedAt: string | null = null
  /** Мы сами попросили сопряжение: pairBegin без запроса игнорируем. */
  private awaitingPair = false
  private hosts = new Map<string, DiscoveredHost>()
  private discovering = false
  /** Номер попытки: колбэки старых попыток игнорируются. */
  private attempt = 0
  /** Что игрок выключил себе сам (держится до отключения от хоста). */
  private selfOff: InputPerms = { ...NO_INPUT }
  private rttSamples: number[] = []
  /** Поток закрыт ради перезапуска с новыми настройками: после выхода Moonlight сразу встаём в очередь. */
  private restartPending = false
  private poorTimer: NodeJS.Timeout | null = null
  /** Код из ссылки-приглашения (для hello). */
  private inviteCode: string | undefined
  /** Качество, подобранное автоматически для текущего подключения. */
  private auto: QualityProfile | null = null
  /** Замер уже был в этом подключении (удачный или нет): при перезапусках не повторяем. */
  private measured = false
  private autoLowerTimer: NodeJS.Timeout | null = null
  private lastAutoLower = 0
  /** Эпизоды плохой связи у Moonlight за последние минуты (для снижения по сумме). */
  private poorSpans: { from: number; to?: number }[] = []
  /** Автопереподключения после обрыва за последние минуты. */
  private reconnects: number[] = []
  private speed: { bytes: number; first: number; last: number; firstBytes: number; sentAt: number; done?: (mbps?: number) => void } | null = null
  /** Качество по замеру канала (до автоматических снижений). */
  private measuredAuto: QualityProfile | null = null
  private autoRaiseTimer: NodeJS.Timeout | null = null
  /** Предыдущий Moonlight ещё закрывается: новый запускаем только после его выхода. */
  private closing: Promise<unknown> | null = null
  private closingProc: MoonlightProcess | null = null
  /** Moonlight закрылся, и мы ждём очереди на новый запуск: обрыв связи с хостом в это время — не конец игры. */
  private relaunching = false
  /** Повторные попытки, пока просыпается туннель, и видит ли сеть хоста. */
  private wakeTries = 0
  private hostOnline: Promise<boolean> = Promise.resolve(false)
  /** Замеренный канал: при смене режима битрейт пересчитывается без нового замера. */
  private channel: { capacityKbps: number; fec: number; uneven: boolean; mode: StreamPriority } | null = null
  /** Токен возвращения к хосту после короткого обрыва (выдаётся при допуске). */
  private resume: { address: string; token: string } | null = null
  private resuming = false
  private resumeStarted = 0
  private resumeTimer: NodeJS.Timeout | null = null
  private hungTimer: NodeJS.Timeout | null = null
  /** Что умеет хост (из joinAccepted). */
  private features: string[] = []
  /** UDP-сокет до хоста: замер канала и пинги. */
  private probeClient: ProbeClient | null = null
  private probeOpening: Promise<ProbeClient | null> | null = null
  private tokenWaiter: ((token: string, port: number) => void) | null = null
  private readonly stepWaiters = new Map<number, (r: { sent: number; kbps: number } | null) => void>()
  private readonly watch = new CongestionWatch()
  /** Раз в секунду: перегрузка канала и память о канале до хоста. */
  private netTimer: NodeJS.Timeout | null = null
  private congestionSent = false
  /** Снижения подряд только из-за очереди (без потерь у Moonlight): больше двух — дело не в нашем битрейте. */
  private delayLowers = 0
  /** С какого момента связь идёт без проблем (для памяти о канале). */
  private cleanSince = 0
  private cleanSaved = false
  /** Битрейт по замеру канала (без учёта памяти о прошлых подключениях). */
  private probeKbps: number | undefined
  /** Старт ограничила память о канале (ниже замера): если связь держится, в этой же игре поднимаемся до замера. */
  private memoryLimited = false
  private decoderCaps: DecoderCaps | undefined
  private identifyTimer: NodeJS.Timeout | null = null
  private inputRequestTimer: NodeJS.Timeout | null = null

  constructor(private readonly d: ClientDeps) {
    super()
  }

  private log(msg: string, err?: unknown): void {
    this.d.log?.(`[client] ${msg}`, err)
  }

  getState(): ClientState {
    return this.state
  }

  private set(next: Partial<ClientState>): void {
    this.state = { ...this.state, ...next }
    this.emit('state', this.state)
  }

  private fail(error: ErrorCode, detail?: string): void {
    this.teardown()
    this.set({ ...CLEARED, phase: 'error', error, errorDetail: detail })
  }

  // ---------- Поиск ----------

  getHosts(): DiscoveredHost[] {
    const all = [...this.hosts.values()]
    const kind = (h: DiscoveredHost) => this.d.linkKind?.(h.address)
    const prefer = this.d.netPrefer?.() ?? 'auto'
    // Хост в нескольких сетях отвечает с каждого адреса: показываем один раз — через выбранную или самую быструю сеть.
    // Новый хост сообщает номер запуска — сравниваем по нему; у старого — по нику и числу мест, только в разных сетях.
    const same = (o: DiscoveredHost, h: DiscoveredHost): boolean =>
      o.runId && h.runId ? o.runId === h.runId : o.name === h.name && o.maxSlots === h.maxSlots && kind(o) !== kind(h)
    const twin = (h: DiscoveredHost): boolean => {
      if (!h.online) return false
      const paths = all.filter((o) => o === h || (o.online && same(o, h))).map((o) => ({ address: o.address, kind: kind(o), rttMs: o.rttMs }))
      return bestPath(paths, prefer)?.address !== h.address
    }
    return all.filter((h) => !twin(h)).sort((a, b) => Number(b.online) - Number(a.online) || b.lastSeen - a.lastSeen)
  }

  private upsertHost(h: Omit<DiscoveredHost, 'lastSeen'>): void {
    const prev = this.hosts.get(h.address)
    // Один неудачный замер не должен переключать сеть: рост задержки сглаживаем.
    const rttMs = h.rttMs !== undefined && prev?.online && prev.rttMs !== undefined ? Math.min(h.rttMs, Math.round((prev.rttMs + h.rttMs) / 2)) : h.rttMs
    this.hosts.set(h.address, { ...prev, ...h, rttMs, source: prev?.online && !h.online ? prev.source : h.source, lastSeen: Date.now() })
    this.emit('hosts', this.getHosts())
  }

  async discover(): Promise<void> {
    if (this.discovering) return
    this.discovering = true
    try {
      const recent = this.d.settings.get().recentHosts
      // Недавние хосты показываем сразу (офлайн), пока не ответят.
      for (const h of recent) {
        if (!this.hosts.has(h.address)) {
          this.upsertHost({ address: h.address, name: h.name, slotsUsed: 0, maxSlots: 4, source: 'recent', online: false })
        }
      }
      const neighbors = await this.d.neighbors().catch((): string[] => [])
      const targets = [...recent.map((h) => h.address), ...neighbors]
      const seen = new Set<string>()
      await this.d.probe(targets, (r) => {
        seen.add(r.address)
        const isRecent = recent.some((h) => h.address === r.address)
        const source: HostSource = isRecent ? 'recent' : neighbors.includes(r.address) ? 'scan' : 'broadcast'
        this.upsertHost({ address: r.address, name: r.hostName, slotsUsed: r.slotsUsed, maxSlots: r.maxSlots, source, online: true, runId: r.runId, rttMs: r.rttMs })
      })
      for (const h of this.hosts.values()) {
        if (!seen.has(h.address) && h.online) this.hosts.set(h.address, { ...h, online: false })
      }
      this.emit('hosts', this.getHosts())
    } catch (e) {
      this.log('discover failed', e)
    } finally {
      this.discovering = false
    }
  }

  // ---------- Подключение ----------

  private send(msg: ClientMessage): void {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(msg))
  }

  async connect(rawAddress: string, opts: { inviteCode?: string } = {}): Promise<void> {
    const address = rawAddress.trim()
    if (!validIp(address)) return this.fail('host_unreachable', 'bad address')
    if (!this.d.moonlight.available) return this.fail('moonlight_missing')
    if (ACTIVE.includes(this.state.phase) && this.state.host?.address === address) return
    // После окончания стрима соединение с хостом держится: снова запускаем стрим без повторного одобрения.
    if (this.state.phase === 'ended' && this.admittedAt === address && this.ws?.readyState === WebSocket.OPEN) {
      this.clearTimer('idle')
      this.set({ error: undefined, errorDetail: undefined, startedAt: undefined })
      return this.launch(this.attempt, address)
    }
    this.teardown()
    const attempt = ++this.attempt
    this.connectedAt = Date.now()
    this.inviteCode = opts.inviteCode
    this.auto = null
    this.measuredAuto = null
    this.measured = false
    this.probeKbps = undefined
    this.channel = null
    this.wide = false
    this.wired = false
    this.hostPolicy = null
    this.routes = []
    this.remeasureBelow = 0
    this.returnedAt = -Infinity
    this.memoryLimited = false
    this.delayLowers = 0
    this.features = []
    this.reconnects = []
    if (!this.decoderCaps && this.d.decoders) {
      void this.d
        .decoders()
        .then((c) => {
          if (c) this.decoderCaps = c
        })
        .catch(() => undefined)
    }
    this.set({
      phase: 'connecting',
      host: { address, name: this.hosts.get(address)?.name ?? address },
      error: undefined,
      errorDetail: undefined,
      perms: undefined,
      startedAt: undefined,
      rttMs: undefined,
      jitterMs: undefined,
      policy: undefined,
      selfOff: { ...NO_INPUT },
      hostChat: undefined,
      poorNetwork: false,
      restarting: false,
      reconnecting: false,
      measuring: false,
      speedMbps: undefined,
      probe: undefined,
      queueMs: undefined,
      congested: false,
      active: undefined,
      pads: undefined,
      padIdentify: undefined,
      signalLost: false,
      capLowered: undefined,
      autoLowered: false,
      lossNotBitrate: undefined,
      relaySuspect: false,
      via: undefined,
      mode: undefined,
      viaDirect: undefined,
      pingSpikes: undefined,
      inputRequest: undefined,
      inputPaused: false
    })
    this.selfOff = { ...NO_INPUT }
    this.rttSamples = []
    this.wakeTries = 0
    this.hostOnline = this.d.wakePath?.(address).catch(() => false) ?? Promise.resolve(false)

    this.openSocket(address, attempt)
  }

  /** Сигнальное соединение с хостом (новое подключение или возвращение после обрыва). */
  private openSocket(address: string, attempt: number): void {
    const resuming = this.resuming
    const ws = new WebSocket(`ws://${address}:${this.d.signalingPort ?? SIGNALING_PORT}`, {
      handshakeTimeout: resuming ? 4000 : Math.round((this.d.connectTimeoutMs ?? 10_000) * (this.wakeTries ? 0.6 : 1)),
      // Самое большое сообщение хоста — кусок замера в 64 КБ.
      maxPayload: 1024 * 1024,
      perMessageDeflate: false
    })
    this.ws = ws
    ws.on('open', () => {
      // Порт открыт, но хост молчит (не Streamly или завис): не ждём бесконечно.
      this.startTimer('hello', this.d.connectTimeoutMs ?? 10_000, attempt, () => {
        if (this.resuming) return ws.terminate()
        if (this.state.phase === 'connecting') this.fail('host_not_hosting', 'no answer to hello')
      })
      // Замер задержки и сторож: хост, переставший отвечать, обнаруживаем за ~15 с, а не по таймауту TCP.
      // Часы монотонные: перевод времени на ПК не должен выглядеть как молчание хоста.
      this.lastPong = performance.now()
      if (this.pingTimer) clearInterval(this.pingTimer)
      this.pingTimer = setInterval(() => {
        if (attempt !== this.attempt || this.ws !== ws) return
        // Есть вторая сеть до хоста — обрыв признаём раньше: дольше ~5 с молчания Moonlight всё равно не переживает,
        // а первая попытка вернуться идёт по прежнему адресу (короткий обрыв сеть не меняет).
        const silence = this.d.hostSilenceMs ?? (this.routes.length && this.canResume(address) ? 8000 : 15_000)
        if (performance.now() - this.lastPong > silence) {
          // Во время игры сначала пробуем переподключиться (трансляция Moonlight идёт отдельно).
          if (this.canResume(address)) return ws.terminate()
          if (ACTIVE.includes(this.state.phase)) return this.fail('connection_lost', 'host stopped responding')
          return this.teardown()
        }
        this.send({ t: 'ping', ts: Math.round(performance.now()) })
      }, 3000)
      this.send({ t: 'ping', ts: Math.round(performance.now()) })
      const s = this.d.settings.get()
      this.send({
        t: 'hello',
        v: PROTOCOL_VERSION,
        deviceId: s.deviceId,
        nickname: s.nickname,
        appVersion: this.d.appVersion,
        trustToken: this.d.secrets.get().hostTokens[resuming ? this.resumeVia[0] : address],
        inviteCode: this.inviteCode,
        resumeToken: this.resume && (this.resume.address === address || (resuming && this.resumeVia.includes(address))) ? this.resume.token : undefined
      })
    })
    ws.on('message', (data, isBinary) => {
      if (attempt !== this.attempt || this.ws !== ws) return
      this.lastPong = performance.now()
      if (isBinary) return this.onSpeedChunk(data as Buffer)
      const msg = parseHostMessage(data)
      if (msg) void this.onMessage(attempt, address, msg).catch((e) => this.log(`message ${msg.t}`, e))
    })
    ws.on('error', (e: NodeJS.ErrnoException) => {
      if (attempt !== this.attempt || this.state.phase !== 'connecting' || this.resuming) return
      // ECONNREFUSED: ПК отвечает, но Streamly на нём не в режиме хоста. Таймаут — нет связи через Radmin.
      if (e.code === 'ECONNREFUSED') return this.fail('host_not_hosting', `${address}: ${e.code}`)
      const detail = `${address}: ${e.code ?? e.message}`
      // Простаивавший туннель NetBird или Tailscale поднимается до полуминуты: пока их программа видит хоста, пробуем ещё.
      if (this.wakeTries >= WAKE_TRIES) return this.fail('host_unreachable', detail)
      if (this.ws === ws) this.ws = null
      void this.hostOnline.then((online) => {
        if (attempt !== this.attempt || this.state.phase !== 'connecting' || this.ws) return
        if (!online) return this.fail('host_unreachable', detail)
        this.wakeTries++
        this.log(`no answer yet, but the VPN sees the host online: try ${this.wakeTries + 1}`)
        this.openSocket(address, attempt)
      })
    })
    ws.on('close', () => {
      if (attempt !== this.attempt || this.ws !== ws) return
      this.ws = null
      this.admittedAt = null
      this.clearTimer('hello')
      if (this.pingTimer) clearInterval(this.pingTimer)
      this.pingTimer = null
      // Повторная попытка возвращения (хост ещё не ответил или соединение снова сорвалось).
      if (this.resuming) {
        // Следующий адрес — почти сразу, пауза только между кругами.
        this.resumeTimer = setTimeout(() => this.resumeTry(attempt), this.resumeTries % this.resumeVia.length ? 300 : 2000)
        return
      }
      // Обрыв во время игры: Moonlight продолжает показывать игру, а мы возвращаемся к хосту по токену.
      if (this.canResume(address)) return this.beginResume(address, attempt)
      if (ACTIVE.includes(this.state.phase)) {
        this.fail(this.state.phase === 'connecting' ? 'host_unreachable' : 'connection_lost')
      }
    })
  }

  /**
   * Можно ли вернуться к хосту без подтверждения: хост выдал токен, и Moonlight запущен (идёт игра или её запуск)
   * или закрылся ради перезапуска — например, он заметил обрыв раньше, чем сигнальное соединение.
   */
  private canResume(address: string): boolean {
    return (this.state.phase === 'streaming' || this.state.phase === 'launching') && (!!this.streamProc || this.relaunching) && this.resume?.address === address
  }

  private beginResume(address: string, attempt: number): void {
    this.resuming = true
    this.resumeStarted = Date.now()
    this.silentFrom = this.lastPong
    this.resumeVia = [address, ...this.routes]
    this.resumeTries = 0
    for (const a of this.routes) void this.d.wakePath?.(a).catch(() => false)
    if (!this.streamProc) {
      // Запрос на запуск ушёл в оборванное соединение: повторим его, когда хост нас пустит.
      this.restartPending = true
      this.clearTimer('queue')
    }
    this.log('signaling lost: reconnecting while the stream keeps going')
    this.set({ signalLost: true })
    // Общий срок: хост мог не узнать нас (перезапускался) и ждать подтверждения — дольше не ждём.
    this.startTimer('resume', this.d.resumeWindowMs ?? RESUME_WINDOW_MS, attempt, () => {
      if (!this.resuming) return
      this.resuming = false
      this.fail('connection_lost', 'signaling lost and the host did not come back')
    })
    this.resumeTry(attempt)
  }

  /** Адреса хоста в других общих сетях (сообщил сам хост при допуске). */
  private routes: string[] = []
  /** Через какие адреса возвращаемся после обрыва (первый — прежний) и какая это попытка. */
  private resumeVia: string[] = []
  /** Последний ответ хоста по прежнему соединению (performance.now). */
  private silentFrom = 0
  private resumeTries = 0

  /** Очередная попытка вернуться: адреса по кругу. Radmin пропадал на 95 с, а Tailscale до того же хоста работал (2026-12-24). */
  private resumeTry(attempt: number): void {
    this.resumeTimer = null
    if (attempt !== this.attempt || !this.resuming) return
    if ((!this.streamProc && !this.restartPending) || Date.now() - this.resumeStarted > (this.d.resumeWindowMs ?? RESUME_WINDOW_MS)) {
      this.resuming = false
      return this.fail('connection_lost', 'signaling lost and the host did not come back')
    }
    this.openSocket(this.resumeVia[this.resumeTries++ % this.resumeVia.length], attempt)
  }

  /**
   * Вернулись к хосту через другую сеть: видео тоже переводим на неё. Подобранный битрейт был для прежней сети — берём не выше
   * ¾ и мерим канал заново (remeasureChannel).
   */
  private switchRoute(attempt: number, address: string): void {
    this.log(`the previous network is gone: moving the stream to ${this.d.linkKind?.(address) ?? 'another network'}`)
    // Качество, выбранное вручную для этого хоста, записано за прежним адресом: хост тот же, выбор остаётся.
    const saved = this.d.settings.get().hostQuality
    const own = this.launchAddress ? saved[this.launchAddress] : undefined
    if (own && !saved[address] && !this.autoOn) this.d.settings.update({ hostQuality: { [address]: own } })
    this.launchAddress = address
    this.wide = false
    this.channel = null
    if (this.autoOn) this.remeasureBelow = this.state.active?.bitrateKbps ?? 0
    this.set({ reconnecting: true })
    if (this.streamProc) {
      // Перезапуск — в обработчике выхода. Прежняя сеть мертва, прощаться с хостом Moonlight через неё не сможет.
      this.restartPending = true
      this.streamProc.kill()
      return
    }
    this.restartPending = false
    this.relaunching = true
    this.launch(attempt, address)
  }

  private async onMessage(attempt: number, address: string, msg: HostMessage): Promise<void> {
    if (msg.t === 'joinAccepted' || msg.t === 'policyUpdate') this.hostPolicy = msg.policy
    switch (msg.t) {
      case 'hostInfo':
        if (this.state.phase !== 'connecting' && !this.resuming) return
        this.clearTimer('hello')
        this.set({ host: { address, name: msg.hostName } })
        this.send({ t: 'joinRequest' })
        if (!this.resuming) this.set({ phase: 'waitingApproval' })
        return
      case 'joinDenied':
        return this.fail(
          msg.reason === 'full' ? 'host_full' : msg.reason === 'version' ? 'version_mismatch' : msg.reason === 'busy' ? 'host_busy' : 'denied'
        )
      case 'joinAccepted': {
        if (this.state.phase !== 'waitingApproval' && !this.resuming) return
        if (msg.resumeToken) this.resume = { address, token: msg.resumeToken }
        this.features = msg.features ?? []
        // Только сети, в которых есть и мы.
        this.routes = (msg.addresses ?? []).filter((a) => a !== address && !!this.d.linkKind?.(a))
        // Сколько хост молчал и по прежнему соединению, и по UDP.
        const gap = this.resuming ? performance.now() - Math.max(this.silentFrom, this.watch.lastReply() ?? 0) : 0
        // Новое сигнальное соединение — новый токен UDP: прежний хост закрыл вместе со старым соединением.
        this.closeProbe()
        if (this.resuming) {
          // Вернулись к хосту: трансляция всё это время шла, ничего не перезапускаем.
          this.resuming = false
          this.clearTimer('resume')
          if (this.resumeTimer) clearTimeout(this.resumeTimer)
          this.resumeTimer = null
          this.admittedAt = address
          this.log('back with the host after a short drop')
          const moved = !!this.launchAddress && this.launchAddress !== address
          this.set({ signalLost: false, perms: msg.perms, policy: moved ? msg.policy : this.widen(msg.policy) })
          this.sendPrefs()
          if (moved) return this.switchRoute(attempt, address)
          void this.ensureProbe(attempt, address)
          // Трансляция шла всё это время: только проверяем, не снизил ли хост потолок, пока нас не было.
          if (this.streamProc) return this.restartAfterGap(gap) ? undefined : this.checkCap()
          // Moonlight закрылся ради перезапуска во время обрыва — запускаем сейчас.
          if (this.restartPending && this.launchAddress) {
            this.restartPending = false
            return this.launch(attempt, this.launchAddress)
          }
          return
        }
        if (msg.trustToken) {
          const token = msg.trustToken
          this.d.secrets.update((s) => {
            s.hostTokens[address] = token
          })
        }
        this.admittedAt = address
        this.d.settings.rememberHost(address, this.state.host?.name ?? address)
        this.set({ phase: 'pairing', perms: msg.perms, policy: this.widen(msg.policy) })
        this.sendPrefs()
        // Сопряжение целиком не может длиться бесконечно, что бы ни случилось по дороге.
        this.startTimer('pair', this.d.pairTimeoutMs ?? 90_000, attempt, () => this.fail('pair_failed', 'timeout'))
        // Хост — источник истины: если он не знает нас в Apollo, сопрягаемся заново.
        const paired = !msg.needsPair && (await this.isPaired(address))
        if (attempt !== this.attempt) return
        if (paired) return this.launch(attempt, address)
        this.awaitingPair = true
        this.send({ t: 'pairRequest' })
        return
      }
      case 'pairBegin':
        if (!this.awaitingPair || this.state.phase !== 'pairing') return
        this.awaitingPair = false
        this.pairProc?.kill()
        try {
          this.pairProc = this.d.moonlight.pair(address, msg.pin)
        } catch (e) {
          return this.fail('pair_failed', e instanceof Error ? e.message : String(e))
        }
        this.send({ t: 'pairSpawned' })
        return
      case 'pairResult': {
        if (this.state.phase !== 'pairing') return
        if (!msg.ok) {
          this.pairProc?.kill()
          this.pairProc = null
          if (msg.reason === 'no_request') return this.fail('pair_no_request', this.d.moonlightLog?.(this.connectedAt))
          return this.fail('pair_failed', [msg.reason, this.d.moonlightLog?.(this.connectedAt)].filter(Boolean).join('\n'))
        }
        // Окно сопряжения Moonlight показывает «готово» и ждёт клика. Даём ему сохранить
        // сертификат хоста на диск, затем закрываем и убеждаемся, что сопряжение записалось.
        await new Promise((r) => setTimeout(r, this.d.pairSettleMs ?? 1500))
        if (attempt !== this.attempt) return
        const pp = this.pairProc
        this.pairProc = null
        if (pp) {
          if (pp.close) pp.close()
          else pp.kill()
          await Promise.race([pp.exited, new Promise((r) => setTimeout(r, 3000))])
          if (attempt !== this.attempt) return
        }
        for (let i = 0; i < 3; i++) {
          if (await this.isPaired(address)) return attempt === this.attempt ? this.launch(attempt, address) : undefined
          if (attempt !== this.attempt) return
          if (i < 2) await new Promise((r) => setTimeout(r, 1000))
          if (attempt !== this.attempt) return
        }
        return this.fail('pair_failed', 'moonlight did not save pairing')
      }
      case 'permissionsChanged':
        this.set({ perms: msg.perms })
        this.emit('permissions', msg.perms)
        return
      case 'launchGo':
        return this.startStream(attempt)
      case 'sessionState':
        return this.onSessionState(attempt, msg.streaming)
      case 'kicked':
        return this.fail('kicked')
      case 'hostStopping':
        return this.fail('host_stopped')
      case 'pong':
        if (typeof msg.ts === 'number') {
          const rtt = Math.max(0, Math.round(performance.now()) - msg.ts)
          this.rttSamples = [...this.rttSamples, rtt].slice(-10)
          const j = jitter(this.rttSamples)
          const relay = relaySuspect(this.rttSamples, this.state.speedMbps)
          if (rtt !== this.state.rttMs || j !== this.state.jitterMs || relay !== this.state.relaySuspect) {
            this.set({ rttMs: rtt, jitterMs: j, relaySuspect: relay })
          }
        }
        return
      case 'audioState':
        this.set({ hostChat: { control: msg.chatControl, excluded: msg.chatExcluded } })
        return
      case 'inputRequestResult':
        if (this.inputRequestTimer) clearTimeout(this.inputRequestTimer)
        this.inputRequestTimer = null
        if (msg.granted) return this.set({ inputRequest: undefined })
        this.set({ inputRequest: 'denied' })
        // Столько же хост не принимает новую просьбу.
        this.inputRequestTimer = setTimeout(() => this.set({ inputRequest: undefined }), 30_000)
        return
      case 'inputPaused':
        this.set({ inputPaused: msg.paused })
        return
      case 'speedEnd':
        return this.onSpeedEnd(msg.bytes)
      case 'probeToken':
        this.tokenWaiter?.(msg.token, msg.port)
        return
      case 'probeStepEnd': {
        const w = this.stepWaiters.get(msg.id)
        this.stepWaiters.delete(msg.id)
        w?.(msg.sent > 0 ? { sent: msg.sent, kbps: msg.kbps } : null)
        return
      }
      case 'resetGamepad':
        this.log('host asked to reconnect gamepads')
        this.resetGamepad()
        return
      case 'policyUpdate':
        // Хост пересчитал потолок битрейта (пришли или ушли игроки).
        this.set({ policy: this.widen(msg.policy) })
        return this.checkCap()
      case 'pads':
        this.set({ pads: msg.list })
        return
      case 'padIdentified':
        if (this.identifyTimer) clearTimeout(this.identifyTimer)
        this.identifyTimer = null
        this.set({ padIdentify: msg.slot ? 'done' : 'notFound' })
        // Результат виден несколько секунд, потом снова обычная подсказка.
        this.identifyTimer = setTimeout(() => this.set({ padIdentify: undefined }), 8000)
        return
    }
  }

  /** Сопряжён ли Moonlight с хостом (по выводу `list`). Процесс отслеживается, чтобы отмена его закрывала. */
  private async isPaired(address: string, timeoutMs = 10_000): Promise<boolean> {
    this.listProc?.kill()
    const attempt = this.attempt
    await this.d.moonlight.prepare?.(address)
    if (attempt !== this.attempt) return false
    let proc: MoonlightProcess
    try {
      proc = this.d.moonlight.list(address)
    } catch (e) {
      this.log('moonlight list', e)
      return false
    }
    this.listProc = proc
    const timer = setTimeout(() => proc.kill(), timeoutMs)
    const code = await proc.exited
    clearTimeout(timer)
    if (this.listProc === proc) this.listProc = null
    return parseListOutput(code, proc.output?.() ?? [])
  }

  private startTimer(name: TimerName, ms: number, attempt: number, fn: () => void): void {
    this.clearTimer(name)
    this.timers[name] = setTimeout(() => {
      this.timers[name] = undefined
      if (attempt === this.attempt) fn()
    }, ms)
  }

  /**
   * Готовы к стриму: встаём в очередь запусков на хосте и ждём launchGo.
   * С автоподбором качества сначала замеряем канал (один раз за подключение).
   */
  private launch(attempt: number, address: string): void {
    this.clearTimer('pair')
    this.set({ phase: 'launching' })
    this.launchAddress = address
    // UDP до хоста нужен и без автоподбора: по пингам видно, забит ли канал.
    void this.ensureProbe(attempt, address)
    if (this.d.settings.get().stream.autoQuality && !this.measured) {
      this.measured = true
      void this.measure(attempt)
        .catch((e) => {
          // Замер — не повод не играть: запускаем с обычными настройками.
          this.log('measure failed', e)
          if (attempt === this.attempt) this.set({ measuring: false })
        })
        .then(() => {
          if (attempt === this.attempt && this.state.phase === 'launching') this.requestLaunch(attempt)
        })
      return
    }
    if (this.relaunching && this.wired && this.autoOn) {
      void this.checkUnplugged(attempt).then(() => {
        if (attempt === this.attempt && this.state.phase === 'launching') this.relaunch(attempt, address)
      })
      return
    }
    this.relaunch(attempt, address)
  }

  /** Новый запуск в той же игре: если канал изменился, сначала короткий замер. */
  private relaunch(attempt: number, address: string): void {
    const before = this.remeasureBelow
    this.remeasureBelow = 0
    if (before && this.relaunching && this.features.includes('udpProbe')) {
      void this.remeasureChannel(attempt, address, before)
        .catch((e) => this.log('channel measurement failed', e))
        .then(() => {
          if (attempt === this.attempt && this.state.phase === 'launching') this.requestLaunch(attempt)
        })
      return
    }
    this.requestLaunch(attempt)
  }

  private requestLaunch(attempt: number): void {
    this.send({ t: 'launchRequest' })
    // Ожидание своей очереди считается отдельно от запуска Moonlight.
    this.startTimer('queue', this.d.queueTimeoutMs ?? 120_000, attempt, () => {
      if (this.state.phase === 'launching' && !this.streamProc) this.fail('stream_timeout', 'launch queue timeout')
    })
  }

  /**
   * Запуск Moonlight по сигналу хоста. «Идёт трансляция» показываем, только когда хост подтвердил
   * подключение в Apollo (sessionState): Moonlight при ошибке не завершается, а висит с окном ошибки.
   */
  private async startStream(attempt: number): Promise<void> {
    if (attempt !== this.attempt || this.state.phase !== 'launching' || !this.launchAddress) return
    this.clearTimer('queue')
    // Прежний Moonlight ещё закрывается (отключение и сразу новое подключение): два окна одного клиента
    // с одним сертификатом мешают друг другу, ждём его выхода (не дольше нескольких секунд).
    if (this.closing) {
      await Promise.race([this.closing, new Promise((r) => setTimeout(r, 4500))])
      if (attempt !== this.attempt || this.state.phase !== 'launching') return
    }
    const address = this.launchAddress
    if (this.streamProc) {
      this.streamProc.kill()
      this.streamProc = null
    }
    // Moonlight знает хост по ID: без него он пошёл бы по прежнему адресу (moonlight/hosts.ts).
    await this.d.moonlight.prepare?.(address)
    if (attempt !== this.attempt || this.state.phase !== 'launching' || this.launchAddress !== address || this.streamProc) return
    const native = this.d.nativeResolution?.()
    this.syncAuto()
    const picked = this.effectiveStream(address)
    // Автоподбор ограничил разрешение (720p, 1080p): не больше экрана игрока и монитора хоста.
    const chosen = this.autoOn && this.auto && this.d.settings.get().stream.resolution === 'auto' ? { ...picked, resolution: fitResolution(picked.resolution, native, this.state.policy) } : picked
    const params = streamParams(chosen, native, this.state.policy)
    // Кодек «авто»: HEVC или AV1, если обе видеокарты умеют их аппаратно (AV1 — когда канал ограничивает качество).
    const constrained = !!params.bitrateKbps && !!params.size && params.bitrateKbps < 0.85 * naturalBitrate(params.size[0], params.size[1], params.fps)
    const codec = chooseCodec({
      setting: chosen.codec,
      host: this.state.policy?.encoder,
      client: this.decoderCaps,
      constrained,
      priority: this.mode(),
      yuv444: chosen.yuv444
    })
    let stream = codec === chosen.codec ? chosen : { ...chosen, codec }
    // «Как у хоста»: выравнивание кадров по режиму хоста (своё значение — когда режим выбран вручную).
    const mode = this.mode()
    if (chosen.priority === 'auto' && stream.framePacing !== CLIENT_TUNING[mode].framePacing) stream = { ...stream, framePacing: CLIENT_TUNING[mode].framePacing }
    if (mode !== this.state.mode) {
      this.set({ mode })
      this.log(`stream mode: ${mode}${chosen.priority === 'auto' ? ' (as the host)' : ''}`)
    }
    if (codec !== chosen.codec) this.log(`codec: ${codec}${constrained ? ' (bitrate below natural for the size: channel or host cap)' : ''}`)
    // Через ZeroTier Moonlight считает сеть локальной и взял бы пакеты по 1392 байта: ZeroTier порезал бы их
    // на два фрагмента. NetBird, Tailscale и другие сети на WireGuard — MTU 1280–1420: там пакет как в Radmin, 1024.
    // Размер, выбранный вручную, не трогаем.
    const via = this.d.linkKind?.(address)
    if (stream.packetSize === 0 && via === 'zerotier') {
      stream = { ...stream, packetSize: ZEROTIER_PACKET }
      this.log(`via ZeroTier: video packets of ${ZEROTIER_PACKET} bytes`)
    } else if (stream.packetSize === 0 && (via === 'netbird' || via === 'tailscale' || via === 'other')) {
      stream = { ...stream, packetSize: VPN_PACKET }
      this.log(`via ${via}: video packets of ${VPN_PACKET} bytes`)
    }
    const viaDirect = this.d.pathDirect?.(address)
    if (via !== this.state.via || viaDirect !== this.state.viaDirect) {
      this.set({ via, viaDirect })
      if (via) this.log(`network path: ${via}${viaDirect === undefined ? '' : viaDirect ? ' (direct)' : ' (relayed)'}`)
    }
    const startedAt = Date.now()
    let proc: MoonlightProcess
    try {
      proc = this.d.moonlight.stream(address, stream, native, this.state.policy)
    } catch (e) {
      // Антивирус или политика не дали запустить Moonlight, нет места на диске: без этого «Запуск» висел бы вечно.
      return this.fail('stream_failed', e instanceof Error ? e.message : String(e))
    }
    this.streamProc = proc
    this.relaunching = false
    this.set({
      active: {
        width: params.size?.[0] ?? 0,
        height: params.size?.[1] ?? 0,
        fps: params.fps,
        bitrateKbps: params.bitrateKbps ?? 0,
        auto: this.autoOn && !!this.auto,
        codec: codec !== 'auto' ? codec : undefined
      }
    })
    this.startNetWatch(attempt)
    void this.d
      .wifi?.()
      .then((wifi) => attempt === this.attempt && this.state.wifi !== wifi && this.set({ wifi }))
      .catch(() => undefined)
    this.streamStartedAt = startedAt
    let dropped = false
    proc.onLine?.((line) => {
      if (STREAM_DROPPED.test(line)) dropped = true
      const poor = parseConnectionStatus(line)
      if (poor !== undefined && attempt === this.attempt && this.streamProc === proc) this.onConnectionStatus(poor)
    })
    this.emit('streamProcess', proc.child?.pid)
    this.watchHung(attempt, proc)
    this.send({ t: 'sessionStarted' })
    this.startTimer('start', this.d.streamStartTimeoutMs ?? 45_000, attempt, () => {
      // Moonlight запущен, а хост так и не увидел подключение: скорее всего, окно ошибки Moonlight.
      if (this.state.phase === 'launching') this.fail('stream_timeout', this.d.moonlightLog?.(startedAt))
    })
    void proc.exited.then((code) => {
      // Таймеры трогаем только для текущего процесса: поздний выход старого Moonlight не должен их сбрасывать.
      if (attempt !== this.attempt || this.streamProc !== proc) return
      this.clearTimer('start')
      this.clearTimer('lost')
      if (this.hungTimer) clearInterval(this.hungTimer)
      this.hungTimer = null
      this.streamProc = null
      this.send({ t: 'sessionEnded' })
      this.onConnectionStatus(false, true)
      if (this.resuming) {
        // Перезапуск (качество, геймпад, сторож) во время обрыва: запустим, когда хост снова нас пустит.
        if (this.restartPending && this.launchAddress) return
        // Moonlight сам закончил трансляцию из-за того же обрыва: запустим снова, когда хост нас пустит.
        if (dropped && this.launchAddress && this.takeReconnect()) {
          this.log('Moonlight lost the connection during a signaling drop: relaunching when the host is back')
          this.restartPending = true
          this.set({ reconnecting: true })
          return
        }
        // Обрывов слишком много подряд: это ошибка связи, а не конец игры.
        if (dropped) return this.fail('connection_lost', this.d.moonlightLog?.(startedAt))
        // Игрок сам закрыл Moonlight, пока связь с хостом восстанавливалась: возвращаться больше незачем.
        this.log('Moonlight closed during a signaling drop: not coming back')
        this.teardown()
        return this.set({ ...CLEARED, phase: 'idle' })
      }
      // Соединение с хостом может уже закрываться: тогда запуск продолжится после возвращения (см. canResume).
      if (this.restartPending && this.launchAddress && this.ws) {
        // Перезапуск с новыми настройками: снова в очередь запусков, без нового одобрения.
        this.restartPending = false
        this.relaunching = true
        return this.launch(attempt, this.launchAddress)
      }
      this.restartPending = false
      // Moonlight потерял связь и закрылся: запускаем снова, без нового одобрения.
      if (dropped && this.state.phase === 'streaming' && this.launchAddress && this.ws) {
        if (!this.takeReconnect()) return this.fail('connection_lost', this.d.moonlightLog?.(startedAt))
        this.log('Moonlight lost the connection: reconnecting')
        this.set({ reconnecting: true })
        this.relaunching = true
        return this.launch(attempt, this.launchAddress)
      }
      if (this.state.phase === 'launching') {
        // Закрылся, так и не начав стрим: ошибка запуска (подробности — в логе Moonlight).
        return this.fail('stream_failed', [`exit ${code}`, this.d.moonlightLog?.(startedAt)].filter(Boolean).join('\n'))
      }
      // Стрим закончен, а соединение с хостом оставляем: «Подключиться снова» не потребует нового одобрения.
      this.set({ phase: 'ended', restarting: false, reconnecting: false })
      // Но не навсегда: открытое соединение занимает место у хоста.
      this.startTimer('idle', this.d.endedIdleMs ?? 10 * 60_000, attempt, () => {
        if (this.state.phase !== 'ended') return
        this.log('closing idle connection to the host')
        this.teardown()
      })
    })
  }

  /**
   * Сторож: окно Moonlight не отвечает 15 с подряд (зависло на декодере или драйвере) — перезапускаем
   * трансляцию сами (из бюджета автопереподключений), иначе игрок смотрел бы на застывший кадр.
   */
  private watchHung(attempt: number, proc: MoonlightProcess): void {
    if (this.hungTimer) clearInterval(this.hungTimer)
    this.hungTimer = null
    const isHung = this.d.isHung
    const pid = proc.child?.pid
    if (!isHung || !pid) return
    let count = 0
    this.hungTimer = setInterval(() => {
      if (attempt !== this.attempt || this.streamProc !== proc) return
      void isHung(pid)
        .then((hung) => {
          if (attempt !== this.attempt || this.streamProc !== proc) return
          // Считаем только во время игры: при запуске окно бывает занято загрузкой.
          if (this.state.phase !== 'streaming' || this.resuming) {
            count = 0
            return
          }
          count = hung ? count + 1 : 0
          if (count < 3 || this.state.phase !== 'streaming') return
          count = 0
          if (!this.takeReconnect()) return this.fail('stream_failed', 'Moonlight is not responding')
          this.log('Moonlight is not responding: restarting the stream')
          this.set({ reconnecting: true })
          this.restartPending = true
          // Зависшее окно не обработает WM_CLOSE: только kill.
          proc.kill()
        })
        .catch(() => undefined)
    }, this.d.hungCheckMs ?? 5000)
  }

  /**
   * Битрейт заметно выше потолка хоста (хост перераспределил канал, пока мы запускались или были без связи) —
   * перезапускаем трансляцию. Повышение потолка подхватится при следующем запуске: ради него игру не прерываем.
   * Запас 40%: второй игрок (20 → 15 Мбит/с) не перезапускает трансляцию первому, третий (→ 12) — уже да.
   */
  private checkCap(): void {
    const cap = this.state.policy?.maxBitrateKbps ?? 0
    const cur = this.state.active?.bitrateKbps ?? 0
    if (this.state.phase !== 'streaming' || this.resuming || cap <= 0 || cur <= cap * CAP_SLACK) return
    this.log(`host lowered the bitrate cap to ${cap} kbps: restarting the stream`)
    this.set({ capLowered: cap })
    this.restartStream(true)
  }

  private onSessionState(attempt: number, streaming: boolean): void {
    if (attempt !== this.attempt || !this.streamProc) return
    if (streaming) {
      this.clearTimer('start')
      this.clearTimer('lost')
      if (this.state.phase !== 'streaming' || this.state.restarting || this.state.reconnecting) {
        this.set({ phase: 'streaming', startedAt: this.state.startedAt ?? Date.now(), restarting: false, reconnecting: false })
        this.checkCap()
      }
      return
    }
    // Хост больше не видит стрим, а Moonlight ещё открыт (например, с окном «соединение потеряно»).
    // Сначала пробуем переподключиться сами (до 3 раз за 3 минуты), потом показываем ошибку.
    const onLost = (): void => {
      // Пока восстанавливается связь с хостом, судить рано: решим, когда он снова пришлёт состояние.
      if (this.resuming) return this.startTimer('lost', 4000, attempt, onLost)
      if (this.state.phase !== 'streaming') return
      if (this.ws?.readyState === WebSocket.OPEN && this.streamProc && this.takeReconnect()) {
        this.log('stream lost: reconnecting')
        this.set({ reconnecting: true })
        this.restartStream(true)
        return
      }
      this.fail('connection_lost', this.d.moonlightLog?.(this.streamStartedAt))
    }
    this.startTimer('lost', this.d.streamLostGraceMs ?? 8000, attempt, onLost)
  }

  /** Автопереподключение из общего бюджета (потеря потока, выход Moonlight, зависание). false — бюджет исчерпан. */
  private takeReconnect(): boolean {
    const now = Date.now()
    this.reconnects = this.reconnects.filter((t) => now - t < RECONNECT_WINDOW_MS)
    if (this.reconnects.length >= RECONNECT_BUDGET) return false
    this.reconnects.push(now)
    return true
  }

  private clearTimer(name: TimerName): void {
    const t = this.timers[name]
    if (t) clearTimeout(t)
    this.timers[name] = undefined
  }

  /** Moonlight сообщил о качестве связи. Плохую показываем сразу, нормальную — после паузы, чтобы не мигать. */
  private onConnectionStatus(poor: boolean, immediate = false): void {
    if (this.poorTimer) clearTimeout(this.poorTimer)
    this.poorTimer = null
    const apply = (v: boolean): void => {
      if (this.state.poorNetwork === v) return
      this.set({ poorNetwork: v })
      this.send({ t: 'netStatus', poor: v })
    }
    const now = Date.now()
    const open = this.poorSpans.length && this.poorSpans[this.poorSpans.length - 1].to === undefined
    if (poor && !open) this.poorSpans = [...this.poorSpans.filter((sp) => (sp.to ?? now) > now - 2 * POOR_WINDOW_MS), { from: now }]
    else if (!poor && open) this.poorSpans[this.poorSpans.length - 1].to = now
    if (poor) {
      this.scheduleAutoLower()
      if (this.autoRaiseTimer) clearTimeout(this.autoRaiseTimer)
      this.autoRaiseTimer = null
    } else {
      if (this.autoLowerTimer) clearTimeout(this.autoLowerTimer)
      this.autoLowerTimer = null
      if (!immediate) this.scheduleAutoRaise()
    }
    if (poor || immediate) return apply(poor)
    this.poorTimer = setTimeout(() => apply(false), this.d.poorNetworkClearMs ?? 6000)
  }

  /**
   * Автоподбор: Moonlight 15 с подряд теряет кадры — снижаем качество на ступень (не чаще раза в минуту).
   * Короткий всплеск потерь лучше переждать: перезапуск трансляции — это несколько секунд чёрного экрана.
   */
  private scheduleAutoLower(): void {
    if (this.autoLowerTimer || !this.d.settings.get().stream.autoQuality) return
    const attempt = this.attempt
    this.autoLowerTimer = setTimeout(() => {
      this.autoLowerTimer = null
      if (attempt !== this.attempt || !this.state.poorNetwork || this.state.phase !== 'streaming' || this.lowerUseless || !this.autoOn) return
      if (Date.now() - this.lastAutoLower < 60_000) return this.scheduleAutoLower()
      this.lowerQuality('poor connection', this.tuning().lowerFactor, true)
    }, this.d.autoLowerAfterMs ?? this.tuning().lowerAfterMs)
  }

  /**
   * Снизить качество на ступень и перезапустить трансляцию. remember — запомнить, что канал до хоста упирался:
   * только при потерях у Moonlight. Очередь бывает и не из-за канала (хост загружен игрой), и ошибка в памяти
   * занижала бы качество следующих подключений.
   */
  private lowerQuality(reason: string, factor: number, remember: boolean): boolean {
    if (remember && this.lowerUseless) return false
    const base = this.d.settings.get().stream
    const active = this.state.active?.bitrateKbps ?? 0
    const cur = this.auto ?? { resolution: base.resolution, fps: base.fps, bitrateKbps: active || base.bitrateKbps }
    // Шаг — от битрейта, который идёт на самом деле: потолок хоста мог опустить его ниже подобранного,
    // и «снижение» оказалось бы перезапуском на том же битрейте.
    const from = active > 0 && (cur.bitrateKbps <= 0 || active < cur.bitrateKbps) ? { ...cur, bitrateKbps: active } : cur
    // Потери намного выше надёжного битрейта: сразу до него, а подниматься потом — не к тому, на чём сломалось.
    const high = remember && from.bitrateKbps * factor > SAFE_KBPS
    const next = high ? profileForBitrate(SAFE_KBPS, base) : lowerProfile(from, base, factor)
    if (!next) return false
    if (high) {
      const goal = Math.floor((from.bitrateKbps * factor) / 500) * 500
      if (!this.measuredAuto || this.measuredAuto.bitrateKbps > goal) this.measuredAuto = profileForBitrate(goal, base)
    }
    const now = Date.now()
    // Снижение из-за потерь: через полторы минуты проверим, стало ли их меньше (см. checkLowerHelped).
    this.lowerCheck = remember
      ? { at: now, poorMs: poorMsWithin(this.poorSpans, now), prev: cur, prevMemory: this.launchAddress ? this.d.settings.get().netMemory[this.launchAddress] : undefined }
      : null
    // Замера не было (не удался): вернуться потом можно хотя бы к тому, с чем начали.
    if (!this.measuredAuto) this.measuredAuto = cur
    this.auto = next
    this.lastAutoLower = Date.now()
    // Потери на прежнем битрейте к новому отношения не имеют.
    this.poorSpans = []
    this.log(`auto quality (${reason}): lowering to ${next.resolution} ${next.fps}fps ${next.bitrateKbps}kbps`)
    if (remember && this.launchAddress) this.d.settings.rememberNet(this.launchAddress, { kbps: next.bitrateKbps, at: Date.now(), limited: true })
    this.cleanSince = 0
    this.cleanSaved = false
    this.set({ autoLowered: true })
    this.restartStream()
    return true
  }

  /**
   * Автоподбор: качество снижали из-за плохой связи, а теперь она несколько минут хорошая —
   * возвращаем замеренное качество (не чаще чем через 10 минут после снижения).
   */
  private scheduleAutoRaise(): void {
    if (this.autoRaiseTimer || !(this.state.autoLowered || this.memoryLimited) || !this.measuredAuto || !this.autoOn) return
    const attempt = this.attempt
    this.autoRaiseTimer = setTimeout(() => {
      this.autoRaiseTimer = null
      if (attempt !== this.attempt || this.state.poorNetwork || this.state.congested || this.state.phase !== 'streaming' || !this.measuredAuto || !this.autoOn) return
      if (Date.now() - this.lastAutoLower < 10 * 60_000) return this.scheduleAutoRaise()
      this.auto = this.measuredAuto
      this.memoryLimited = false
      // Новый битрейт ещё не проверен: память о канале поправится, когда он продержится несколько минут.
      this.cleanSince = 0
      this.cleanSaved = false
      this.set({ autoLowered: false })
      // Потолок хоста не даёт подняться: перезапуск ничего бы не изменил, качество вернётся при следующем запуске.
      const cap = this.state.policy?.maxBitrateKbps ?? 0
      const target = cap > 0 ? Math.min(this.measuredAuto.bitrateKbps, cap) : this.measuredAuto.bitrateKbps
      if (target <= (this.state.active?.bitrateKbps ?? 0)) return this.log('auto quality: connection is stable again, but the host cap leaves nothing to raise')
      this.log('auto quality: connection is stable again, back to the measured quality')
      this.restartStream()
    }, this.d.autoRaiseAfterMs ?? this.tuning().raiseAfterMs)
  }

  /** Канал ровный и прямой, замер подтверждён: действует широкий потолок хоста (wideCapKbps). */
  private wide = false

  /** Условия хоста с учётом широкого потолка. Пришёл второй игрок — хост его больше не даёт, и потолок обычный. */
  private widen(p: StreamPolicy): StreamPolicy {
    return this.wide && p.wideCapKbps && p.maxBitrateKbps > 0 ? { ...p, maxBitrateKbps: Math.max(p.maxBitrateKbps, Math.min(p.wideCapKbps, this.net().wideKbps)) } : p
  }

  /** Игрок подключён кабелем (узнаём перед замером). Неизвестно — считаем, что Wi-Fi. */
  private wired = false

  /** Условия хоста как есть, без широкого потолка (widen). */
  private hostPolicy: StreamPolicy | null = null

  /** Кабель вынули посреди игры, и мы на Wi-Fi: настройки для кабеля (доля, широкий потолок) больше не подходят, канал мерим заново. */
  private async checkUnplugged(attempt: number): Promise<void> {
    const wifi = await this.d.wifi?.().catch(() => undefined)
    if (attempt !== this.attempt || wifi !== true) return
    const was = this.net()
    this.wired = false
    const now = this.net()
    if (was.maxShare === now.maxShare && was.wideKbps === now.wideKbps) return
    this.log('the cable is unplugged: measuring the channel over Wi-Fi')
    this.wide = false
    this.channel = null
    if (this.hostPolicy) this.set({ policy: this.hostPolicy })
    this.remeasureBelow ||= this.state.active?.bitrateKbps ?? 0
  }

  private net(address = this.launchAddress): NetTuning {
    return netTuning(address ? this.d.linkKind?.(address) : undefined, this.wired)
  }

  /**
   * До какого широкого потолка мерить канал (0 — только до обычного). Нужен прямой путь: NetBird и Tailscale сообщают о нём,
   * Radmin — нет, но его ретранслятор виден в замере (неровный канал).
   */
  private wideCap(address: string): number {
    const direct = this.d.pathDirect?.(address)
    if (this.mode() === 'stable' || !(direct === true || (direct === undefined && this.d.linkKind?.(address) === 'radmin'))) return 0
    return Math.min(this.state.policy?.wideCapKbps ?? 0, this.net(address).wideKbps)
  }

  /** Предел доли канала для сети, через которую идём к хосту (NET_TUNING). */
  private maxShare(): number {
    return this.net().maxShare
  }

  /** Режим трансляции: свой или хоста («Как у хоста»). */
  private mode(): StreamPriority {
    return clientMode(this.d.settings.get().stream.priority, this.state.policy?.mode)
  }

  /** Автоподбор включён сейчас: игрок мог выключить его посреди игры. */
  private get autoOn(): boolean {
    return this.d.settings.get().stream.autoQuality
  }

  /**
   * Перед запуском Moonlight: автоподбор выключили — его снижения больше не действуют; сменился режим —
   * доля канала под видео другая («Стабильно» берёт меньше, «Качество» больше), битрейт пересчитывается по прежнему замеру.
   */
  private syncAuto(): void {
    if (!this.autoOn) {
      if (this.measuredAuto) this.auto = this.measuredAuto
      this.memoryLimited = false
      this.lowerCheck = null
      if (this.state.autoLowered) this.set({ autoLowered: false })
      return
    }
    const ch = this.channel
    const mode = this.mode()
    if (!ch || ch.mode === mode || !this.auto || !this.probeKbps) return
    ch.mode = mode
    const s = this.d.settings.get().stream
    let cap = this.state.policy?.maxBitrateKbps ?? 0
    // «Стабильно» — без широкого потолка: там важнее запас.
    if (mode === 'stable' && this.wide && cap > 0) cap = Math.min(cap, AUTO_BITRATE_CAP_MAX)
    const fromChannel = bitrateForCapacity(ch.capacityKbps, ch.fec, mode, ch.uneven, this.maxShare())
    const next = cap > 0 ? Math.min(fromChannel, cap) : fromChannel
    const ratio = next / this.probeKbps
    this.probeKbps = next
    if (ratio === 1) return
    this.measuredAuto = profileForBitrate(next, s)
    // Уже снижали (потери, память о канале) — сохраняем ту же долю, но не выше нового замера.
    this.auto = profileForBitrate(Math.min(next, Math.max(MIN_BITRATE, Math.round((this.auto.bitrateKbps * ratio) / 500) * 500)), s)
    this.log(`auto quality: ${this.auto.bitrateKbps} kbps for the ${mode} mode`)
  }

  private tuning(): ClientTuning {
    return CLIENT_TUNING[this.mode()]
  }

  /** Настройки трансляции для этого хоста: автоподбор, своё качество хоста или общие настройки. */
  private effectiveStream(address: string): StreamSettings {
    const s = this.d.settings.get()
    if (this.autoOn && this.auto) return { ...s.stream, ...this.auto }
    return { ...s.stream, ...(s.hostQuality[address] ?? {}) }
  }

  /**
   * Замер канала перед первым запуском: по UDP ступенями, как идёт само видео (новый хост), иначе по TCP.
   * Стартовый битрейт — меньшее из замера и памяти о прошлых подключениях к этому хосту
   * (после проблем поднимаемся осторожно, на 15% за подключение).
   */
  private async measure(attempt: number): Promise<void> {
    this.set({ measuring: true })
    const address = this.launchAddress
    const s = this.d.settings.get().stream
    let cap = this.state.policy?.maxBitrateKbps ?? 0
    const fec = this.state.policy?.fecPercent ?? 20
    let probeKbps: number | undefined
    let speedMbps: number | undefined
    if (address) await this.d.settlePath?.(address, () => attempt !== this.attempt).catch((e) => this.log('path wait failed', e))
    if (attempt !== this.attempt) return
    this.wired = (await this.d.wifi?.().catch(() => undefined)) === false
    if (attempt !== this.attempt) return
    const wideCap = address && cap > 0 ? this.wideCap(address) : 0
    const udp = address && this.features.includes('udpProbe') ? await this.measureUdp(attempt, address, Math.max(cap, wideCap), fec).catch((e) => (this.log('udp probe failed', e), null)) : null
    if (attempt !== this.attempt) return
    if (udp) {
      // Пока мерили, мог прийти второй игрок: тогда wideCapKbps в условиях уже нет.
      // Случайные потери Wi-Fi (randomLoss) не мешают: на WireGuard они от битрейта не зависят.
      this.wide = wideCap > cap && !!udp.confirmed && !isUneven(udp)
      if (this.wide && this.state.policy) {
        this.set({ policy: this.widen(this.state.policy) })
        cap = this.state.policy.maxBitrateKbps
      }
      const fromChannel = bitrateForCapacity(udp.capacityKbps, fec, this.mode(), udp.uneven, this.maxShare())
      probeKbps = cap > 0 ? Math.min(fromChannel, cap) : fromChannel
      speedMbps = udp.capacityKbps / 1000
      this.channel = { capacityKbps: udp.capacityKbps, fec, uneven: !!udp.uneven, mode: this.mode() }
      this.send({ t: 'probeResult', capacityKbps: udp.capacityKbps, saturated: udp.saturated })
      this.set({ probe: { kind: 'udp', saturated: udp.saturated, baseLossPct: udp.baseLossPct, uneven: udp.uneven, confirmed: udp.confirmed } })
      const step = (x: StepResult): string => `${Math.round(x.rateKbps / 100) / 10}:${Math.round(x.loss * 100)}%/${x.queueMs}ms`
      const steps = udp.steps.map(step).join(' ')
      const spread = udp.steps[0]?.spreadMs ? `, spread ${udp.steps[0].spreadMs} ms` : ''
      const retry = udp.retried ? `; retried, first try ${Math.round((udp.firstKbps ?? 0) / 100) / 10} Mbit/s` : ''
      const confirm = udp.confirms?.length ? `; hold 2 s ${udp.confirms.map(step).join(' ')} ${udp.confirmed ? 'ok' : 'failed'}` : ''
      this.log(
        `udp probe: ${speedMbps.toFixed(1)} Mbit/s${udp.saturated ? '' : ' or more'} (base loss ${udp.baseLossPct}%${spread}; ${steps}${udp.repeatedKbps ? `; ${(udp.repeatedKbps / 1000).toFixed(1)} repeated after losses without a queue` : ''}${retry}${confirm})${udp.uneven ? ' uneven channel,' : ''} -> ${probeKbps} kbps`
      )
    } else {
      const mbps = await this.measureTcp(attempt)
      if (attempt !== this.attempt) return
      if (mbps && mbps > 0) {
        probeKbps = autoProfile(mbps, s, cap).bitrateKbps
        speedMbps = mbps
        this.set({ probe: { kind: 'tcp', saturated: false } })
        this.log(`speed test (tcp): ${mbps.toFixed(1)} Mbit/s -> ${probeKbps} kbps`)
      }
    }
    this.probeKbps = probeKbps
    const mem = address ? this.d.settings.get().netMemory[address] : undefined
    const start = startBitrate(probeKbps, mem, Date.now())
    if (start !== undefined) {
      this.auto = profileForBitrate(cap > 0 ? Math.min(start, cap) : start, s)
      // Подъём в этой же игре — до замера, а не до памяти: память только задаёт осторожный старт.
      this.measuredAuto = probeKbps !== undefined ? profileForBitrate(cap > 0 ? Math.min(probeKbps, cap) : probeKbps, s) : this.auto
      this.memoryLimited = probeKbps !== undefined && start < probeKbps
      if (probeKbps === undefined || start < probeKbps) this.log(`auto quality: last time this host needed ${mem?.kbps} kbps, starting at ${this.auto.bitrateKbps}`)
      this.log(`auto quality: ${this.auto.resolution} ${this.auto.fps}fps ${this.auto.bitrateKbps}kbps`)
    }
    this.set({ measuring: false, speedMbps: speedMbps ? Math.round(speedMbps) : undefined, relaySuspect: relaySuspect(this.rttSamples, speedMbps) })
  }

  /** UDP-сокет до хоста (один на подключение): токен по сигнальному соединению, затем регистрация по UDP. */
  private ensureProbe(attempt: number, address: string): Promise<ProbeClient | null> {
    if (!this.features.includes('udpProbe')) return Promise.resolve(null)
    if (this.probeClient) return Promise.resolve(this.probeClient)
    if (this.probeOpening) return this.probeOpening
    const opening = new Promise<ProbeClient | null>((resolve) => {
      const timer = setTimeout(() => {
        // Ожидание могло уже принадлежать новому соединению.
        if (this.tokenWaiter === waiter) this.tokenWaiter = null
        resolve(null)
      }, 4000)
      const waiter = (token: string, port: number): void => {
        clearTimeout(timer)
        if (this.tokenWaiter === waiter) this.tokenWaiter = null
        if (!token || attempt !== this.attempt) return resolve(null)
        const pc = new ProbeClient(address, port, token)
        void pc.start().then((ok) => {
          if (!ok || attempt !== this.attempt || this.probeOpening !== opening) {
            if (!ok) this.log('udp to the host does not get through (probe registration timed out)')
            pc.close()
            return resolve(null)
          }
          this.probeClient = pc
          this.watch.reset()
          pc.startPings(this.d.pingIntervalMs ?? 200, (rtt) => this.watch.add(performance.now(), rtt))
          resolve(pc)
        })
      }
      this.tokenWaiter = waiter
      this.send({ t: 'probeOpen' })
    }).finally(() => {
      if (this.probeOpening === opening) this.probeOpening = null
    })
    this.probeOpening = opening
    return opening
  }

  private closeProbe(): void {
    this.probeOpening = null
    this.tokenWaiter = null
    for (const w of this.stepWaiters.values()) w(null)
    this.stepWaiters.clear()
    this.probeClient?.close()
    this.probeClient = null
  }

  private async measureUdp(attempt: number, address: string, cap: number, fec: number): Promise<ProbeOutcome | null> {
    const pc = await this.ensureProbe(attempt, address)
    if (!pc || attempt !== this.attempt) return null
    const ask: AskStep = (id, kbps, ms) =>
      new Promise((resolve) => {
        const timer = setTimeout(() => {
          this.stepWaiters.delete(id)
          resolve(null)
        }, ms + 4000)
        this.stepWaiters.set(id, (r) => {
          clearTimeout(timer)
          resolve(r)
        })
        this.send({ t: 'probeStep', id, kbps, ms })
      })
    // Пакеты ступеней (десятки тысяч отметок времени) после замера не нужны: сокет живёт всю игру ради пингов.
    return measureChannel(pc, ask, probeTarget(cap, fec), () => attempt !== this.attempt || this.probeClient !== pc, {
      share: (uneven) => videoShare(this.mode(), uneven, this.maxShare()),
      retryPauseMs: this.d.probeRetryPauseMs
    }).finally(() => pc.clearSteps())
  }

  /**
   * Раз в секунду во время игры: забит ли канал (по UDP-пингам) и не пора ли запомнить битрейт удачным.
   * Перегрузка видна раньше потерь у Moonlight — снижаем качество, пока игра ещё не начала дёргаться.
   */
  private startNetWatch(attempt: number): void {
    if (this.netTimer) return
    this.cleanSince = 0
    this.cleanSaved = false
    this.netTimer = setInterval(() => {
      if (attempt !== this.attempt) return
      const now = performance.now()
      const playing = this.state.phase === 'streaming' && !this.state.restarting && !this.state.reconnecting && !this.resuming && !!this.streamProc
      let congested = false
      let queueMs: number | undefined
      if (this.probeClient) {
        queueMs = Math.round(this.watch.current(now).queueMs)
        // Кадры уже теряются и очередь выросла — канал точно забит: ждать все 8 с незачем.
        if (playing) congested = this.watch.congested(now, this.state.poorNetwork ? FULL_HOLD_MS : undefined)
        else this.watch.clearHold()
      }
      if (queueMs !== this.state.queueMs || congested !== !!this.state.congested) this.set({ queueMs, congested })
      if (congested !== this.congestionSent) {
        this.congestionSent = congested
        this.send({ t: 'netCongestion', on: congested })
        this.log(congested ? `network congested (queue ${queueMs} ms)` : 'network congestion cleared')
      }
      if (playing) this.checkSpikes(attempt, now)
      if (!playing) return
      if (this.checkReturned(now)) return
      this.checkPoorShare()
      if (congested) {
        if (this.autoRaiseTimer) clearTimeout(this.autoRaiseTimer)
        this.autoRaiseTimer = null
        this.lowerForCongestion()
      } else if (!this.state.poorNetwork) {
        this.scheduleAutoRaise()
      }
      this.trackClean(congested || !!this.state.poorNetwork)
    }, 1000)
  }

  private returnedAt = -Infinity

  /**
   * Связь пропадала дольше RETURN_MIN_MS и вернулась (по нашим пингам). Moonlight сам так быстро не оживёт: его управляющий
   * канал повторяет запросы всё реже и через 10 с сдаётся — на замере (обрыв 6 с, 2026-12-24) картинка стояла ещё
   * 16 с после возвращения сети. Перезапускаем трансляцию сразу.
   */
  private checkReturned(now: number): boolean {
    if (now - this.returnedAt < 15_000) return false
    const gap = this.watch.returned(now, RETURN_MIN_MS)
    if (gap === undefined) return false
    this.returnedAt = now
    return this.restartAfterGap(gap)
  }

  /** Перезапустить трансляцию после обрыва длиной gap мс, если сама она его пережить не могла. */
  private restartAfterGap(gap: number): boolean {
    if (gap < RETURN_MIN_MS || this.state.phase !== 'streaming' || !this.streamProc) return false
    // Трансляция запущена уже после обрыва: её он не касался.
    if (Date.now() - this.streamStartedAt < gap) return false
    if (!this.takeReconnect()) return false
    this.log(`network came back after ${(gap / 1000).toFixed(1)} s: restarting the stream`)
    this.set({ reconnecting: true })
    return this.restartStream(true)
  }

  private spikeCheckAt = -Infinity

  /** Последнее снижение из-за потерь: когда, сколько плохой связи было за минуту до него, с чего снижали. */
  private lowerCheck: { at: number; poorMs: number; prev: QualityProfile; prevMemory?: NetMemoryEntry } | null = null
  /** Снижение не уменьшило потери: дело не в битрейте (Wi-Fi теряет пачки), дальше по потерям не снижаем. */
  private lowerUseless = false

  /**
   * Через LOWER_CHECK_MS после снижения из-за потерь: если плохой связи за последнюю минуту не меньше чем
   * LOWER_HELPED от той, что была до снижения, — потери не от битрейта. На Wi-Fi ноутбука (2026-12-16) кадры
   * терялись одинаково на 2,5 и на 5,5 Мбит/с: снижение только портило картинку. Возвращаем прежнее качество
   * (один перезапуск), не запоминаем канал «узким» и больше в этом подключении по потерям не снижаем.
   */
  private checkLowerHelped(): void {
    const c = this.lowerCheck
    if (!c || !this.autoOn) return
    const now = Date.now()
    if (now - c.at < (this.d.lowerCheckMs ?? LOWER_CHECK_MS)) return
    this.lowerCheck = null
    const after = poorMsWithin(this.poorSpans, now)
    if (after < c.poorMs * LOWER_HELPED) return
    this.lowerUseless = true
    // Ровный прямой канал NetBird или Tailscale (wide) — исключение: там потери Wi-Fi от битрейта не зависят (серия
    // 2026-12-24: 1,6% кадров на 20 Мбит/с и 1,9% на 40), и оставаться на 20 — терять чёткость зря.
    if (c.prev.bitrateKbps > SAFE_KBPS && !(this.wide && this.net().lossIndependent)) {
      // Терялось и на высоком, и на надёжном битрейте: линия плохая, но возвращаться к высокому тем более незачем.
      this.log(`auto quality: lowering did not help (poor ${Math.round(c.poorMs / 1000)} s a minute before, ${Math.round(after / 1000)} s after), staying at ${this.auto?.bitrateKbps} kbps`)
      this.set({ lossNotBitrate: true })
      return
    }
    if (this.launchAddress) this.d.settings.rememberNet(this.launchAddress, c.prevMemory ?? null)
    this.log(`auto quality: lowering did not help (poor ${Math.round(c.poorMs / 1000)} s a minute before, ${Math.round(after / 1000)} s after): losses are not from the bitrate, back to ${c.prev.bitrateKbps} kbps`)
    this.auto = c.prev
    // Цель подъёма опускали до 70% от того, на чём терялось: битрейт ни при чём — цель прежняя.
    if (this.measuredAuto && this.measuredAuto.bitrateKbps < c.prev.bitrateKbps) this.measuredAuto = c.prev
    this.lastAutoLower = now
    this.poorSpans = []
    this.set({ autoLowered: !!this.measuredAuto && c.prev.bitrateKbps < this.measuredAuto.bitrateKbps, lossNotBitrate: true })
    this.restartStream()
  }

  /**
   * Moonlight теряет кадры короткими эпизодами, но часто: за последнюю минуту плохой связи в сумме не меньше,
   * чем режим ждёт подряд (8–20 с), — снижаем качество на ступень (не чаще раза в минуту).
   */
  private checkPoorShare(): void {
    this.checkLowerHelped()
    if (this.lowerUseless) return
    if (!this.poorSpans.length) return
    if (!this.d.settings.get().stream.autoQuality) return
    const now = Date.now()
    if (now - this.lastAutoLower < 60_000) return
    const need = this.d.autoLowerAfterMs ?? this.tuning().lowerAfterMs
    const poorMs = poorMsWithin(this.poorSpans, now)
    if (poorMs < need) return
    if (this.autoLowerTimer) clearTimeout(this.autoLowerTimer)
    this.autoLowerTimer = null
    this.lowerQuality(`repeated poor connection, ${Math.round(poorMs / 1000)} s in a minute`, this.tuning().lowerFactor, true)
  }

  /**
   * Пинг до хоста скачет (несколько всплесков за минуту): говорим игроку и выясняем причину —
   * 10 с пингуем интернет: скачет и он — дело в линии игрока (Wi-Fi, загрузки), иначе — в пути через сеть.
   * Не чаще раза в 5 минут.
   */
  private checkSpikes(attempt: number, now: number): void {
    if (now - this.spikeCheckAt < 5 * 60_000) return
    const sp = this.watch.spikes(now)
    if (!sp) return
    this.spikeCheckAt = now
    this.set({ pingSpikes: { maxMs: sp.maxMs, count: sp.count, at: Date.now() } })
    this.log(`ping spikes to host: ${sp.count} in a minute, up to ${sp.maxMs} ms`)
    void this.d
      .internetSample?.(10)
      .then((net) => {
        if (attempt !== this.attempt || !this.state.pingSpikes || !net) return
        const lineBad = net.lost === net.sent || net.spikes >= 2 || net.maxMs - net.medianMs > 150
        this.set({ pingSpikes: { ...this.state.pingSpikes, cause: lineBad ? 'line' : 'route' } })
        this.log(`ping spikes cause: ${lineBad ? 'player line (internet spikes too)' : 'network path (internet is stable)'}; internet med ${net.medianMs} max ${net.maxMs} lost ${net.lost}/${net.sent}`)
      })
      .catch(() => undefined)
  }

  /**
   * Канал забит и Moonlight теряет кадры (канал упал посреди игры): снижаем вдвое и, раз трансляция всё равно
   * перезапускается, тут же заново мерим канал (remeasureChannel) — иначе спускались бы ступенями раз в минуту.
   *
   * Только очередь, без потерь, 8 с подряд: снижаем битрейт (×0,75) — не больше одного раза за подключение и не раньше чем
   * через минуту после прошлого снижения. Очередь бывает и не из-за нашего потока (кто-то качает в той же сети,
   * ретранслятор, Wi-Fi), и снижать её раз за разом — значит перезапускать игру без пользы. Дальше — только
   * по потерям у Moonlight.
   */
  private lowerForCongestion(): void {
    if (!this.d.settings.get().stream.autoQuality) return
    const full = !!this.state.poorNetwork
    if (Date.now() - this.lastAutoLower < (this.d.congestionLowerGapMs ?? (full ? 25_000 : 60_000))) return
    if (this.delayLowers >= (full ? 3 : 1)) return
    const before = this.state.active?.bitrateKbps ?? 0
    if (!this.lowerQuality(full ? 'channel is full, frames are lost' : 'congestion', full ? 0.5 : 0.75, false)) return
    this.delayLowers++
    if (full && before > 0) this.remeasureBelow = before
  }

  /** Канал упал посреди игры: при перезапуске измерить его заново. Значение — битрейт, на котором он забился. */
  private remeasureBelow = 0

  /** Быстрый замер между остановкой и новым запуском трансляции (~5 с). Не удался — остаётся снижение вдвое. */
  private async remeasureChannel(attempt: number, address: string, before: number): Promise<void> {
    const fec = this.state.policy?.fecPercent ?? 20
    const udp = await this.measureUdp(attempt, address, before, fec)
    if (attempt !== this.attempt || !udp || !this.autoOn) return
    const kbps = bitrateForCapacity(udp.capacityKbps, fec, this.mode(), udp.uneven, this.maxShare())
    // Не выше ¾ прежнего, даже если канал уже ожил: только что он не справлялся. Подъём — потом, как обычно.
    const next = Math.min(kbps, Math.max(MIN_BITRATE, Math.round((before * 0.75) / 500) * 500))
    const s = this.d.settings.get().stream
    this.auto = profileForBitrate(next, s)
    if (!this.channel) {
      // Путь другой (сеть, Wi-Fi вместо кабеля): и подниматься потом — к тому, что держит он, а не прежний.
      const cap = this.state.policy?.maxBitrateKbps ?? 0
      this.probeKbps = cap > 0 ? Math.min(kbps, cap) : kbps
      this.measuredAuto = profileForBitrate(this.probeKbps, s)
      this.channel = { capacityKbps: udp.capacityKbps, fec, uneven: !!udp.uneven, mode: this.mode() }
    }
    this.log(`channel measured again: ${(udp.capacityKbps / 1000).toFixed(1)} Mbit/s -> ${next} kbps`)
  }

  /**
   * Память о канале до хоста: если связь несколько минут шла без проблем на битрейте выше запомненного
   * «предела», предел поднимается. Когда запуск уже не ограничен памятью (битрейт не ниже замера), предела больше нет.
   */
  private trackClean(trouble: boolean): void {
    const now = Date.now()
    if (trouble) {
      this.cleanSince = 0
      this.cleanSaved = false
      return
    }
    if (!this.cleanSince) this.cleanSince = now
    if (this.cleanSaved || now - this.cleanSince < (this.d.netCleanMs ?? 180_000)) return
    this.cleanSaved = true
    const address = this.launchAddress
    const kbps = this.state.active?.bitrateKbps ?? 0
    if (!address || !kbps || !this.state.active?.auto) return
    const mem = this.d.settings.get().netMemory[address]
    if (!mem?.limited || now - mem.at > NET_MEMORY_TTL_MS) return
    const free = this.probeKbps !== undefined && kbps >= this.probeKbps
    if (kbps <= mem.kbps && !free) return
    this.log(`network memory: ${kbps} kbps went fine${free ? ' (no longer limited)' : ''}`)
    // Время записи не обновляем: память о проблемах истекает через 14 дней после них, а не после удачной игры.
    this.d.settings.rememberNet(address, { kbps: Math.max(kbps, mem.kbps), at: mem.at, limited: !free })
  }

  /** Замер по TCP (старый хост без UDP-замера): хост присылает несколько мегабайт, считаем время прихода. */
  private measureTcp(attempt: number): Promise<number | undefined> {
    return new Promise<number | undefined>((resolve) => {
      const finish = (mbps?: number): void => {
        clearTimeout(timer)
        this.speed = null
        resolve(attempt === this.attempt ? mbps : undefined)
      }
      // Старый хост не отвечает на замер: через несколько секунд стартуем с обычными настройками.
      const timer = setTimeout(() => finish(this.speedResult()), this.d.speedTestTimeoutMs ?? 6000)
      this.speed = { bytes: 0, first: 0, last: 0, firstBytes: 0, sentAt: performance.now(), done: finish }
      this.send({ t: 'speedTest' })
    })
  }

  private onSpeedChunk(chunk: Buffer): void {
    const sp = this.speed
    if (!sp) return
    const now = performance.now()
    if (!sp.first) {
      // Первый кусок не считаем: в нём задержка сети, а не скорость.
      sp.first = now
      sp.firstBytes = chunk.length
    }
    sp.bytes += chunk.length
    sp.last = now
  }

  private speedResult(): number | undefined {
    const sp = this.speed
    if (!sp || sp.last <= sp.first) return undefined
    const bytes = sp.bytes - sp.firstBytes
    if (bytes < 256 * 1024) return undefined
    // Куски могут прийти одной пачкой (занятый процесс, склеенные чтения TCP): тогда время между первым
    // и последним почти нулевое. Берём и время от запроса за вычетом задержки — оценка будет скромнее.
    const rtt = this.rttSamples.length ? [...this.rttSamples].sort((a, b) => a - b)[this.rttSamples.length >> 1] : 0
    const elapsed = Math.max(sp.last - sp.first, sp.last - sp.sentAt - rtt, 50)
    return (bytes * 8) / (elapsed / 1000) / 1e6
  }

  private onSpeedEnd(bytes: number): void {
    const sp = this.speed
    if (!sp?.done) return
    sp.done(bytes > 0 ? this.speedResult() : undefined)
  }

  /** «Какой геймпад мой»: хост ждёт нажатия на геймпаде игрока (до 10 с). */
  identifyPad(): void {
    if (!this.admittedAt || this.state.padIdentify === 'waiting') return
    this.set({ padIdentify: 'waiting' })
    this.send({ t: 'identifyPad' })
    if (this.identifyTimer) clearTimeout(this.identifyTimer)
    this.identifyTimer = setTimeout(() => this.state.padIdentify === 'waiting' && this.set({ padIdentify: 'notFound' }), 13_000)
  }

  /** Игрок просит у хоста ввод, который тот выключил. */
  requestInput(perms: Partial<InputPerms>): void {
    if (!this.admittedAt || this.state.inputRequest === 'pending') return
    const want: InputPerms = { keyboard: !!perms.keyboard, mouse: !!perms.mouse, gamepad: !!perms.gamepad }
    if (!want.keyboard && !want.mouse && !want.gamepad) return
    if (this.inputRequestTimer) clearTimeout(this.inputRequestTimer)
    this.set({ inputRequest: 'pending' })
    this.send({ t: 'inputRequest', perms: want })
    // Хост может так и не ответить: через минуту кнопку можно нажать снова.
    this.inputRequestTimer = setTimeout(() => this.set({ inputRequest: undefined }), 60_000)
  }

  private sendPrefs(): void {
    this.send({ t: 'prefs', muteChat: this.d.settings.get().stream.muteHostChat, selfOff: this.selfOff })
  }

  /** Игрок выключает (или включает) себе клавиатуру, мышь или геймпад. Хост применяет это сразу. */
  setSelfOff(patch: Partial<InputPerms>): void {
    const pick = (k: keyof InputPerms): boolean => (typeof patch[k] === 'boolean' ? (patch[k] as boolean) : this.selfOff[k])
    this.selfOff = { keyboard: pick('keyboard'), mouse: pick('mouse'), gamepad: pick('gamepad') }
    this.set({ selfOff: this.selfOff })
    this.sendPrefs()
  }

  /** Настройки игрока поменялись (например, «не слышать Discord хоста»): сообщаем хосту. */
  prefsChanged(): void {
    if (this.admittedAt) this.sendPrefs()
  }

  /** PID окна трансляции Moonlight (для громкости и меню Alt+Q). */
  get streamPid(): number | undefined {
    return this.streamProc?.child?.pid
  }

  /** Перезапуск трансляции с текущими настройками (быстрые настройки качества). Одобрение хоста не нужно. */
  restartStream(silent = false): boolean {
    if (this.state.phase !== 'streaming' || !this.streamProc || !this.launchAddress) return false
    this.restartPending = true
    if (!silent) this.set({ restarting: true })
    const proc = this.streamProc
    if (proc.close) proc.close()
    else proc.kill()
    return true
  }

  /**
   * Переподключить геймпады: двойной или зависший геймпад. Виртуальные геймпады у хоста живут, пока идёт
   * сессия Apollo, поэтому быстро перезапускаем трансляцию: Moonlight заново находит свои геймпады,
   * а хост создаёт новые.
   */
  resetGamepad(): boolean {
    if (this.state.phase !== 'streaming') return false
    this.log('reconnecting gamepads')
    return this.restartStream()
  }

  /** Выход из Streamly: закрываем Moonlight и ждём, пока он завершится (иначе останется висеть без нас). */
  async shutdown(): Promise<void> {
    // Игрок мог отключиться за секунду до выхода: Moonlight ещё закрывается, и добить его кроме нас некому.
    const proc = this.streamProc ?? this.closingProc
    this.teardown()
    this.set({ ...CLEARED, phase: 'idle', error: undefined, errorDetail: undefined })
    if (!proc) return
    const exited = await Promise.race([proc.exited.then(() => true), new Promise<boolean>((r) => setTimeout(() => r(false), 4000))])
    if (!exited) proc.kill()
  }

  /** Отмена подключения или отключение от стрима. */
  async cancel(): Promise<void> {
    this.teardown()
    this.set({ ...CLEARED, phase: 'idle', error: undefined, errorDetail: undefined })
  }

  /** К списку хостов: закрываем и соединение, которое держалось после стрима. */
  async reset(): Promise<void> {
    if (ACTIVE.includes(this.state.phase)) return
    this.teardown()
    this.set({ ...CLEARED, phase: 'idle', error: undefined, errorDetail: undefined })
  }

  private teardown(): void {
    this.attempt++
    this.awaitingPair = false
    this.admittedAt = null
    this.restartPending = false
    this.relaunching = false
    if (this.poorTimer) clearTimeout(this.poorTimer)
    this.poorTimer = null
    if (this.autoLowerTimer) clearTimeout(this.autoLowerTimer)
    this.autoLowerTimer = null
    this.poorSpans = []
    this.lowerCheck = null
    this.lowerUseless = false
    if (this.autoRaiseTimer) clearTimeout(this.autoRaiseTimer)
    this.autoRaiseTimer = null
    if (this.hungTimer) clearInterval(this.hungTimer)
    this.hungTimer = null
    if (this.identifyTimer) clearTimeout(this.identifyTimer)
    this.identifyTimer = null
    if (this.resumeTimer) clearTimeout(this.resumeTimer)
    this.resumeTimer = null
    this.resuming = false
    this.resume = null
    if (this.inputRequestTimer) clearTimeout(this.inputRequestTimer)
    this.inputRequestTimer = null
    this.speed?.done?.()
    this.speed = null
    this.closeProbe()
    if (this.netTimer) clearInterval(this.netTimer)
    this.netTimer = null
    this.congestionSent = false
    this.watch.reset()
    if (this.pingTimer) clearInterval(this.pingTimer)
    this.pingTimer = null
    for (const name of Object.keys(this.timers) as TimerName[]) this.clearTimer(name)
    this.pairProc?.kill()
    this.pairProc = null
    this.listProc?.kill()
    this.listProc = null
    if (this.streamProc) {
      // Мягкое закрытие: Moonlight сообщает Apollo об отключении, и место у хоста освобождается сразу.
      const proc = this.streamProc
      if (proc.close) proc.close()
      else proc.kill()
      this.streamProc = null
      const closing: Promise<unknown> = proc.exited.finally(() => {
        if (this.closing !== closing) return
        this.closing = null
        this.closingProc = null
      })
      this.closing = closing
      this.closingProc = proc
      this.send({ t: 'sessionEnded' })
    }
    if (this.ws) {
      // Уходим сами: хост не держит за нами место, как при обрыве.
      this.send({ t: 'leave' })
      this.ws.removeAllListeners('close')
      this.ws.close()
      this.ws = null
    }
  }

  get perms(): InputPerms | undefined {
    return this.state.perms
  }
}
