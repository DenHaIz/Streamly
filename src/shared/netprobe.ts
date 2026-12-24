// Замер канала по UDP, слежение за перегрузкой во время игры и выбор кодека: чистая логика без сокетов
// (общая для хоста, клиента и тестов). Сокеты и формат пакетов — в src/main/services/net/probe.ts.
import type { Codec, HostEncoder, NetMemoryEntry, StreamPriority } from './types'
import { CLIENT_TUNING, STREAM_MODES } from './modes'

/**
 * Пакет замера по размеру как видеопакет Moonlight через Radmin: для «удалённого» IPv4 Moonlight всегда
 * режет видео на пакеты по 1024 байта (меньше нельзя, больше он сам не даст), плюс заголовки.
 */
export const PROBE_PACKET = 1100

/**
 * Видеопакет Moonlight через ZeroTier. Адреса ZeroTier частные (10.x, 172.16–31.x, 192.168.x), и Moonlight
 * считает такую сеть локальной: шлёт пакеты по 1392 байта (или 1024, если сам узнал VPN). Внутренняя MTU
 * ZeroTier 2800, но наружу он шлёт UDP не больше 1432 байт и всё крупнее режет на два фрагмента: потеря
 * любого — потеря всего пакета, на слабом канале потерь вдвое больше. Полный видеопакет: данные + 28 (RTP
 * и заголовок Moonlight) + 28 (возможное шифрование видео Apollo) + 28 (IP и UDP внутри ZeroTier) + до 51
 * (заголовок ZeroTier) — при 1280 это 1415 байт, без фрагментов. Пакетов на четверть меньше, чем при 1024.
 */
export const ZEROTIER_PACKET = 1280

/**
 * Видеопакет через NetBird, Tailscale и другие сети на WireGuard: MTU туннеля 1280 (NetBird, Tailscale) — 1420.
 * 1024 + 28 (RTP и заголовок Moonlight) + 28 (возможное шифрование Apollo) + 28 (IP/UDP) = 1108 байт: влезает в любой.
 * Это и размер, который Moonlight сам берёт для «удалённых» адресов (Radmin).
 */
export const VPN_PACKET = 1024
/** Ступени замера: от 6 Мбит/с, каждая в 1,6 раза быстрее, по 400 мс (весь замер — 2–4 с). */
export const PROBE_START_KBPS = 6000
export const PROBE_GROWTH = 1.6
export const PROBE_STEP_MS = 400
export const PROBE_MAX_KBPS = 100_000
/** Хост выполняет не больше стольких ступеней за замер и не быстрее этого (защита от злоупотребления). */
export const PROBE_MAX_STEPS = 10
/**
 * Проверочная ступень: найденную скорость держим 2 с. Короткие ступени по 0,4 с проходят на всплеске
 * (Wi-Fi, ретранслятор отдают пачку быстрее, чем держат), и замер выходил в 2–5 раз выше того, что канал
 * выдерживает в игре. Хост до 0.7 ограничивает ступень 1 с — длительность считаем по отправленным пакетам.
 */
export const PROBE_CONFIRM_MS = 2000
/** Самая длинная ступень, которую выполнит хост, и сколько всего мс ступеней за один замер. */
export const PROBE_HOST_MAX_STEP_MS = 2000
export const PROBE_BUDGET_MS = 8000
/** Потери на проверочной ступени без роста очереди, которые ещё считаются случайными (не нехваткой канала). */
export const CONFIRM_RANDOM_LOSS = 0.1
/** Разброс задержки на первой ступени, при котором канал считается неровным (Wi-Fi, ретранслятор), мс. */
export const UNEVEN_SPREAD_MS = 25

/**
 * До какой скорости мерить: чтобы понять, хватит ли канала на потолок хоста с запасом: на избыточные пакеты (FEC)
 * и на всплески (видео идёт пачками по кадру). Без потолка — до 100 Мбит/с.
 */
export function probeTarget(capKbps: number, fecPercent: number): number {
  if (capKbps <= 0) return PROBE_MAX_KBPS
  return Math.min(PROBE_MAX_KBPS, Math.round((capKbps * (1 + fecPercent / 100)) / 0.7))
}

/** Скорости ступеней до цели (последняя — первая, которая не меньше цели). */
export function probeRates(targetKbps: number): number[] {
  const out: number[] = []
  let r = PROBE_START_KBPS
  while (out.length < PROBE_MAX_STEPS) {
    out.push(Math.round(r))
    if (r >= targetKbps || r >= PROBE_MAX_KBPS) break
    r = Math.min(PROBE_MAX_KBPS, r * PROBE_GROWTH)
  }
  return out
}

/** Пакет ступени, как его увидел клиент: когда отправлен (часы хоста) и когда пришёл (часы клиента). */
export interface ProbeSample {
  sentAt: number
  arrivedAt: number
}

export interface StepResult {
  rateKbps: number
  sent: number
  received: number
  /** Доля потерянных пакетов, 0–1. */
  loss: number
  /** Очередь: насколько задержка в конце ступени выше наименьшей за весь замер, мс. */
  queueMs: number
  /** Сколько реально дошло, кбит/с. */
  deliveredKbps: number
  /** Разброс задержки «в одну сторону» (90-й минус 10-й процентиль), мс. */
  spreadMs?: number
}

const median = (a: number[]): number => {
  if (!a.length) return 0
  const s = [...a].sort((x, y) => x - y)
  return s[s.length >> 1]
}

/**
 * Итог ступени. Часы хоста и клиента не совпадают, но разница постоянна: задержка «в одну сторону» считается
 * относительно основы (base, медиана первой, медленной ступени) — её рост и есть очередь перед узким местом.
 * Основа — медиана, а не минимум: у ретранслятора Radmin и на Wi-Fi разброс задержки большой, и от минимума
 * он выглядел бы как очередь на любой скорости. Очередь смотрим по последним 40% пакетов: при перегрузке
 * она растёт к концу ступени.
 */
export function analyzeStep(rateKbps: number, sent: number, samples: ProbeSample[], base: number, durationMs: number, size = PROBE_PACKET): StepResult {
  const received = Math.min(samples.length, sent || samples.length)
  const loss = sent > 0 ? Math.max(0, 1 - received / sent) : 1
  const sorted = [...samples].sort((a, b) => a.sentAt - b.sentAt)
  const tail = sorted.slice(Math.floor(sorted.length * 0.6))
  const queueMs = tail.length ? Math.max(0, median(tail.map((s) => s.arrivedAt - s.sentAt)) - base) : 0
  const delays = sorted.map((s) => s.arrivedAt - s.sentAt).sort((a, b) => a - b)
  const spreadMs = delays.length >= 10 ? Math.round(delays[Math.floor(delays.length * 0.9)] - delays[Math.floor(delays.length * 0.1)]) : 0
  let deliveredKbps = 0
  if (sorted.length > 1) {
    const first = Math.min(...sorted.map((s) => s.arrivedAt))
    const last = Math.max(...sorted.map((s) => s.arrivedAt))
    // Пачка, пришедшая разом, не должна давать «бесконечную» скорость: не меньше 80% длительности ступени.
    const span = Math.max(last - first, durationMs * 0.8, 1)
    deliveredKbps = Math.round((received * size * 8) / span)
  }
  return { rateKbps, sent, received, loss, queueMs: Math.round(queueMs), deliveredKbps, spreadMs }
}

/** Сколько на самом деле длилась ступень: старый хост укорачивает длинную ступень до 1 с. */
export function stepDurationMs(kbps: number, sent: number, askedMs: number, size = PROBE_PACKET): number {
  if (kbps <= 0 || sent <= 0) return askedMs
  return Math.max(100, Math.min(askedMs, Math.round((sent * size * 8) / kbps)))
}

/** Типичная (медианная) задержка «в одну сторону» среди пакетов — основа для очереди. */
export function medianDelay(samples: ProbeSample[]): number | undefined {
  return samples.length ? median(samples.map((s) => s.arrivedAt - s.sentAt)) : undefined
}

/** Порог очереди: больше — канал не успевает, пакеты копятся (и задержка в игре растёт так же). */
export const QUEUE_LIMIT_MS = 40

/**
 * Ступень прошла: потерь почти нет (сверх постоянных потерь сети, например Wi-Fi, которые видны уже на первой
 * ступени) и очередь не растёт.
 */
export function stepOk(r: StepResult, baseLoss: number): boolean {
  return r.loss <= Math.max(0.03, Math.min(baseLoss, 0.1) + 0.03) && r.queueMs <= QUEUE_LIMIT_MS
}

/**
 * Случайные потери: немного и без очереди. Так теряет Wi-Fi (пачка в 25 мс — это 4–6% ступени), и замер на канале 40 Мбит/с
 * останавливался на 8: вся игра шла в 720p. Поэтому поднимаемся дальше: у настоящего предела следующая ступень, в 1,6 раза
 * быстрее, теряет уже треть (в замерах 2026-12-24 — 18–54%).
 */
export function stepRandom(r: StepResult, baseLoss: number): boolean {
  return !stepOk(r, baseLoss) && r.received > 0 && r.loss <= CONFIRM_RANDOM_LOSS && r.queueMs <= QUEUE_LIMIT_MS
}

export interface ProbeOutcome {
  /** Оценка пропускной способности канала от хоста, кбит/с. */
  capacityKbps: number
  /** Канал упёрся (была неудачная ступень); false — канал не меньше capacityKbps, дальше не мерили. */
  saturated: boolean
  /** Потери на первой (медленной) ступени, %: постоянные потери сети. */
  baseLossPct: number
  steps: StepResult[]
  /** Первая ступень не прошла, и замер повторили (firstKbps — оценка первой попытки). */
  retried?: boolean
  firstKbps?: number
  /** Проверочные ступени (2 с): скорость, потери, очередь; confirmed — последняя прошла. */
  confirms?: StepResult[]
  confirmed?: boolean
  /** Канал неровный: доля под видео меньше (см. CLIENT_TUNING.unevenShare). */
  uneven?: boolean
  /** На пройденных ступенях были случайные потери (stepRandom). */
  randomLoss?: boolean
  /** Ступень с этой скоростью не прошла только по потерям (без очереди) и была повторена. */
  repeatedKbps?: number
}

/**
 * Неровный канал: постоянные потери, большой разброс задержки на медленной ступени (Wi-Fi, ретранслятор)
 * или первая попытка замера провалилась.
 */
export function isUneven(o: ProbeOutcome): boolean {
  return !!o.retried || o.baseLossPct >= 1 || (o.steps[0]?.spreadMs ?? 0) > UNEVEN_SPREAD_MS
}

/**
 * Итог после проверочной ступени на скорости rateKbps (той, что пойдёт видео с избыточными пакетами).
 * Прошла — замер подтверждён. Нет — канал держит не больше 85% того, что дошло за 2 с, и оценка канала
 * пересчитывается так, чтобы видео (share канала) уложилось в это: новую проверку делает measureChannel.
 */
export function confirmOutcome(o: ProbeOutcome, c: StepResult, share: number): ProbeOutcome {
  const confirms = [...(o.confirms ?? []), c]
  if (stepOk(c, o.baseLossPct / 100)) return { ...o, confirms, confirmed: true }
  // Потери без очереди — случайные (Wi-Fi теряет пачку раз в несколько секунд), а не нехватка канала: от них
  // спасают избыточные пакеты, а снижение битрейта не помогает. Канал при этом неровный — доля меньше.
  if (c.queueMs <= QUEUE_LIMIT_MS && c.loss <= CONFIRM_RANDOM_LOSS) return { ...o, confirms, confirmed: true, uneven: true }
  const sustained = Math.min(c.rateKbps, c.deliveredKbps) * 0.85
  const capacityKbps = Math.max(0, Math.min(o.capacityKbps, Math.round(sustained / share)))
  return { ...o, capacityKbps, saturated: true, confirms, confirmed: false }
}

/**
 * Оценка канала по ступеням: самая быстрая ступень до первой неудачной. Если на неудачной дошло больше,
 * чем на последней удачной, — 90% от дошедшего (настоящий канал где-то между ступенями).
 */
export function probeOutcome(steps: StepResult[]): ProbeOutcome | null {
  if (!steps.length || steps[0].received === 0) return null
  const baseLoss = steps[0].loss
  let lastOk: StepResult | undefined
  let random = false
  for (const [i, s] of steps.entries()) {
    // Случайные потери (не на первой ступени: она сама — мерило потерь) канал не ограничивают.
    const rnd = i > 0 && stepRandom(s, baseLoss)
    if (rnd) random = true
    if (rnd || stepOk(s, baseLoss)) {
      lastOk = s
      continue
    }
    const fromBad = Math.round(Math.min(s.rateKbps, s.deliveredKbps) * 0.9)
    // Последняя пройденная теряла, а следующая упёрлась: предел мог быть уже на ней — считаем дошедшее.
    // И это не случайные потери: канал ровный, просто ступень оказалась у самого предела.
    const edge = !!lastOk && !stepOk(lastOk, baseLoss)
    if (edge) random = steps.slice(1, i - 1).some((x) => stepRandom(x, baseLoss))
    const held = lastOk ? (edge ? Math.round(lastOk.rateKbps * (1 - lastOk.loss)) : lastOk.rateKbps) : 0
    return { capacityKbps: Math.max(held, fromBad), saturated: true, baseLossPct: Math.round(baseLoss * 1000) / 10, steps, ...(random ? { randomLoss: true } : {}) }
  }
  return { capacityKbps: lastOk!.rateKbps, saturated: false, baseLossPct: Math.round(baseLoss * 1000) / 10, steps, ...(random ? { randomLoss: true } : {}) }
}

/** Доля канала под поток в зависимости от приоритета: чем больше запас, тем короче очередь и ниже задержка. */
export const PRIORITY_SHARE: Record<StreamPriority, number> = Object.fromEntries(STREAM_MODES.map((m) => [m, CLIENT_TUNING[m].share])) as Record<StreamPriority, number>
export const MIN_BITRATE = 2500

/** Доля канала под поток: по режиму, на неровном канале — с большим запасом, и не больше предела сети (NET_TUNING). */
export const videoShare = (priority: StreamPriority, uneven = false, maxShare = 1): number =>
  Math.min(maxShare, uneven ? CLIENT_TUNING[priority].unevenShare : PRIORITY_SHARE[priority])

/**
 * Сколько займёт в сети поток с таким битрейтом. Apollo сам вычитает из него избыточные пакеты (FEC) и звук, а потом
 * добавляет их к видео: при FEC 20% в сеть уходит 0,8 × 1,2 = 96% битрейта, при 40% — 84%.
 */
export const wireKbps = (bitrateKbps: number, fecPercent: number): number => bitrateKbps * (1 - (fecPercent / 100) ** 2)

/** Битрейт для Moonlight, при котором весь поток займёт отведённую долю канала; кратно 500 кбит/с. */
export function bitrateForCapacity(capacityKbps: number, fecPercent: number, priority: StreamPriority, uneven = false, maxShare = 1): number {
  const bitrate = (capacityKbps * videoShare(priority, uneven, maxShare)) / wireKbps(1, fecPercent)
  return Math.max(MIN_BITRATE, Math.floor(bitrate / 500) * 500)
}

export const NET_MEMORY_TTL_MS = 14 * 24 * 3600_000
/** На сколько можно подняться выше прошлого удачного битрейта за одно подключение. */
export const NET_MEMORY_STEP = 1.15

/**
 * Стартовый битрейт с учётом прошлых подключений: после проблем поднимаемся осторожно, на 15% за раз,
 * но не ниже половины сегодняшнего замера — один неудачный вечер не должен надолго занижать качество.
 */
export function startBitrate(probeKbps: number | undefined, mem: NetMemoryEntry | undefined, now: number): number | undefined {
  const fresh = mem && mem.limited && now - mem.at < NET_MEMORY_TTL_MS ? mem : undefined
  const fromMem = fresh ? Math.max(MIN_BITRATE, Math.round((fresh.kbps * NET_MEMORY_STEP) / 500) * 500) : undefined
  if (probeKbps === undefined) return fromMem
  if (fromMem === undefined) return probeKbps
  const floor = Math.max(MIN_BITRATE, Math.floor((probeKbps * 0.5) / 500) * 500)
  return Math.min(probeKbps, Math.max(fromMem, floor))
}

/**
 * Слежение за перегрузкой по маленьким UDP-пакетам до хоста и обратно (5 в секунду).
 * Канал забивается раньше, чем Moonlight начинает терять кадры: сначала растёт очередь и с ней задержка.
 * Основа — 10-й процентиль задержки за последнюю минуту (не минимум: случайно быстрый пакет на сети
 * с большим разбросом давал бы ложную «очередь»); перегрузка — когда медиана за 2 с выше основы на 50 мс
 * или теряется четверть пакетов, и так 8 с подряд. Короткие всплески (поиск сетей Wi-Fi раз в минуту,
 * загрузка у хоста) не считаются: ради них перезапускать трансляцию хуже, чем переждать.
 */
export class CongestionWatch {
  private samples: { at: number; rtt: number | null }[] = []
  private since = 0
  /** С какого момента держится именно очередь (а не потери пингов). */
  private queueSince = 0
  static readonly QUEUE_MS = 50
  static readonly LOSS = 0.25
  static readonly HOLD_MS = 8000

  /** rtt === null — ответ не пришёл. */
  add(at: number, rtt: number | null): void {
    this.samples.push({ at, rtt })
    const cut = at - 60_000
    while (this.samples.length && this.samples[0].at < cut) this.samples.shift()
  }

  reset(): void {
    this.samples = []
    this.clearHold()
  }

  /** Не идёт игра (запуск, перезапуск): отсчёт «3 с подряд» начинается заново. */
  clearHold(): void {
    this.since = 0
    this.queueSince = 0
  }

  /** Основа: 10-й процентиль задержки за минуту, мс. */
  baseMs(): number | undefined {
    const list = this.samples.filter((s) => s.rtt !== null).map((s) => s.rtt as number)
    if (!list.length) return undefined
    list.sort((a, b) => a - b)
    return list[Math.floor(list.length * 0.1)]
  }

  /** Очередь сейчас (медиана за 2 с минус основа) и потери за 3 с. */
  current(at: number): { queueMs: number; loss: number; count: number } {
    const base = this.baseMs()
    const recent = this.samples.filter((s) => s.at >= at - 2000 && s.rtt !== null).map((s) => s.rtt as number)
    const window = this.samples.filter((s) => s.at >= at - 3000)
    const lost = window.filter((s) => s.rtt === null).length
    return {
      queueMs: base === undefined || !recent.length ? 0 : Math.max(0, median(recent) - base),
      loss: window.length ? lost / window.length : 0,
      count: window.length
    }
  }

  /**
   * Скачки пинга за последнюю минуту: ответы медленнее основы больше чем на SPIKE_MS (или потерянные среди пришедших).
   * Возвращает число и худшую задержку, если всплесков не меньше SPIKE_COUNT; иначе undefined.
   */
  spikes(at: number): { count: number; maxMs: number } | undefined {
    const base = this.baseMs()
    const recent = this.samples.filter((s) => s.at >= at - 60_000)
    if (base === undefined || recent.length < 30) return undefined
    const ok = recent.filter((s) => s.rtt !== null)
    // Все потеряны — пропавший путь UDP, а не скачки (см. congested).
    if (ok.length < recent.length / 2) return undefined
    const high = ok.filter((s) => (s.rtt as number) > base + CongestionWatch.SPIKE_MS)
    const lost = recent.length - ok.length
    const count = high.length + lost
    // Одни потери (1% пингов) — не скачки: показывать «до N мс» было бы нечем.
    if (count < CongestionWatch.SPIKE_COUNT || !high.length) return undefined
    const maxMs = Math.round(Math.max(...high.map((s) => s.rtt as number)))
    return { count, maxMs }
  }

  static readonly SPIKE_MS = 200
  static readonly SPIKE_COUNT = 3

  /**
   * Перегрузка держится не меньше HOLD_MS. queueHoldMs — срок короче, но только для очереди: потерянные пинги без очереди —
   * это и короткий обрыв (3 с), после которого связь уже цела, а перезапуск отнял бы картинку ещё на 15 с.
   */
  congested(at: number, queueHoldMs = CongestionWatch.HOLD_MS): boolean {
    const c = this.current(at)
    // Потеряны все пинги — это не перегрузка, а пропавший путь UDP (файрвол, хост закрыл токен): судить не по чему.
    // При настоящем обрыве Moonlight сам сообщит о плохой связи или закроется, и сработает переподключение.
    const valid = c.count >= 8 && c.loss < 1
    const queue = valid && c.queueMs >= CongestionWatch.QUEUE_MS
    const bad = queue || (valid && c.loss >= CongestionWatch.LOSS)
    this.queueSince = queue ? this.queueSince || at : 0
    this.since = bad ? this.since || at : 0
    return (bad && at - this.since >= CongestionWatch.HOLD_MS) || (queue && at - this.queueSince >= queueHoldMs)
  }

  /**
   * Связь только что вернулась после полного обрыва: подряд пропадали все ответы, а теперь идут (не меньше RETURN_COUNT).
   * Возвращает длину обрыва в мс, если он не короче minMs; иначе undefined.
   */
  returned(at: number, minMs: number): number | undefined {
    const ok = this.samples.filter((x) => x.rtt !== null)
    // Обрыв — разрыв между соседними ответами. Потерянные отмечаются на секунду позже и перемешаны с новыми ответами.
    for (let i = ok.length - CongestionWatch.RETURN_COUNT; i > 0 && ok[i].at > at - 3000; i--) {
      const gap = ok[i].at - ok[i - 1].at
      if (gap < minMs) continue
      // Пинги в это время действительно уходили и терялись (а не ПК спал или замер на секунды).
      const lost = this.samples.filter((x) => x.rtt === null && x.at > ok[i - 1].at).length
      return lost >= 5 ? Math.round(gap) : undefined
    }
    return undefined
  }

  /** Когда пришёл последний ответ (undefined — в окне наблюдения ответов нет). */
  lastReply(): number | undefined {
    for (let i = this.samples.length - 1; i >= 0; i--) if (this.samples[i].rtt !== null) return this.samples[i].at
    return undefined
  }

  static readonly RETURN_COUNT = 3
}

export interface DecoderCaps {
  h264: boolean
  hevc: boolean
  av1: boolean
}

/**
 * Кодек при настройке «авто». Moonlight сам выбирает HEVC, если игрок его декодирует аппаратно, а AV1 обходит.
 * AV1 даёт ту же картинку при ещё меньшем битрейте, но на слабых каналах через Radmin не проверен —
 * берём его только по выбору игрока («Качество») и если обе видеокарты умеют AV1 аппаратно. HEVC — когда оба умеют.
 * constrained (канал ограничивает качество) пока только для журнала.
 * Неизвестно (старый хост, нет помощника) или 4:4:4 — решает Moonlight.
 * Возвращает 'auto', если выбирать нечего.
 */
export function chooseCodec(o: { setting: Codec; host?: HostEncoder; client?: DecoderCaps; constrained: boolean; priority: StreamPriority; yuv444: boolean }): Codec {
  if (o.setting !== 'auto' || !o.host || !o.client || o.yuv444) return o.setting
  // Кодирование на процессоре: H.264 заметно быстрее HEVC и AV1.
  if (o.host.vendor === 'software') return 'H.264'
  if (CLIENT_TUNING[o.priority].av1 && o.host.av1 && o.client.av1) return 'AV1'
  if (o.host.hevc && o.client.hevc) return 'HEVC'
  return 'auto'
}

/** Битрейт, который Moonlight взял бы сам для такого разрешения и частоты (20 Мбит/с на 1080p60). */
export function naturalBitrate(width: number, height: number, fps: number): number {
  return Math.round((20000 * ((width * height) / (1920 * 1080)) * Math.max(fps, 30)) / 60)
}
