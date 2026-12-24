import type { ClientPriority, EncoderPreset, HostSettings, LossProtection, StreamPriority, VpnKind } from './types'

/**
 * Режим трансляции. Хост выбирает его в настройках, и он меняет сразу несколько вещей:
 * — у хоста: долю избыточных пакетов (FEC), пресет кодировщика и потолок битрейта на игрока;
 * — у игроков с режимом «Как у хоста»: долю канала под видео, выравнивание кадров, AV1 и то,
 *   как быстро автоподбор снижает и поднимает качество.
 * «Баланс» — ровно то, что было в 0.6 (Radmin без рывков): P1, FEC 20%, 20 Мбит/с одному игроку.
 */
export const STREAM_MODES: readonly StreamPriority[] = ['stable', 'balanced', 'latency', 'quality']

export interface HostTuning {
  /**
   * Избыточные пакеты, %: больше — потеря части пакетов не портит кадр. Трафика больше не становится: Apollo вычитает
   * их долю из битрейта, то есть платим чёткостью (rtsp.cpp: bitrate × (100 − fec) / 100).
   */
  fec: number
  encoder: Exclude<EncoderPreset, 'auto' | 'custom'>
  /** Двухпроходное кодирование NVENC: в четверть разрешения держит кадры ровными по размеру (без всплесков в сети). */
  twoPass: 'disabled' | 'quarter_res'
  /** Множитель потолка битрейта «Авто» на игрока. */
  capFactor: number
}

export const HOST_TUNING: Record<StreamPriority, HostTuning> = {
  // Вдвое больше защиты при том же потолке: в сети ~17 Мбит/с против ~19 у «Баланса» (одному игроку, потолок 20).
  stable: { fec: 40, encoder: 'latency', twoPass: 'quarter_res', capFactor: 1 },
  balanced: { fec: 20, encoder: 'latency', twoPass: 'quarter_res', capFactor: 1 },
  // Без второго прохода кодирование короче, а потолок ниже — кадры меньше и короче очередь в сети.
  latency: { fec: 15, encoder: 'latency', twoPass: 'disabled', capFactor: 0.85 },
  // NVENC P5 с адаптивным квантованием и потолок ×1,5: нужен хороший исходящий канал у хоста.
  quality: { fec: 20, encoder: 'quality', twoPass: 'quarter_res', capFactor: 1.5 }
}

export interface ClientTuning {
  /** Доля замеренного канала под весь поток (видео, избыточные пакеты, звук): чем больше запас, тем короче очередь. */
  share: number
  /**
   * Доля на неровном канале (Wi-Fi, ретранслятор, постоянные потери, замер пришлось повторить): провалы такого
   * канала длятся секунды и минуты, а замер видит 3–7 с — нужен запас больше.
   */
  unevenShare: number
  /** Выравнивание кадров в Moonlight: плавнее при неровной сети, но плюс кадр задержки. */
  framePacing: boolean
  /** AV1, если обе видеокарты умеют его аппаратно. */
  av1: boolean
  /** Через сколько секунд потерь автоподбор снижает качество. */
  lowerAfterMs: number
  /** Во сколько раз снижается битрейт за ступень. */
  lowerFactor: number
  /** Через сколько минут хорошей связи возвращается замеренное качество. */
  raiseAfterMs: number
}

export const CLIENT_TUNING: Record<StreamPriority, ClientTuning> = {
  stable: { share: 0.5, unevenShare: 0.38, framePacing: true, av1: false, lowerAfterMs: 8000, lowerFactor: 0.65, raiseAfterMs: 10 * 60_000 },
  balanced: { share: 0.68, unevenShare: 0.55, framePacing: false, av1: false, lowerAfterMs: 15_000, lowerFactor: 0.7, raiseAfterMs: 5 * 60_000 },
  latency: { share: 0.63, unevenShare: 0.51, framePacing: false, av1: false, lowerAfterMs: 10_000, lowerFactor: 0.7, raiseAfterMs: 5 * 60_000 },
  quality: { share: 0.77, unevenShare: 0.61, framePacing: true, av1: true, lowerAfterMs: 20_000, lowerFactor: 0.8, raiseAfterMs: 3 * 60_000 }
}

export interface NetTuning {
  /** Доля замеренного канала под поток — не больше этой, в любом режиме. */
  maxShare: number
  /** Ровный прямой канал: битрейт выше обычного потолка «Авто», но не выше этого, кбит/с (и не выше wideCapKbps хоста). 0 — не даём. */
  wideKbps: number
  /** Потери не зависят от битрейта (UDP): если снижение не помогло, возвращаемся к прежнему. */
  lossIndependent: boolean
  /** Что меняется, если игрок подключён кабелем. */
  wired?: Partial<Pick<NetTuning, 'maxShare' | 'wideKbps'>>
}

/**
 * Свои настройки автоподбора для каждой сети. Замеры на двух ПК через плохой Wi-Fi, 2026-12-24 (около 70 запусков):
 * — Radmin соединяет по TCP: потерянное досылается, и до 15 Мбит/с почти нет рывков (в среднем 1,4% кадров), а выше
 *   поток захлёбывается (17,5 и 20 — 5–6%, до 23% и задержка до 0,9 с; 40 — 36%). Канал он при этом показывает 25–29 Мбит/с:
 *   0,52 от него — 13,5–15,5. Ниже 15 лучше не становится.
 * — Tailscale (как и NetBird — WireGuard по UDP): потери Wi-Fi одинаковы на 20 и на 40 Мбит/с (1,6 и 1,9%), задержка ровная.
 *   FEC 40% вместо 20% рывков не убавил: Wi-Fi теряет сразу 40–60% кадра.
 * По кабелю Radmin другой (там же, 5 кругов): 15–30 Мбит/с — 0% кадров почти в каждом запуске, на 40 — срывы в каждом. Поэтому
 * по кабелю ограничения доли нет, а потолок — 30 Мбит/с. Не знаем, кабель ли, — считаем, что Wi-Fi.
 * — Tailscale по кабелю на 60 Мбит/с терял 1–8% кадров, на 40 — 0,5–3%: выше 40 не поднимаемся и в «Качестве».
 *   Если у игрока порт 100 Мбит/с, UDP с 25–30 Мбит/с рвётся (всплески кадров не помещаются в буфер коммутатора),
 *   а Radmin держит 25–30: такой предел виден замеру, и автоподбор берёт 13–18.
 * NetBird отдельно не мерили, ZeroTier и другие — как раньше.
 */
export const NET_TUNING: Record<VpnKind, NetTuning> = {
  radmin: { maxShare: 0.52, wideKbps: 0, lossIndependent: false, wired: { maxShare: 1, wideKbps: 30_000 } },
  netbird: { maxShare: 1, wideKbps: 40_000, lossIndependent: true },
  tailscale: { maxShare: 1, wideKbps: 40_000, lossIndependent: true },
  zerotier: { maxShare: 1, wideKbps: 0, lossIndependent: false },
  other: { maxShare: 1, wideKbps: 0, lossIndependent: false }
}

/** Настройки сети с учётом того, как подключён игрок. */
export function netTuning(kind: VpnKind | undefined, wired: boolean): NetTuning {
  const t = NET_TUNING[kind ?? 'other']
  return wired ? { ...t, ...t.wired } : t
}

export const FEC_PERCENT: Record<Exclude<LossProtection, 'auto'>, number> = { low: 10, normal: 20, high: 30, max: 40 }

export const isMode = (v: unknown): v is StreamPriority => STREAM_MODES.includes(v as StreamPriority)

/** FEC хоста: «Авто» — по режиму, иначе выбранное вручную. */
export function hostFec(h: Pick<HostSettings, 'mode' | 'lossProtection'>): number {
  return h.lossProtection === 'auto' ? HOST_TUNING[h.mode].fec : FEC_PERCENT[h.lossProtection]
}

/** Пресет кодировщика хоста: «Авто» — по режиму. */
export function hostEncoder(h: Pick<HostSettings, 'mode' | 'encoderPreset'>): Exclude<EncoderPreset, 'auto'> {
  return h.encoderPreset === 'auto' ? HOST_TUNING[h.mode].encoder : h.encoderPreset
}

/** Режим, по которому подстраивается игрок: свой или хоста (старый хост режим не сообщает — «Баланс»). */
export function clientMode(priority: ClientPriority, hostMode?: StreamPriority): StreamPriority {
  return priority === 'auto' ? (hostMode ?? 'balanced') : priority
}
