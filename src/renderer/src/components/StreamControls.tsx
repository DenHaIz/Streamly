import { AnimatePresence, motion } from 'framer-motion'
import { Activity, Eye, Radar, EyeOff, Gamepad2, Hand, Headphones, Keyboard, Lock, Mouse, RotateCw, TriangleAlert, Volume1, Volume2, VolumeX, Wand2 } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { NO_INPUT, type InputPerms } from '@shared/perms'
import type { QualityProfile } from '@shared/types'
import { useShallow } from 'zustand/react/shallow'
import { useApp } from '@/store/app'
import { api } from '@/lib/bridge'
import { currentPreset, PRESETS, type Preset } from '@/lib/quality'
import { Button, Collapse, Segmented, Slider, spring, Switch } from '@/components/ui'
import { ChannelCheckModal } from '@/components/ChannelCheck'

/**
 * Управление трансляцией у игрока: громкость, Discord хоста, свой ввод, качество.
 * Используется в меню Alt+Q и на экране «Идёт трансляция».
 */
export function StreamControls() {
  return (
    <div className="stream-controls">
      <NetworkWarning />
      <VolumeRow />
      <ChatRow />
      <InputRow />
      <GamepadRow />
      <QualityRow />
    </div>
  )
}

/** Качество, которое сейчас действует для этого хоста: своё для хоста или общее. */
export function useHostQuality(): { address?: string; quality: QualityProfile; perHost: boolean } {
  const st = useApp((s) => s.settings!.stream)
  const hostQuality = useApp((s) => s.settings!.hostQuality)
  const address = useApp((s) => s.client.host?.address)
  const own = address ? hostQuality[address] : undefined
  return { address, quality: own ?? { resolution: st.resolution, fps: st.fps, bitrateKbps: st.bitrateKbps }, perHost: !!own }
}

/** Запомнить качество для текущего хоста и перезапустить трансляцию. */
export async function applyHostQuality(address: string | undefined, q: QualityProfile): Promise<void> {
  const update = useApp.getState().updateSettings
  if (address) await update({ hostQuality: { [address]: q } })
  else await update({ stream: q })
  await api().client.restartStream()
}

/** Громкость до выключения звука. */
let lastAudible = 100

/**
 * Громкость трансляции: ползунок двигается сразу, а в настройки (и в Windows) значение уходит с паузой.
 * Пока ползунок тянут, эхо прежних сохранений его не дёргает назад.
 */
export function useVolume(): [number, (v: number) => void, () => void] {
  const saved = useApp((s) => s.settings!.stream.volume)
  const update = useApp((s) => s.updateSettings)
  const [vol, setVol] = useState(saved)
  const timer = useRef<number | undefined>(undefined)
  const lastChange = useRef(0)
  const pending = useRef<number | null>(null)
  useEffect(() => {
    if (Date.now() - lastChange.current > 700) setVol(saved)
  }, [saved])
  // Меню закрыли сразу после движения ползунка: последнее значение всё равно сохраняем.
  useEffect(
    () => () => {
      window.clearTimeout(timer.current)
      if (pending.current !== null) void useApp.getState().updateSettings({ stream: { volume: pending.current } })
      pending.current = null
    },
    []
  )
  const change = (v: number): void => {
    // Новое движение ползунка: с какой громкости начали, к той и вернёт «Включить звук».
    if (vol > 0 && Date.now() - lastChange.current > 700) lastAudible = vol
    setVol(v)
    lastChange.current = Date.now()
    pending.current = v
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => {
      pending.current = null
      void update({ stream: { volume: v } })
    }, 90)
  }
  const toggleMute = (): void => {
    if (vol > 0) lastAudible = vol
    change(vol === 0 ? lastAudible : 0)
  }
  return [vol, change, toggleMute]
}

function VolumeRow() {
  const { t } = useTranslation()
  const [vol, change, toggleMute] = useVolume()
  const Icon = vol === 0 ? VolumeX : vol < 50 ? Volume1 : Volume2
  return (
    <div className="sc-row">
      <button className="sc-icon btn btn-ghost icon-btn" onClick={toggleMute} aria-label={vol === 0 ? t('stream.unmute') : t('stream.mute')} title={vol === 0 ? t('stream.unmute') : t('stream.mute')}>
        <Icon size={18} />
      </button>
      <div className="sc-main">
        <div className="sc-title">{t('stream.volume')}</div>
        <Slider value={vol} onChange={change} label={t('stream.volume')} />
      </div>
      <span className="sc-value">{vol}%</span>
    </div>
  )
}

function ChatRow() {
  const { t } = useTranslation()
  const mute = useApp((s) => s.settings!.stream.muteHostChat)
  const chat = useApp((s) => s.client.hostChat)
  const update = useApp((s) => s.updateSettings)
  let status: { text: string; tone: string }
  if (!chat) status = { text: t('stream.chatUnknown'), tone: '' }
  else if (!chat.control) status = { text: t('stream.chatUnavailable'), tone: 'warn' }
  else if (!mute) status = { text: t('stream.chatIncluded'), tone: '' }
  else if (chat.excluded) status = { text: t('stream.chatExcluded'), tone: 'ok' }
  else status = { text: t('stream.chatPending'), tone: '' }
  return (
    <div className="sc-row">
      <span className="sc-icon">
        <Headphones size={18} />
      </span>
      <div className="sc-main">
        <div className="sc-title">{t('stream.muteChat')}</div>
        <AnimatePresence mode="wait" initial={false}>
          <motion.div key={status.text} className={`sc-hint ${status.tone}`} initial={{ opacity: 0, y: 3 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -3 }} transition={{ duration: 0.15 }}>
            {status.text}
          </motion.div>
        </AnimatePresence>
      </div>
      <Switch checked={mute} onChange={(v) => void update({ stream: { muteHostChat: v } })} label={t('stream.muteChat')} />
    </div>
  )
}

function InputRow() {
  const { t } = useTranslation()
  const perms = useApp((s) => s.client.perms)
  const selfOff = useApp((s) => s.client.selfOff) ?? NO_INPUT
  const request = useApp((s) => s.client.inputRequest)
  const paused = useApp((s) => s.client.inputPaused)
  const items: { key: keyof InputPerms; icon: ReactNode }[] = [
    { key: 'keyboard', icon: <Keyboard size={17} /> },
    { key: 'mouse', icon: <Mouse size={17} /> },
    { key: 'gamepad', icon: <Gamepad2 size={17} /> }
  ]
  const locked = items.filter(({ key }) => !perms?.[key]).map(({ key }) => key)
  const ask = (): void => void api().client.requestInput(Object.fromEntries(locked.map((k) => [k, true])))
  return (
    <div className="sc-block">
      <div className="sc-title">{t('stream.myInput')}</div>
      <div className="sc-hint">{t('stream.myInputHint')}</div>
      <AnimatePresence initial={false}>
        {paused && (
          <motion.div className="sc-hint warn" style={{ overflow: 'hidden' }} initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: 'auto' }} exit={{ opacity: 0, height: 0 }}>
            {t('stream.pausedByHost')}
          </motion.div>
        )}
      </AnimatePresence>
      <div className="perms">
        {items.map(({ key, icon }) => {
          const byHost = !perms?.[key]
          const on = !byHost && !selfOff[key] && !paused
          const label = t(`host.${key}`)
          return (
            <motion.button
              key={key}
              className={`perm ${on ? 'on' : ''}`}
              aria-pressed={on}
              disabled={byHost || !!paused}
              title={byHost ? t('stream.offByHost') : paused ? t('stream.pausedByHost') : label}
              onClick={() => void api().client.setSelfOff({ [key]: !selfOff[key] })}
              whileTap={byHost || paused ? undefined : { scale: 0.92 }}
              transition={spring}
            >
              <span className="perm-icon">{byHost ? <Lock size={15} /> : icon}</span>
              {label}
              <motion.span className="perm-led" animate={{ opacity: on ? 1 : 0.25, scale: on ? 1 : 0.7 }} transition={spring} />
            </motion.button>
          )
        })}
      </div>
      <AnimatePresence initial={false}>
        {locked.length > 0 && (
          <motion.div className="sc-apply" style={{ overflow: 'hidden' }} initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: 'auto' }} exit={{ opacity: 0, height: 0 }} transition={spring}>
            <span className={`sc-hint ${request === 'denied' ? 'warn' : ''}`}>
              {request === 'pending' ? t('stream.requestPending') : request === 'denied' ? t('stream.requestDenied') : t('stream.requestHint')}
            </span>
            <Button size="sm" icon={<Hand size={14} />} loading={request === 'pending'} disabled={request === 'denied'} onClick={ask}>
              {t('stream.requestControl')}
            </Button>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}

/**
 * Геймпад двоится или завис: быстрый перезапуск трансляции (хост создаёт виртуальные геймпады заново)
 * и режим «все геймпады как один» против двойных устройств (Steam Input, DS4Windows).
 */
function GamepadRow() {
  const { t } = useTranslation()
  const allowed = useApp((s) => !!s.client.perms?.gamepad)
  const restarting = useApp((s) => !!s.client.restarting)
  const single = useApp((s) => s.settings!.stream.singleGamepad)
  const update = useApp((s) => s.updateSettings)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    if (!restarting) setBusy(false)
  }, [restarting])
  const [showPads, setShowPads] = useState(false)
  const pads = useApp((s) => s.client.pads)
  const identify = useApp((s) => s.client.padIdentify)
  const reset = (): void => {
    setBusy(true)
    void api()
      .client.resetGamepad()
      .then((ok) => !ok && setBusy(false))
  }
  return (
    <div className="sc-block">
      <div className="sc-row inner">
        <span className="sc-icon">
          <Gamepad2 size={18} />
        </span>
        <div className="sc-main">
          <div className="sc-title">{t('stream.gamepadTitle')}</div>
          <div className="sc-hint">{allowed ? t('stream.gamepadHint') : t('stream.gamepadOff')}</div>
        </div>
        {/* Глаз: номера геймпадов у хоста (кто первый игрок, кто второй). */}
        <button
          className={`btn btn-ghost icon-btn pad-eye ${showPads ? 'active' : ''}`}
          onClick={() => setShowPads(!showPads)}
          title={t('stream.padsTitle')}
          aria-label={t('stream.padsTitle')}
          aria-expanded={showPads}
        >
          {showPads ? <EyeOff size={16} /> : <Eye size={16} />}
        </button>
        <Button size="sm" icon={<RotateCw size={14} />} loading={busy && restarting} disabled={busy || !allowed} onClick={reset}>
          {t('stream.gamepadReset')}
        </Button>
      </div>
      <Collapse open={showPads}>
        <div className="pads-panel">
          <div className="sc-hint">{t('stream.padsHint')}</div>
          {pads?.length ? (
            <ul className="pads-list">
              {pads.map((p, i) => (
                <li key={`${p.nickname}-${p.slot ?? 0}-${i}`} className={p.you ? 'you' : ''}>
                  <span className={`pad-num ${p.slot ? '' : 'none'}`}>{p.slot ?? '—'}</span>
                  <span className="pad-name">{p.you ? t('stream.padsYou', { name: p.nickname }) : p.nickname}</span>
                </li>
              ))}
            </ul>
          ) : (
            <div className="sc-hint">{t('stream.padsUnknown')}</div>
          )}
          <div className="sc-apply">
            <span className={`sc-hint ${identify === 'notFound' ? 'warn' : identify === 'done' ? 'ok' : ''}`}>
              {identify === 'waiting' ? t('stream.identifyWaiting') : identify === 'notFound' ? t('stream.identifyNotFound') : identify === 'done' ? t('stream.identifyDone') : t('stream.identifyHint')}
            </span>
            <Button size="sm" icon={<Gamepad2 size={14} />} loading={identify === 'waiting'} disabled={!allowed || identify === 'waiting'} onClick={() => void api().client.identifyPad()}>
              {t('stream.identify')}
            </Button>
          </div>
        </div>
      </Collapse>
      <div className="sc-row inner">
        <span className="sc-icon" />
        <div className="sc-main">
          <div className="sc-title">{t('settings.singleGamepad')}</div>
          <div className="sc-hint">{t('settings.singleGamepadTip')}</div>
        </div>
        <Switch
          checked={single}
          label={t('settings.singleGamepad')}
          onChange={(v) => {
            // Режим меняется только с перезапуском трансляции: делаем его сразу.
            void update({ stream: { singleGamepad: v } }).then(() => reset())
          }}
        />
      </div>
    </div>
  )
}

function QualityRow() {
  const { t } = useTranslation()
  const auto = useApp((s) => s.settings!.stream.autoQuality)
  const active = useApp((s) => s.client.active)
  const restarting = useApp((s) => s.client.restarting)
  const update = useApp((s) => s.updateSettings)
  const { address, quality, perHost } = useHostQuality()
  const applied = currentPreset(quality)
  const [choice, setChoice] = useState<Preset | 'custom'>(applied)
  useEffect(() => setChoice(applied), [applied])
  return (
    <div className="sc-block">
      <div className="sc-row-head">
        <div className="sc-title">{t('stream.quality')}</div>
        <label className="sc-auto">
          <Wand2 size={14} />
          {t('stream.auto')}
          <Switch checked={auto} onChange={(v) => void update({ stream: { autoQuality: v } })} label={t('settings.autoQuality')} />
        </label>
      </div>
      {auto ? (
        <div className="sc-hint">{active?.auto ? t('stream.autoActive', { summary: summary(active, t) }) : t('stream.autoNext')}</div>
      ) : (
        <>
          <Segmented<Preset | 'custom'>
            value={choice}
            onChange={setChoice}
            options={(['economy', 'balanced', 'high', ...(applied === 'custom' ? (['custom'] as const) : [])] as const).map((v) => ({ value: v, label: t(`settings.presets.${v}`) }))}
          />
          {perHost && choice === applied && <div className="sc-hint">{t('stream.perHost')}</div>}
        </>
      )}
      <AnimatePresence initial={false}>
        {/* «Авто» только что выключили: трансляция ещё идёт с автоматическим качеством, выбранное надо применить. */}
        {((!auto && (choice !== applied || !!active?.auto)) || restarting) && (
          <motion.div className="sc-apply" style={{ overflow: 'hidden' }} initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: 'auto' }} exit={{ opacity: 0, height: 0 }} transition={spring}>
            <span className="sc-hint">{restarting ? t('stream.restarting') : t('stream.applyHint')}</span>
            <Button
              size="sm"
              variant="primary"
              icon={<RotateCw size={14} />}
              loading={restarting}
              onClick={() => void (choice === 'custom' || choice === applied ? api().client.restartStream() : applyHostQuality(address, PRESETS[choice]))}
            >
              {t('stream.apply')}
            </Button>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}

type TFn = (k: string, o?: Record<string, unknown>) => string

export function summary(a: { width: number; height: number; fps: number; bitrateKbps: number }, t: TFn): string {
  return [a.height ? `${a.height}p` : null, `${a.fps} FPS`, a.bitrateKbps ? t('settings.mbps', { value: Math.round(a.bitrateKbps / 100) / 10 }) : t('settings.bitrateAuto')]
    .filter(Boolean)
    .join(' · ')
}

/** Moonlight сообщает о потерях: предлагаем снизить качество в одно нажатие. */
export function NetworkWarning() {
  const { t } = useTranslation()
  const poor = useApp((s) => s.client.poorNetwork)
  const jitter = useApp((s) => s.client.jitterMs)
  const rtt = useApp((s) => s.client.rttMs)
  const reconnecting = useApp((s) => !!s.client.reconnecting || !!s.client.signalLost)
  const signalLost = useApp((s) => !!s.client.signalLost)
  const autoLowered = useApp((s) => s.client.autoLowered)
  const lossNotBitrate = useApp((s) => !!s.client.lossNotBitrate)
  const congested = useApp((s) => !!s.client.congested)
  const auto = useApp((s) => s.settings!.stream.autoQuality)
  const { address, quality } = useHostQuality()
  const unstable = (jitter ?? 0) >= 25 || (rtt ?? 0) >= 120
  const economy = currentPreset(quality) === 'economy'
  let text: string | null = null
  if (signalLost) text = t('stream.signalLost')
  else if (reconnecting) text = t('stream.reconnecting')
  else if (poor) text = auto ? t(lossNotBitrate ? 'stream.poorNotBitrate' : 'stream.poorNetworkAuto') : t('stream.poorNetwork')
  else if (congested) text = auto ? t('stream.congestedAuto') : t('stream.congested')
  else if (unstable) text = t('stream.unstable', { jitter: jitter ?? 0, rtt: rtt ?? 0 })
  else if (autoLowered) text = t('stream.autoLowered')
  return (
    <AnimatePresence initial={false}>
      {text && (
        <motion.div className={`sc-warning ${autoLowered && !poor && !congested && !unstable && !reconnecting ? 'info' : ''}`} style={{ overflow: 'hidden' }} initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: 'auto' }} exit={{ opacity: 0, height: 0 }} transition={spring}>
          {reconnecting ? <RotateCw size={17} className="spin" /> : <TriangleAlert size={17} />}
          <span style={{ flex: 1 }}>{text}</span>
          {!auto && !economy && !reconnecting && (poor || congested || unstable) && (
            <Button size="sm" onClick={() => void applyHostQuality(address, PRESETS.economy)}>
              {t('stream.lowerQuality')}
            </Button>
          )}
        </motion.div>
      )}
    </AnimatePresence>
  )
}

/**
 * Статистика трансляции: задержка и разброс, канал, качество, кодировщик хоста, сеть.
 * «Подробно» включает статистику самого Moonlight поверх картинки.
 */
export function StreamStats({ withMoonlight }: { withMoonlight?: boolean }) {
  const { t } = useTranslation()
  const { c, items, enc } = useStatItems()
  const hostAddress = c.hostAddress
  const [check, setCheck] = useState(false)
  return (
    <div className="sc-block stats-block">
      <div className="sc-row-head">
        <div className="sc-title">
          <Activity size={14} /> {t('stats.title')}
        </div>
        <div className="sc-head-actions">
          {hostAddress && (
            <Button size="sm" variant="ghost" icon={<Radar size={14} />} onClick={() => setCheck(true)} title={t('settings.channelTip')}>
              {t('settings.channel')}
            </Button>
          )}
          {withMoonlight && (
            <Button size="sm" variant="ghost" onClick={() => void api().overlay.toggleStats()} title={t('stats.moonlightHint')}>
              {t('stats.moonlight')}
            </Button>
          )}
        </div>
      </div>
      <ChannelCheckModal open={check} address={hostAddress} onClose={() => setCheck(false)} />
      <div className="stats-grid">
        {items.map((i) => (
          <div key={i.label} className="stat">
            <span className="stat-label">{i.label}</span>
            <span className={`stat-value ${i.tone ?? ''}`}>{i.value}</span>
          </div>
        ))}
      </div>
      <StatTips c={c} software={enc?.vendor === 'software'} />
    </div>
  )
}

/** Советы под статистикой: потери не от битрейта, скачки пинга, ретранслятор, Wi-Fi, кодирование процессором. */
export function StatTips({ c, software }: { c: ReturnType<typeof useStatItems>['c']; software: boolean }) {
  const { t } = useTranslation()
  if (!(c.relaySuspect || c.wifi || software || c.pingSpikes || c.lossNotBitrate)) return null
  return (
    <div className="stats-tips">
      {c.lossNotBitrate && <div className="sc-hint warn">{t('stats.lossNotBitrate')}</div>}
      {c.pingSpikes && (
        <div className="sc-hint warn">
          {t(c.pingSpikes.cause === 'line' ? 'stats.spikesLine' : c.pingSpikes.cause === 'route' ? 'stats.spikesRoute' : 'stats.spikes', { ms: c.pingSpikes.maxMs, count: c.pingSpikes.count })}
        </div>
      )}
      {c.relaySuspect && <div className="sc-hint warn">{t('stats.relayTip')}</div>}
      {c.wifi && <div className="sc-hint">{t('stats.wifiTip')}</div>}
      {software && <div className="sc-hint warn">{t('stats.softwareTip')}</div>}
    </div>
  )
}

/** Пункты статистики трансляции (для блока статистики и окна «Статистика и сеть» в меню Alt+Q). */
export function useStatItems() {
  const { t } = useTranslation()
  // Только поля статистики: остальное состояние клиента не перерисовывает блок.
  const c = useApp(
    useShallow((s) => ({
      rttMs: s.client.rttMs,
      jitterMs: s.client.jitterMs,
      speedMbps: s.client.speedMbps,
      probe: s.client.probe,
      queueMs: s.client.queueMs,
      congested: s.client.congested,
      active: s.client.active,
      policy: s.client.policy,
      poorNetwork: s.client.poorNetwork,
      wifi: s.client.wifi,
      relaySuspect: s.client.relaySuspect,
      mode: s.client.mode,
      via: s.client.via,
      viaDirect: s.client.viaDirect,
      pingSpikes: s.client.pingSpikes,
      lossNotBitrate: s.client.lossNotBitrate,
      hostAddress: s.client.host?.address
    }))
  )
  const enc = c.policy?.encoder
  const items: { label: string; value: string; tone?: 'warn' | 'ok' }[] = [
    {
      label: t('stats.latency'),
      value: c.rttMs !== undefined ? `${c.rttMs} ${t('stats.ms')}${c.jitterMs !== undefined ? ` ± ${c.jitterMs}` : ''}` : '—',
      tone: (c.jitterMs ?? 0) >= 25 || (c.rttMs ?? 0) >= 80 ? 'warn' : undefined
    },
    {
      label: t('stats.channel'),
      // Замер по UDP, не упёршийся в канал: известно только, что канал не меньше.
      value: c.speedMbps === undefined ? t('stats.notMeasured') : c.probe?.kind === 'udp' && !c.probe.saturated ? t('stats.atLeast', { value: c.speedMbps }) : t('settings.mbps', { value: c.speedMbps })
    },
    ...(c.queueMs !== undefined
      ? [{ label: t('stats.queue'), value: c.congested ? `${c.queueMs} ${t('stats.ms')} · ${t('stats.congested')}` : `${c.queueMs} ${t('stats.ms')}`, tone: c.congested ? ('warn' as const) : undefined }]
      : []),
    {
      label: t('stats.quality'),
      value: c.active ? summary(c.active, t) + (c.active.codec ? ` · ${c.active.codec}` : '') + (c.active.auto ? ` · ${t('stream.auto').toLowerCase()}` : '') : '—'
    },
    {
      label: t('stats.encoder'),
      value: enc ? [t(`host.encoders.${enc.vendor}`), [enc.av1 && 'AV1', enc.hevc && 'HEVC'].filter(Boolean).join(', ') || 'H.264'].join(' · ') : '—',
      tone: enc?.vendor === 'software' ? 'warn' : undefined
    },
    ...(c.mode || c.via
      ? [
          {
            // Режим и сеть: видно, под что подстроен поток и идёт ли он напрямую.
            label: t('stats.path'),
            value: [c.mode && t(`settings.modes.${c.mode}`), c.via && t(`settings.netNames.${c.via}`), c.viaDirect !== undefined && (c.viaDirect ? t('channel.direct') : t('channel.relayed')).toLowerCase()]
              .filter(Boolean)
              .join(' · '),
            tone: c.viaDirect === false ? ('warn' as const) : undefined
          }
        ]
      : []),
    {
      label: t('stats.network'),
      value: c.poorNetwork ? t('stats.losing') : c.congested ? t('stats.congested') : c.wifi ? t('stats.wifi') : t('stats.ok'),
      tone: c.poorNetwork || c.congested || c.wifi ? 'warn' : 'ok'
    }
  ]
  return { c, items, enc }
}
