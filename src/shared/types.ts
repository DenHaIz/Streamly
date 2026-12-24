import type { InputPerms } from './perms'

export type Lang = 'ru' | 'en'
export type ThemePref = 'system' | 'light' | 'dark'

export type Resolution = 'auto' | '720' | '1080' | '1440' | '4K'
export type Codec = 'auto' | 'H.264' | 'HEVC' | 'AV1'
export type DisplayMode = 'fullscreen' | 'borderless' | 'windowed'
export type CaptureKeys = 'never' | 'fullscreen' | 'always'
/**
 * Отклик или качество: доля замеренного канала под видео (меньше — короче очередь в сети и ниже задержка),
 * выравнивание кадров в Moonlight и выбор кодека AV1.
 */
/** Режим трансляции: стабильность, баланс, отклик или качество (см. shared/modes.ts). */
export type StreamPriority = 'stable' | 'balanced' | 'latency' | 'quality'
/** Режим у игрока: «auto» — как у хоста. */
export type ClientPriority = 'auto' | StreamPriority

export interface StreamSettings {
  resolution: Resolution
  fps: number
  /** 0 = Moonlight подбирает сам. */
  bitrateKbps: number
  codec: Codec
  displayMode: DisplayMode
  vsync: boolean
  framePacing: boolean
  perfOverlay: boolean
  /** 0 = авто (Moonlight решает сам, для VPN это 1024). */
  packetSize: number
  captureSystemKeys: CaptureKeys
  /** Курсор «как на рабочем столе» (абсолютная мышь); для игр лучше выключить. */
  absoluteMouse: boolean
  /** Громкость трансляции у себя, 0–100. */
  volume: number
  /** Просить хоста убрать из трансляции Discord (чтобы не слышать свой голос и голоса друзей дважды). */
  muteHostChat: boolean
  /** Автоподбор качества: замер канала перед стартом и снижение при плохой связи. */
  autoQuality: boolean
  /** Режим трансляции у игрока; «auto» — как выбрал хост (см. shared/modes.ts). */
  priority: ClientPriority
  /** HDR (нужно включить HDR в Windows на обоих ПК). */
  hdr: boolean
  /** Цвет 4:4:4: чёткий текст, но больше трафика и нужна поддержка с обеих сторон. */
  yuv444: boolean
  /** Все геймпады этого ПК — как один (первый игрок): против двойных геймпадов (Steam Input, DS4Windows). */
  singleGamepad: boolean
  /**
   * Раскладки геймпадов, которых нет в базе SDL (старые DirectInput-геймпады): GUID SDL → строка раскладки SDL.
   * Записываются мастером «Настроить кнопки» и передаются Moonlight (SDL_GAMECONTROLLERCONFIG).
   */
  padMappings: Record<string, string>
  /** Монитор для трансляции (id монитора Electron, выбран в меню Alt+Q); пусто — где откроет Moonlight. */
  streamScreen: string
}

/** Качество для конкретного хоста (запоминается из меню Alt+Q). */
export type QualityProfile = Pick<StreamSettings, 'resolution' | 'fps' | 'bitrateKbps'>

/** Устройство ввода этого ПК глазами Moonlight (SDL). */
export interface PadDeviceView {
  guid: string
  name: string
  /** У SDL есть раскладка: Moonlight передаст геймпад хосту. */
  gamepad: boolean
  /** Раскладка записана в Streamly (мастер «Настроить кнопки»). */
  custom: boolean
}

/** Сырые кнопки, оси (−32768…32767) и крестовины (биты: 1 вверх, 2 вправо, 4 вниз, 8 влево). */
export interface PadRawState {
  buttons: boolean[]
  axes: number[]
  hats: number[]
}

/** Какой монитор хоста транслировать: основной, виртуальный или конкретный (id устройства Apollo). */
export type HostDisplayChoice = 'primary' | 'virtual' | string

/** «auto» — по режиму хоста; иначе 10 / 20 / 30% избыточных пакетов. */
export type LossProtection = 'auto' | 'low' | 'normal' | 'high' | 'max'

/** Баланс кодирования: задержка или качество картинки при том же битрейте. */
export type EncoderPreset = 'auto' | 'latency' | 'balanced' | 'quality' | 'custom'

/**
 * Ручная настройка кодировщика (EncoderPreset = 'custom'). Apollo берёт параметры того кодировщика,
 * который нашёл на ПК: NVIDIA, AMD, Intel Quick Sync или процессор.
 */
export interface EncoderCustom {
  /** NVENC P1–P7: больше — лучше картинка и дольше кодирование. */
  nvPreset: number
  nvTwoPass: 'disabled' | 'quarter_res' | 'full_res'
  nvSpatialAq: boolean
  amdUsage: 'ultralowlatency' | 'lowlatency' | 'lowlatency_high_quality'
  amdQuality: 'speed' | 'balanced' | 'quality'
  amdRc: 'vbr_latency' | 'cbr' | 'vbr_peak'
  amdPreanalysis: boolean
  amdVbaq: boolean
  qsvPreset: 'veryfast' | 'faster' | 'fast' | 'medium' | 'slow'
  swPreset: 'ultrafast' | 'superfast' | 'veryfast' | 'faster' | 'fast'
  /** Минимум потоков процессора на кодирование. */
  swThreads: number
}

export interface HostSettings {
  /** Режим трансляции: меняет FEC, кодировщик, потолок битрейта и подстройку игроков (shared/modes.ts). */
  mode: StreamPriority
  maxPlayers: number
  defaultPerms: InputPerms
  display: HostDisplayChoice
  /** Виртуальный монитор: на время игры выключать физические мониторы хоста (друзья видят весь рабочий стол). */
  virtualOnly: boolean
  /**
   * Потолок битрейта на одного игрока, кбит/с: 0 — без ограничения, -1 — авто (20 Мбит/с одному игроку,
   * меньше при нескольких: autoBitrateCap). Apollo кодирует поток каждому отдельно.
   */
  maxBitrateKbps: number
  /** Звук игры остаётся и на колонках хоста (иначе Apollo может переключить вывод на виртуальное устройство). */
  keepHostAudio: boolean
  /** Разрешить игрокам убирать Discord из трансляции (нужны виртуальные колонки Steam Streaming Speakers). */
  chatRouting: boolean
  /** Доля избыточных пакетов (FEC): «высокая» лучше переживает потери при нескольких игроках. */
  lossProtection: LossProtection
  /** Пресет кодировщика (NVENC P1/P3/P5 и аналоги у AMD и Intel). */
  encoderPreset: EncoderPreset
  encoderCustom: EncoderCustom
  /** Уведомлять о запросах на подключение, когда окно Streamly не активно. */
  notifyRequests: boolean
  /** Включать режим хоста сразу при запуске Streamly. */
  autoStartHosting: boolean
  /** Друзья со ссылкой-приглашением входят без подтверждения. */
  inviteAutoAdmit: boolean
  /** Звук при запросе на подключение или просьбе об управлении. */
  requestSound: boolean
  /** Плашка с запросами поверх игры, пока окно Streamly не на экране. */
  gameNotify: boolean
}

/** Условия трансляции, которые хост сообщает игроку при допуске. */
export interface StreamPolicy {
  hostAudio: boolean
  maxBitrateKbps: number
  /** Потолок для ровного прямого канала через NetBird или Tailscale (только «Авто»; нескольким — если исходящий канал хоста доказан замером). */
  wideCapKbps?: number
  /** Разрешение и частота транслируемого монитора хоста: выше них стримить бессмысленно (0 — без ограничения). */
  hostWidth: number
  hostHeight: number
  hostFps: number
  /** Чем кодирует видео хост (по логу Apollo). */
  encoder?: HostEncoder
  /** Доля избыточных пакетов (FEC) у хоста, % (для расчёта битрейта по каналу). */
  fecPercent?: number
  /** Режим трансляции хоста (с 0.7): игроки с «Как у хоста» подстраиваются под него. */
  mode?: StreamPriority
}

export type EncoderVendor = 'nvenc' | 'amdvce' | 'quicksync' | 'software' | 'other'

/** Кодировщик видео хоста. */
export interface HostEncoder {
  vendor: EncoderVendor
  hevc: boolean
  av1: boolean
}

/** Монитор хоста по данным Apollo. */
export interface HostDisplay {
  /** id устройства Apollo (output_name). */
  id: string
  name: string
  /** \\.\DISPLAYn */
  displayName: string
  primary: boolean
  width: number
  height: number
  fps: number
}

/** Маршрутизация звука хоста (Discord мимо трансляции). */
export interface HostAudioState {
  /** Помощник запущен и нашёл виртуальные колонки: игроки могут убрать Discord. */
  chatControl: boolean
  /** Почему недоступно: нет виртуальных колонок, выключено в настройках, нет помощника. */
  unavailable?: 'noVirtualSink' | 'disabled' | 'noHelper'
  /** Discord сейчас убран из трансляции. */
  chatExcluded: boolean
  /** Хост слышит игру через повтор виртуальных колонок. */
  monitoring: boolean
  error?: string
}

export interface RecentHost {
  address: string
  name: string
  lastUsed: number
}

export interface Settings {
  /** Версия формата настроек (для переноса старых значений). */
  schema: number
  onboarded: boolean
  language: Lang
  theme: ThemePref
  nickname: string
  deviceId: string
  autostart: boolean
  /** Крестик сворачивает Streamly в трей, пока идёт хостинг или трансляция. */
  closeToTray: boolean
  stream: StreamSettings
  host: HostSettings
  recentHosts: RecentHost[]
  /** Своё качество для отдельных хостов (по адресу). */
  hostQuality: Record<string, QualityProfile>
  /** Что известно о канале до хостов по прошлым подключениям (по адресу; автоподбор). */
  netMemory: Record<string, NetMemoryEntry>
  updates: UpdateSettings
  /** Показывать редко нужные настройки. */
  showAdvanced: boolean
  hotkeys: HotkeySettings
  net: NetSettings
}

/** Канал до хоста по прошлым подключениям. */
export interface NetMemoryEntry {
  /** Битрейт, который шёл без проблем (или до которого пришлось снизить), кбит/с. */
  kbps: number
  at: number
  /** Сеть уже упиралась: следующий запуск — не выше kbps × 1,15. */
  limited: boolean
}

/** Горячие клавиши (формат Electron: «Alt+Q», «Ctrl+Shift+F2»; пусто — выключена). */
export interface HotkeySettings {
  /** Меню игрока (Alt+Q). */
  clientMenu: string
  /** Запасное сочетание меню игрока: когда Moonlight перехватывает Alt. */
  clientMenuAlt: string
  /** Меню хоста поверх игры. */
  hostMenu: string
  /** Забрать управление у всех и вернуть. */
  hostPause: string
  /** Разрешить первый запрос (или выдать управление). */
  hostAllow: string
  /** Отклонить первый запрос. */
  hostDeny: string
  /** Отключиться от трансляции (Alt+F4): только когда активно окно трансляции или меню игрока. */
  clientLeave: string
}

export type HotkeyName = keyof HotkeySettings
/** ok — работает, taken — занято другой программой, off — выключено, idle — понадобится позже (не хостинг или не игра). */
export type HotkeyStatus = 'ok' | 'taken' | 'off' | 'idle'

export const DEFAULT_HOTKEYS: HotkeySettings = {
  clientMenu: 'Alt+Q',
  clientMenuAlt: 'Ctrl+Shift+F2',
  hostMenu: 'Alt+F3',
  hostPause: 'Alt+F12',
  hostAllow: 'Alt+F6',
  hostDeny: 'Alt+F7',
  clientLeave: 'Alt+F4'
}

export interface UpdateSettings {
  /** Проверять обновления на GitHub при запуске и раз в несколько часов. */
  auto: boolean
  /** Версия, которую попросили не предлагать (ручная проверка всё равно её покажет). */
  skipped: string
}

export type UpdateStatus = 'idle' | 'checking' | 'available' | 'downloading' | 'ready' | 'latest' | 'error' | 'unsupported'

/** Обновление Streamly через GitHub Releases. Ничего не ставится без согласия пользователя. */
export interface UpdateState {
  status: UpdateStatus
  /** Текущая версия. */
  current: string
  /** Найденная новая версия. */
  version?: string
  /** Что нового (текст из релиза). */
  notes?: string
  /** Streamly закрывается, чтобы поставить обновление. */
  installing?: boolean
  /** Загрузка, 0–100. */
  percent?: number
  /** Скорость загрузки, байт/с. */
  bytesPerSecond?: number
  error?: string
  checkedAt?: number
}

export type DeepPartial<T> = { [K in keyof T]?: T[K] extends object ? (T[K] extends unknown[] ? T[K] : DeepPartial<T[K]>) : T[K] }

export const SETTINGS_SCHEMA = 8

export const DEFAULT_SETTINGS: Omit<Settings, 'deviceId' | 'nickname' | 'language'> = {
  schema: SETTINGS_SCHEMA,
  onboarded: false,
  theme: 'system',
  autostart: false,
  closeToTray: true,
  stream: {
    resolution: 'auto',
    fps: 60,
    bitrateKbps: 0,
    codec: 'auto',
    // «Без рамки» вместо эксклюзивного полного экрана: меню Alt+Q и второй монитор работают без мигания.
    displayMode: 'borderless',
    vsync: false,
    framePacing: false,
    perfOverlay: false,
    packetSize: 0,
    captureSystemKeys: 'fullscreen',
    absoluteMouse: true,
    volume: 100,
    muteHostChat: true,
    // С 0.6.1 по умолчанию: замер канала по UDP, слежение за перегрузкой, память о канале до хоста.
    autoQuality: true,
    // Как у хоста: хост решает, что важнее — стабильность, отклик или качество.
    priority: 'auto',
    hdr: false,
    yuv444: false,
    // Steam Input и DS4Windows у игрока показывают геймпад дважды: у хоста появлялось два. Один на ПК — частый случай.
    singleGamepad: true,
    padMappings: {},
    streamScreen: ''
  },
  host: {
    mode: 'balanced',
    maxPlayers: 4,
    defaultPerms: { keyboard: true, mouse: true, gamepad: true },
    display: 'primary',
    virtualOnly: false,
    maxBitrateKbps: -1,
    keepHostAudio: true,
    chatRouting: true,
    // Обычная (20%, как у Apollo по умолчанию и в 0.1): «высокая» добавляет трафика, а Radmin его не прощает.
    // По режиму: «Баланс» — 20%, как у Apollo по умолчанию и в 0.1.
    lossProtection: 'auto',
    // По режиму: «Баланс» — NVENC P1, умолчание Apollo, как в 0.1, которая шла без рывков.
    encoderPreset: 'auto',
    // Ручная настройка начинается со значений «Баланса» (под RTX: P3, двухпроходное в четверть разрешения).
    encoderCustom: {
      nvPreset: 3,
      nvTwoPass: 'quarter_res',
      nvSpatialAq: false,
      amdUsage: 'ultralowlatency',
      amdQuality: 'balanced',
      amdRc: 'vbr_latency',
      amdPreanalysis: false,
      amdVbaq: true,
      qsvPreset: 'fast',
      swPreset: 'superfast',
      swThreads: 4
    },
    notifyRequests: true,
    autoStartHosting: false,
    inviteAutoAdmit: true,
    requestSound: true,
    gameNotify: true
  },
  recentHosts: [],
  hostQuality: {},
  netMemory: {},
  updates: { auto: true, skipped: '' },
  showAdvanced: false,
  hotkeys: { ...DEFAULT_HOTKEYS },
  net: { prefer: 'auto', disabled: [], extraAdapters: [] }
}

/**
 * Виртуальная сеть для игры: Radmin VPN, ZeroTier, NetBird, Tailscale или другая, которую пользователь
 * разрешил сам («Настройки → Сеть»: адаптер WireGuard, LanBro, Hamachi и т. п.).
 */
export type VpnKind = 'radmin' | 'zerotier' | 'netbird' | 'tailscale' | 'other'

/** Сети, которые Streamly узнаёт сам (у «других» статуса нет — только адреса в links). */
export const KNOWN_NETS = ['radmin', 'netbird', 'tailscale', 'zerotier'] as const
export type KnownNet = (typeof KNOWN_NETS)[number]

/** Порядок выбора сети по умолчанию, когда до хоста есть несколько путей: основная сеть — Radmin (решение пользователя). */
export const DEFAULT_NET_ORDER: VpnKind[] = ['radmin', 'netbird', 'tailscale', 'zerotier', 'other']

/** Настройки сетей. */
export interface NetSettings {
  /** Какую сеть предпочитать, когда до хоста есть несколько путей («auto» — DEFAULT_NET_ORDER). */
  prefer: 'auto' | VpnKind
  /** Сети, которые Streamly не использует (например, корпоративный NetBird). */
  disabled: VpnKind[]
  /** Имена других адаптеров (WireGuard, LanBro, Hamachi…), через которые разрешено играть. */
  extraAdapters: string[]
}

export interface VpnStatus {
  /** Найден виртуальный адаптер этой сети. */
  installed: boolean
  /** У адаптера есть адрес (Radmin — 26.x.x.x, ZeroTier — выданный сетью). */
  connected: boolean
  ip?: string
  adapterName?: string
  /** Выключена в настройках: Streamly её не использует. */
  disabled?: boolean
}

/** Адрес этого ПК в одной из сетей: ip/prefix — подсеть, из которой принимаем друзей. */
export interface VpnLink {
  kind: VpnKind
  ip: string
  prefix: number
  adapterName: string
}

export interface NetStatus {
  radmin: VpnStatus
  zerotier: VpnStatus
  netbird: VpnStatus
  tailscale: VpnStatus
  /** Все адреса в сетях для игры, Radmin первым. Пусто — играть не через что. */
  links: VpnLink[]
  /** Другие виртуальные адаптеры с адресом, которые можно разрешить в настройках. */
  candidates?: { name: string; description?: string; ip: string }[]
}

/** Участник сети NetBird или Tailscale по данным их программы. */
export interface VpnPeer {
  ip: string
  name?: string
  online: boolean
  /** true — напрямую, false — через ретранслятор, undefined — неизвестно. */
  direct?: boolean
  latencyMs?: number
}

/** Замер одного направления в «Проверке канала». */
export interface PingStats {
  sent: number
  lost: number
  minMs: number
  medianMs: number
  p95Ms: number
  maxMs: number
  /** Ответы, задержка которых выше медианы больше чем на 100 мс. */
  spikes: number
}

export type ChannelVerdict = 'ok' | 'wifi' | 'home' | 'line' | 'route' | 'relay' | 'far' | 'host_down' | 'no_internet'

/** Что ещё нашлось на ПК при «Проверке канала» (подробности — channel.findings.<id>). */
export interface ChannelFinding {
  id: 'dpi' | 'booster' | 'vpnDefault' | 'wifiPower' | 'eee' | 'drops' | 'wifiScan' | 'homeJitter' | 'homeLoss'
  value?: string
  /** Можно исправить из окна проверки. */
  fix?: 'wifiPower'
}

/** Итог «Проверки канала» у подключающегося. */
export interface ChannelReport {
  address?: string
  kind?: VpnKind
  host?: PingStats
  internet?: PingStats
  /** До своего роутера (шлюза физического адаптера). */
  gateway?: PingStats
  wifi: boolean
  /** Уровень сигнала Wi-Fi, %. */
  signal?: number
  /** Путь до хоста по данным NetBird/Tailscale: напрямую или через ретранслятор. */
  direct?: boolean
  verdict: ChannelVerdict
  /** Другие сети, через которые виден этот хост (можно переключиться). */
  alternatives: VpnKind[]
  findings?: ChannelFinding[]
  /** Долгая проверка (2 минуты): ловит фоновый поиск сетей Wi-Fi. */
  long?: boolean
  at: number
}

export type ErrorCode =
  | 'no_radmin'
  | 'apollo_install_failed'
  | 'apollo_unreachable'
  | 'apollo_auth'
  | 'install_cancelled'
  | 'port_busy'
  | 'host_unreachable'
  | 'host_not_hosting'
  | 'host_busy'
  | 'sunshine_conflict'
  | 'pair_no_request'
  | 'stream_timeout'
  | 'host_full'
  | 'denied'
  | 'kicked'
  | 'host_stopped'
  | 'pair_failed'
  | 'stream_failed'
  | 'moonlight_missing'
  | 'version_mismatch'
  | 'connection_lost'
  | 'unknown'

// ---------- Хост ----------

export type HostPhase =
  | 'idle'
  | 'checking'
  | 'needsInstall'
  | 'installing'
  | 'needsCredentials'
  | 'configuring'
  | 'running'
  | 'error'

/** reconnecting — сигнальное соединение оборвалось, место держится, пока игрок не вернётся (или не выйдет срок). */
export type PlayerStatus = 'waiting' | 'pairing' | 'connecting' | 'streaming' | 'reconnecting'

export interface PlayerView {
  deviceId: string
  nickname: string
  address: string
  status: PlayerStatus
  perms: InputPerms
  trusted: boolean
  since: number
  /** Задержка до игрока по сети (мс), измеряется по сигнальному соединению. */
  rttMs?: number
  /** Что игрок выключил себе сам (из меню Alt+Q). */
  selfOff: InputPerms
  /** Игрок просит убрать Discord из трансляции. */
  muteChat: boolean
  /** Moonlight у игрока сообщает о плохой связи. */
  poorNetwork: boolean
  /** Игрок просит выдать ему ввод (то, что хост выключил). */
  inputRequest?: InputPerms
  /** Вошёл по ссылке-приглашению. */
  viaInvite: boolean
  /** Номер геймпада игрока у хоста (1–4, по XInput), если удалось определить. */
  padSlot?: number
}

/** Номер геймпада одного игрока (для игроков: кто каким геймпадом управляет у хоста). */
export interface PadInfo {
  nickname: string
  /** 1–4; null — не определён (нет геймпада или ещё не нажимали). */
  slot: number | null
  /** Это вы. */
  you: boolean
}

export interface JoinRequestView {
  id: string
  deviceId: string
  nickname: string
  address: string
  at: number
  /** Устройство уже подключалось раньше (иначе — «новое устройство», стоит сверить ник). */
  known: boolean
}

export interface HostState {
  phase: HostPhase
  error?: ErrorCode
  errorDetail?: string
  /** Основной адрес хоста (Radmin, если есть). */
  address?: string
  /** Все адреса хоста по сетям (Radmin и ZeroTier): друзья подключаются через любую общую сеть. */
  addresses?: { kind: VpnKind; ip: string }[]
  hostName: string
  maxPlayers: number
  players: PlayerView[]
  requests: JoinRequestView[]
  /** Установлен ли драйвер виртуальных геймпадов (ViGEmBus). */
  gamepadDriver: boolean
  audio: HostAudioState
  /** Настройки монитора или защиты от потерь поменялись во время игры: применятся, когда все отключатся. */
  pendingRestart: boolean
  /** Кодировщик видео (после первого запуска Apollo). */
  encoder?: HostEncoder
  /** Исходящий поток хоста по адаптерам сетей для игры (Radmin, ZeroTier), Мбит/с. */
  uploadMbps?: number
  /** Хост временно забрал ввод у всех игроков. */
  inputPaused: boolean
  /** Видео кодирует не та видеокарта (например, встроенная графика Ryzen при наличии RTX). */
  wrongGpu?: { encoderVendor: EncoderVendor; better: string }
  /** Apollo перестал отвечать во время хостинга: Streamly пробует перезапустить его службу. */
  apolloDown?: boolean
}

export interface TrustedFriendView {
  deviceId: string
  nickname: string
  addedAt: number
  lastSeen?: number
}

// ---------- Клиент ----------

export type ClientPhase =
  | 'idle'
  | 'connecting'
  | 'waitingApproval'
  | 'pairing'
  | 'launching'
  | 'streaming'
  | 'ended'
  | 'error'

export interface ClientState {
  phase: ClientPhase
  /** Режим трансляции, по которому подстроен поток (свой или хоста). */
  mode?: StreamPriority
  host?: { address: string; name: string }
  error?: ErrorCode
  errorDetail?: string
  perms?: InputPerms
  startedAt?: number
  /** Задержка до хоста (мс). */
  rttMs?: number
  /** Разброс задержки (мс): большой — признак ретранслятора Radmin или перегруженной сети. */
  jitterMs?: number
  policy?: StreamPolicy
  /** Что игрок выключил себе сам. */
  selfOff?: InputPerms
  /** Может ли хост убрать Discord из трансляции и убран ли он сейчас. */
  hostChat?: { control: boolean; excluded: boolean }
  /** Moonlight сообщает о плохой связи (потери пакетов). */
  poorNetwork?: boolean
  /** Трансляция перезапускается с новыми настройками качества. */
  restarting?: boolean
  /** Переподключение после обрыва (автоматически). */
  reconnecting?: boolean
  /** Идёт замер скорости канала до хоста. */
  measuring?: boolean
  /** Скорость канала от хоста по замеру, Мбит/с. */
  speedMbps?: number
  /** Как мерили канал: по UDP (как идёт видео) или по TCP (старый хост). saturated — канал упёрся в замере. */
  probe?: { kind: 'udp' | 'tcp'; saturated: boolean; baseLossPct?: number; uneven?: boolean; confirmed?: boolean }
  /** С какими параметрами запущена трансляция (codec — если Streamly выбрал кодек сам). */
  active?: { width: number; height: number; fps: number; bitrateKbps: number; auto: boolean; codec?: Codec }
  /** Очередь в сети до хоста сейчас, мс (по UDP-пингам): растёт, когда канал забивается. */
  queueMs?: number
  /** Канал забит (очередь или потери держатся несколько секунд). */
  congested?: boolean
  /** Автоподбор снизил качество из-за плохой связи. */
  autoLowered?: boolean
  /** Снижение качества не уменьшило потери: они не от битрейта (обычно Wi-Fi), автоподбор больше не снижает. */
  lossNotBitrate?: boolean
  /** Подключение к сети по Wi-Fi (кабель надёжнее). */
  wifi?: boolean
  /** Похоже на подключение через ретранслятор Radmin. */
  relaySuspect?: boolean
  /** Через какую сеть идёт подключение. */
  via?: VpnKind
  /** NetBird/Tailscale: до хоста напрямую (true) или через ретранслятор (false). */
  viaDirect?: boolean
  /** Во время игры пинг до хоста скачет: насколько и в чём, похоже, дело (line — линия игрока, route — путь через сеть). */
  pingSpikes?: { maxMs: number; count: number; cause?: 'line' | 'route'; at: number }
  /** Просьба выдать ввод: ждём ответа хоста или хост отказал. */
  inputRequest?: 'pending' | 'denied'
  /** Хост временно забрал ввод у всех. */
  inputPaused?: boolean
  /** Номера геймпадов у хоста (кнопка-глаз в меню игрока). */
  pads?: PadInfo[]
  /** «Какой геймпад мой»: ждём нажатия или результат. */
  padIdentify?: 'waiting' | 'done' | 'notFound'
  /** Сигнальное соединение с хостом оборвалось, трансляция идёт, Streamly переподключается. */
  signalLost?: boolean
  /** Хост снизил потолок битрейта (пришли новые игроки): трансляция перезапущена с меньшим битрейтом. */
  capLowered?: number
}

/** Ссылка-приглашение streamly://join/... */
export interface Invite {
  address: string
  /** Другие адреса хоста (ZeroTier, если основной — Radmin): клиент выбирает тот, до которого есть своя сеть. */
  alt?: string[]
  name: string
  code?: string
}

// ---------- Проверка связи ----------

export type CheckStatus = 'ok' | 'warn' | 'fail' | 'skip'

/** Один пункт проверки. id — ключ перевода (diag.checks.<id>), hint — ключ подсказки (diag.hints.<hint>). */
export interface CheckItem {
  id: string
  status: CheckStatus
  value?: string
  hint?: string
}

export interface CheckReport {
  target?: string
  items: CheckItem[]
  /** Итог: ключ перевода diag.summary.<summary>. */
  summary: string
}

export type HostSource = 'broadcast' | 'scan' | 'recent' | 'manual'

export interface DiscoveredHost {
  address: string
  name: string
  slotsUsed: number
  maxSlots: number
  source: HostSource
  online: boolean
  lastSeen: number
  /** Номер запуска хоста из ответа поиска (0.7+): один хост в нескольких сетях. */
  runId?: string
  /** Задержка до ответа на поиск: из нескольких сетей выбираем самую быструю. */
  rttMs?: number
}

export interface AppInfo {
  version: string
  moonlightAvailable: boolean
  apolloBundled: boolean
  apolloInstalled: boolean
  platform: string
}
