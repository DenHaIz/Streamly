import type { ClientPriority, EncoderPreset, HostSettings, LossProtection, StreamPriority } from './types'

/**
 * Режим трансляции. Хост выбирает его в настройках, и он меняет сразу несколько вещей:
 * — у хоста: долю избыточных пакетов (FEC), пресет кодировщика и потолок битрейта на игрока;
 * — у игроков с режимом «Как у хоста»: долю канала под видео, выравнивание кадров, AV1 и то,
 *   как быстро автоподбор снижает и поднимает качество.
 * «Баланс» — ровно то, что было в 0.6 (Radmin без рывков): P1, FEC 20%, 20 Мбит/с одному игроку.
 */
export const STREAM_MODES: readonly StreamPriority[] = ['stable', 'balanced', 'latency', 'quality']

export interface HostTuning {
  /** Избыточные пакеты, %: больше — потеря части пакетов не портит кадр, но трафика больше. */
  fec: number
  encoder: Exclude<EncoderPreset, 'auto' | 'custom'>
  /** Двухпроходное кодирование NVENC: в четверть разрешения держит кадры ровными по размеру (без всплесков в сети). */
  twoPass: 'disabled' | 'quarter_res'
  /** Множитель потолка битрейта «Авто» на игрока. */
  capFactor: number
}

export const HOST_TUNING: Record<StreamPriority, HostTuning> = {
  // Меньше битрейт и больше FEC: поток в сумме даже легче «Баланса» (~19 против ~24 Мбит/с одному игроку).
  stable: { fec: 30, encoder: 'latency', twoPass: 'quarter_res', capFactor: 0.75 },
  balanced: { fec: 20, encoder: 'latency', twoPass: 'quarter_res', capFactor: 1 },
  // Без второго прохода кодирование короче, а потолок ниже — кадры меньше и короче очередь в сети.
  latency: { fec: 15, encoder: 'latency', twoPass: 'disabled', capFactor: 0.85 },
  // NVENC P5 с адаптивным квантованием и потолок ×1,5: нужен хороший исходящий канал у хоста.
  quality: { fec: 20, encoder: 'quality', twoPass: 'quarter_res', capFactor: 1.5 }
}

export interface ClientTuning {
  /** Доля замеренного канала под видео: чем больше запас, тем короче очередь и ниже задержка. */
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
  stable: { share: 0.65, unevenShare: 0.5, framePacing: true, av1: false, lowerAfterMs: 8000, lowerFactor: 0.65, raiseAfterMs: 10 * 60_000 },
  balanced: { share: 0.8, unevenShare: 0.68, framePacing: false, av1: false, lowerAfterMs: 15_000, lowerFactor: 0.7, raiseAfterMs: 5 * 60_000 },
  latency: { share: 0.7, unevenShare: 0.6, framePacing: false, av1: false, lowerAfterMs: 10_000, lowerFactor: 0.7, raiseAfterMs: 5 * 60_000 },
  quality: { share: 0.9, unevenShare: 0.76, framePacing: true, av1: true, lowerAfterMs: 20_000, lowerFactor: 0.8, raiseAfterMs: 3 * 60_000 }
}

export const FEC_PERCENT: Record<Exclude<LossProtection, 'auto'>, number> = { low: 10, normal: 20, high: 30 }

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
