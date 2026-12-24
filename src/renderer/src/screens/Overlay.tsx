import {
  Activity,
  AppWindow,
  ArrowRight,
  Clock,
  Eye,
  Gamepad2,
  Gauge,
  Hand,
  Headphones,
  House,
  Image as ImageIcon,
  Keyboard,
  Lock,
  LogOut,
  Maximize2,
  Minimize2,
  Monitor,
  Mouse,
  MousePointer2,
  Play,
  Radar,
  RotateCw,
  SlidersHorizontal,
  Users,
  Volume1,
  Volume2,
  VolumeX,
  X
} from 'lucide-react'
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { create } from 'zustand'
import { useShallow } from 'zustand/react/shallow'
import type { OverlayScreen, StreamWindowMode } from '@shared/ipc'
import { NO_INPUT, type InputPerms } from '@shared/perms'
import { CLIENT_TUNING, clientMode } from '@shared/modes'
import type { ClientPriority, Codec, QualityProfile, Resolution, StreamSettings } from '@shared/types'
import { useApp } from '@/store/app'
import { api } from '@/lib/bridge'
import { useResolvedTheme } from '@/lib/theme'
import { currentPreset, PRESETS, type Preset } from '@/lib/quality'
import { Button, Slider, Switch, usePresence } from '@/components/ui'
import { PixelLogo } from '@/components/PixelLogo'
import { ChannelCheckModal } from '@/components/ChannelCheck'
import { applyHostQuality, NetworkWarning, StatTips, summary, useHostQuality, useNetworkWarning, useStatItems, useVolume } from '@/components/StreamControls'
import { showKey } from '@/components/Hotkeys'

/**
 * Меню во время игры (Alt+Q) в духе оверлея Steam: прозрачное окно на весь монитор трансляции, игра под ним
 * приглушена, поверх — главное (звук, своё управление, качество, монитор и вид окна) и крупные кнопки
 * «Вернуться в игру» и «Отключиться». Остальное — за плитками «Ещё настройки»: плитка вырастает в окно
 * посередине экрана и уменьшается обратно. Esc закрывает сначала окно, потом меню; клик по пустому месту — меню.
 */
export function Overlay() {
  useResolvedTheme()
  const open = useApp((s) => s.overlay.open)
  // Меню собирается заново при каждом открытии: анимации появления и состояние (подтверждение выхода, окна) — с нуля.
  // Закрывается коротким затуханием. Главный процесс прячет окно, когда меню уже убрано ([data-top-menu]): иначе Windows
  // при следующем открытии на миг показывала бы его прошлый кадр.
  const mounted = usePresence(open, 110)
  // Открыли снова, пока прошлое ещё гасло, — это всё равно новое меню.
  const [opened, setOpened] = useState({ open, n: 0 })
  if (opened.open !== open) setOpened({ open, n: opened.n + (open ? 1 : 0) })
  return mounted ? <Menu key={opened.n} closing={!open} /> : null
}

type SheetKey = 'stats' | 'detail' | 'pads' | 'input'

function Menu({ closing }: { closing: boolean }) {
  const { t } = useTranslation()
  const [sheet, setSheet] = useState<SheetKey | null>(null)
  const tiles = useRef<Partial<Record<SheetKey, HTMLButtonElement | null>>>({})
  const close = (): void => void api().overlay.close()

  // Прошлая неудача со сменой вида окна к новому открытию меню не относится.
  useEffect(() => useModeFailed.setState({ failed: false }), [])

  // Для проверки вёрстки в браузере (npm run dev:web): ?sheet=stats|detail|pads|input — окно открыто сразу.
  useEffect(() => {
    if (!import.meta.env.DEV) return
    const k = new URLSearchParams(location.search).get('sheet') as SheetKey | null
    if (k) void document.fonts.ready.then(() => requestAnimationFrame(() => setSheet(k)))
  }, [])

  useEffect(() => {
    // Esc у окна «Ещё настройки» перехватывает само окно (см. SheetWindow).
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape' && !document.querySelector('.backdrop, .ovm-sheet')) close()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  // Клик по пустому месту (поля, промежутки между карточками) — вернуться в игру.
  const onDown = (e: React.MouseEvent): void => {
    if (sheet) return
    if ((e.target as HTMLElement).dataset.empty !== undefined) close()
  }

  const more: { k: SheetKey; icon: ReactNode; title: string; desc: string }[] = [
    { k: 'stats', icon: <Activity className="ovm-i" />, title: t('ovm.statsTitle'), desc: t('ovm.statsDesc') },
    { k: 'detail', icon: <SlidersHorizontal className="ovm-i" />, title: t('ovm.detailTitle'), desc: t('ovm.detailDesc') },
    { k: 'pads', icon: <Gamepad2 className="ovm-i" />, title: t('ovm.padsTitle'), desc: t('ovm.padsDesc') },
    { k: 'input', icon: <Mouse className="ovm-i" />, title: t('ovm.inputTitle'), desc: t('ovm.inputDesc') }
  ]
  const anchor = sheet ? tiles.current[sheet] : null
  const onClosed = (): void => setSheet(null)
  // Окно закрылось — фокус снова на его плитке (до этого она под окном и недоступна).
  const lastSheet = useRef<SheetKey | null>(null)
  useEffect(() => {
    if (!sheet && lastSheet.current) tiles.current[lastSheet.current]?.focus({ preventScroll: true })
    lastSheet.current = sheet
  }, [sheet])

  return (
    <div className="ovm" data-top-menu data-closing={closing ? '' : undefined} role="dialog" aria-label={t('overlay.title')} onMouseDown={onDown}>
      <TopBar inert={!!sheet} />
      <main className="ovm-stage" data-empty="" inert={!!sheet}>
        <div className="ovm-wrap" data-empty="">
          <div className="ovm-grid" data-empty="">
            <div className="ovm-col" data-empty="">
              <SoundCard />
              <InputCard />
            </div>
            <div className="ovm-col" data-empty="">
              <QualityCard />
            </div>
            <div className="ovm-col screen" data-empty="">
              <ScreenCard />
            </div>
          </div>
          <Notice />
          <div className="ovm-more" data-empty="">
            {more.map((m) => (
              <button
                key={m.k}
                ref={(el) => {
                  tiles.current[m.k] = el
                }}
                className="ovm-acc"
                onClick={() => setSheet(m.k)}
                aria-haspopup="dialog"
              >
                <span className="ovm-ico">{m.icon}</span>
                <span className="ovm-main">
                  <span className="ovm-t">{m.title}</span>
                  <span className="ovm-h ovm-acc-desc">{m.desc}</span>
                </span>
                <span className="ovm-acc-sum">
                  <MoreSummary k={m.k} />
                </span>
                <span className="ovm-open-i">
                  <Maximize2 className="ovm-i" />
                </span>
              </button>
            ))}
          </div>
        </div>
      </main>
      <Dock inert={!!sheet} />
      {sheet === 'stats' && anchor && <StatsSheet anchor={anchor} onClosed={onClosed} />}
      {sheet === 'detail' && anchor && <DetailSheet anchor={anchor} onClosed={onClosed} />}
      {sheet === 'pads' && anchor && <PadsSheet anchor={anchor} onClosed={onClosed} />}
      {sheet === 'input' && anchor && <InputSheet anchor={anchor} onClosed={onClosed} />}
    </div>
  )
}

// ---------------------------------------------------------------------------------------------
// Значки, которых нет в lucide: вид окна и уровни качества (полоски, как у сигнала).
// ---------------------------------------------------------------------------------------------

function Svg({ children }: { children: ReactNode }) {
  return (
    <svg className="ovm-i" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {children}
    </svg>
  )
}

const ModeFull = () => (
  <Svg>
    <rect x="2" y="3" width="20" height="14" rx="2" />
    <path d="M8 21h8M12 17v4M6 9V6.5h2.5M18 9V6.5h-2.5M6 11v2.5h2.5M18 11v2.5h-2.5" />
  </Svg>
)

const ModeBorderless = () => (
  <Svg>
    <rect x="2" y="3" width="20" height="14" rx="2" />
    <path d="M8 21h8M12 17v4" />
    <rect x="4.8" y="5.8" width="14.4" height="8.4" rx="1" fill="currentColor" stroke="none" opacity=".8" />
  </Svg>
)

const Bars = ({ level }: { level: 1 | 2 | 3 }) => (
  <Svg>
    {[
      [4, 15, 5],
      [10, 10, 10],
      [16, 5, 15]
    ].map(([x, y, h], i) => (
      <rect key={x} x={x} y={y} width="4" height={h} rx="1" fill="currentColor" stroke="none" opacity={i < level ? 1 : 0.28} />
    ))}
  </Svg>
)

// ---------------------------------------------------------------------------------------------
// Верхняя полоса: хост, время в игре, сеть; связь, качество, игроки, часы.
// ---------------------------------------------------------------------------------------------

/**
 * Строка между карточками и «Ещё настройки»: заголовок, а при проблемах со связью — предупреждение на том же месте.
 * Высота строки постоянная: раньше предупреждение появлялось над карточками и сдвигало всё меню.
 */
function Notice() {
  const { t } = useTranslation()
  const w = useNetworkWarning()
  return (
    <div className="ovm-slot" data-empty="">
      {w ? <NetworkWarning /> : <div className="ovm-more-title">{t('ovm.more')}</div>}
    </div>
  )
}

function TopBar({ inert }: { inert: boolean }) {
  const { t } = useTranslation()
  const c = useApp(
    useShallow((s) => ({
      name: s.client.host?.name,
      startedAt: s.client.startedAt,
      rtt: s.client.rttMs,
      jitter: s.client.jitterMs,
      poor: s.client.poorNetwork,
      congested: s.client.congested,
      active: s.client.active,
      via: s.client.via,
      viaDirect: s.client.viaDirect,
      players: s.client.pads?.length ?? 0
    }))
  )
  const codecSetting = useApp((s) => s.settings!.stream.codec)
  const tone = c.poor || (c.rtt ?? 0) >= 120 ? 'bad' : c.congested || (c.rtt ?? 0) >= 60 || (c.jitter ?? 0) >= 25 ? 'fair' : 'good'
  const path = [c.via && t(`settings.netNames.${c.via}`), c.viaDirect !== undefined && (c.viaDirect ? t('channel.direct') : t('channel.relayed')).toLowerCase()].filter(Boolean).join(', ')
  const codec = c.active?.codec ?? (codecSetting !== 'auto' ? codecSetting : undefined)
  const quality = c.active
    ? [c.active.height ? `${c.active.height}p` : null, `${c.active.fps} FPS`, c.active.bitrateKbps ? t('settings.mbps', { value: Math.round(c.active.bitrateKbps / 100) / 10 }) : null, codec]
        .filter(Boolean)
        .join(' · ')
    : null
  return (
    <header className="ovm-top" inert={inert}>
      <div className="ovm-top-in">
        <div className="ovm-brand">
          <span className="ovm-logo">
            <PixelLogo size={40} />
          </span>
          <div className="ovm-who">
            <b>{c.name ?? t('overlay.title')}</b>
            <span>
              <Clock className="ovm-i" />
              <Elapsed since={c.startedAt} /> {t('ovm.inGame')}
              {path && <>&nbsp;· {path}</>}
            </span>
          </div>
        </div>
        <div className="ovm-chips">
          {c.rtt !== undefined && (
            <span className={`ovm-chip ${tone}`}>
              <span className="ovm-dot" />
              {t(tone === 'good' ? 'ovm.linkGood' : tone === 'fair' ? 'ovm.linkFair' : 'ovm.linkBad', { ms: c.rtt })}
            </span>
          )}
          {quality && <span className="ovm-chip">{quality}</span>}
          {c.players >= 2 && (
            <span className="ovm-chip">
              <Users className="ovm-i" />
              {t('ovm.players', { count: c.players })}
            </span>
          )}
        </div>
        <WallClock />
        <button className="ovm-x" onClick={() => void api().overlay.close()} title={t('ovm.close')} aria-label={t('ovm.back')}>
          <X className="ovm-i" />
        </button>
      </div>
    </header>
  )
}

function Elapsed({ since }: { since?: number }) {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(id)
  }, [])
  if (!since) return <span>0:00</span>
  const s = Math.max(0, Math.floor((now - since) / 1000))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const sec = String(s % 60).padStart(2, '0')
  return <span>{h ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`}</span>
}

function WallClock() {
  const [now, setNow] = useState(new Date())
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 5000)
    return () => clearInterval(id)
  }, [])
  return <div className="ovm-clock">{`${now.getHours()}:${String(now.getMinutes()).padStart(2, '0')}`}</div>
}

// ---------------------------------------------------------------------------------------------
// Карточки главного.
// ---------------------------------------------------------------------------------------------

function Card({ icon, title, aside, children }: { icon: ReactNode; title: string; aside?: string; children: ReactNode }) {
  return (
    <section className="ovm-card">
      <h3>
        {icon} {title}
        {aside && <span className="ovm-aside">{aside}</span>}
      </h3>
      <div className="ovm-cb">{children}</div>
    </section>
  )
}

function SoundCard() {
  const { t } = useTranslation()
  const [vol, change, toggleMute] = useVolume()
  const mute = useApp((s) => s.settings!.stream.muteHostChat)
  const chat = useApp((s) => s.client.hostChat)
  const live = useApp((s) => s.client.phase === 'streaming')
  const update = useApp((s) => s.updateSettings)
  const Icon = vol === 0 ? VolumeX : vol < 50 ? Volume1 : Volume2
  let status: { text: string; tone: string }
  if (!chat) status = { text: t('stream.chatUnknown'), tone: '' }
  else if (!chat.control) status = { text: t('stream.chatUnavailable'), tone: 'warn' }
  else if (!mute) status = { text: t('stream.chatIncluded'), tone: '' }
  else if (chat.excluded) status = { text: t('stream.chatExcluded'), tone: 'ok' }
  // Игра идёт, а Discord не убран: у хоста он не запущен или молчит, убирать пока нечего.
  else status = { text: t(live ? 'stream.chatSilent' : 'stream.chatPending'), tone: '' }
  return (
    <Card icon={<Volume2 className="ovm-i" />} title={t('ovm.sound')}>
      <div className="ovm-row">
        <button className="ovm-ico btn-like" onClick={toggleMute} title={vol === 0 ? t('stream.unmute') : t('stream.mute')} aria-label={vol === 0 ? t('stream.unmute') : t('stream.mute')}>
          <Icon className="ovm-i" />
        </button>
        <div className="ovm-main">
          <div className="ovm-t">{t('ovm.volume')}</div>
          <Slider value={vol} onChange={change} label={t('ovm.volume')} />
        </div>
        <span className="ovm-val">{vol}%</span>
      </div>
      <div className="ovm-row">
        <span className="ovm-ico">
          <Headphones className="ovm-i" />
        </span>
        <div className="ovm-main">
          <div className="ovm-t">{t('stream.muteChat')}</div>
          <div className={`ovm-h ${status.tone}`}>{status.text}</div>
        </div>
        <Switch checked={mute} onChange={(v) => void update({ stream: { muteHostChat: v } })} label={t('stream.muteChat')} />
      </div>
    </Card>
  )
}

function InputCard() {
  const { t } = useTranslation()
  const perms = useApp((s) => s.client.perms)
  const selfOff = useApp((s) => s.client.selfOff) ?? NO_INPUT
  const request = useApp((s) => s.client.inputRequest)
  const paused = useApp((s) => s.client.inputPaused)
  const items: { key: keyof InputPerms; icon: ReactNode }[] = [
    { key: 'keyboard', icon: <Keyboard className="ovm-i" /> },
    { key: 'mouse', icon: <Mouse className="ovm-i" /> },
    { key: 'gamepad', icon: <Gamepad2 className="ovm-i" /> }
  ]
  const locked = items.filter(({ key }) => !perms?.[key]).map(({ key }) => key)
  const ask = (): void => void api().client.requestInput(Object.fromEntries(locked.map((k) => [k, true])))
  const lockedText = locked.map((k) => t(`host.${k}`)).join(', ')
  return (
    <Card icon={<Keyboard className="ovm-i" />} title={t('ovm.myInput')} aside={t('ovm.myInputAside')}>
      {paused && <div className="ovm-h warn ovm-center">{t('stream.pausedByHost')}</div>}
      <div className="ovm-tiles c3">
        {items.map(({ key, icon }) => {
          const byHost = !perms?.[key]
          const on = !byHost && !selfOff[key] && !paused
          return (
            <button
              key={key}
              className={`ovm-tile ${on ? 'sel' : ''} ${byHost ? 'locked' : ''}`}
              aria-pressed={on}
              disabled={byHost || !!paused}
              title={byHost ? t('stream.offByHost') : paused ? t('stream.pausedByHost') : t('stream.myInputHint')}
              onClick={() => void api().client.setSelfOff({ [key]: !selfOff[key] })}
            >
              <span className="ovm-tt">
                {byHost ? <Lock className="ovm-i" /> : icon}
                {t(`host.${key}`)}
              </span>
            </button>
          )
        })}
      </div>
      {locked.length > 0 && (
        <div className="ovm-ask">
          <div className={`ovm-h ${request === 'denied' ? 'warn' : ''}`}>
            {request === 'pending' ? t('stream.requestPending') : request === 'denied' ? t('stream.requestDenied') : `${t('ovm.lockedBy')}: ${lockedText.toLowerCase()}`}
          </div>
          <Button icon={<Hand size={16} />} loading={request === 'pending'} disabled={request === 'denied'} onClick={ask}>
            {t('ovm.ask')}
          </Button>
        </div>
      )}
    </Card>
  )
}

type QuickQuality = 'auto' | Preset

/** Своё качество для хоста и общие настройки трансляции — одним сохранением, затем перезапуск трансляции. */
async function applyStream(address: string | undefined, q: QualityProfile | null, stream: Partial<StreamSettings>): Promise<void> {
  const update = useApp.getState().updateSettings
  if (Object.keys(stream).length) await update({ stream })
  if (q) await applyHostQuality(address, q)
  else await api().client.restartStream()
}

function QualityCard() {
  const { t } = useTranslation()
  const auto = useApp((s) => s.settings!.stream.autoQuality)
  const priority = useApp((s) => s.settings!.stream.priority)
  const hostMode = useApp((s) => s.client.policy?.mode)
  const cap = useApp((s) => s.client.policy?.maxBitrateKbps ?? 0)
  const active = useApp((s) => s.client.active)
  const restarting = useApp((s) => !!s.client.restarting)
  const { address, quality } = useHostQuality()
  const preset = currentPreset(quality)
  const applied: QuickQuality | 'custom' = auto ? 'auto' : preset
  const [q, setQ] = useState<QuickQuality | 'custom'>(applied)
  const [prio, setPrio] = useState<ClientPriority>(priority)
  useEffect(() => setQ(applied), [applied])
  useEffect(() => setPrio(priority), [priority])
  const dirty = q !== applied || prio !== priority
  const asking = dirty || !!restarting
  const tiles: { v: QuickQuality; icon: ReactNode; title: string; hint: string }[] = [
    { v: 'auto', icon: <Gauge className="ovm-i" />, title: t('ovm.qAuto'), hint: t('ovm.qAutoHint') },
    { v: 'economy', icon: <Bars level={1} />, title: t('ovm.qEconomy'), hint: t('ovm.qEconomyHint') },
    { v: 'balanced', icon: <Bars level={2} />, title: t('ovm.qBalanced'), hint: t('ovm.qBalancedHint') },
    { v: 'high', icon: <Bars level={3} />, title: t('ovm.qHigh'), hint: t('ovm.qHighHint') }
  ]
  const prios: ClientPriority[] = ['auto', 'stable', ...(prio === 'balanced' || priority === 'balanced' ? (['balanced'] as const) : []), 'latency', 'quality']
  const apply = (): void => {
    const stream: Partial<StreamSettings> = {}
    if (q === 'auto' && !auto) stream.autoQuality = true
    if (q !== 'auto' && q !== 'custom' && auto) stream.autoQuality = false
    if (prio !== priority) {
      stream.priority = prio
      if (prio !== 'auto') stream.framePacing = CLIENT_TUNING[prio].framePacing
    }
    void applyStream(address, q !== 'auto' && q !== 'custom' && (q !== preset || auto) ? PRESETS[q] : null, stream)
  }
  const reason = active?.auto ? t('ovm.nowAuto') : cap > 0 && active && active.bitrateKbps >= cap ? t('ovm.nowCap') : !auto && preset === 'custom' ? t('ovm.nowCustom') : null
  return (
    <Card icon={<ImageIcon className="ovm-i" />} title={t('ovm.quality')}>
      <div className="ovm-tiles c2">
        {tiles.map((x) => (
          <button key={x.v} className={`ovm-tile ${q === x.v ? 'sel' : ''}`} aria-pressed={q === x.v} onClick={() => setQ(x.v)}>
            <span className="ovm-tt">
              {x.icon}
              {x.title}
            </span>
            <span className="ovm-th">{x.hint}</span>
          </button>
        ))}
      </div>
      <div className="ovm-lbl" style={{ marginTop: 'var(--gap)' }}>
        {t('ovm.priority')} <span className="ovm-h">{prio === 'auto' && hostMode ? t('settings.modeHostNow', { mode: t(`settings.modes.${hostMode}`) }) : t('ovm.priorityHint')}</span>
      </div>
      <Seg<ClientPriority> label={t('ovm.priority')} value={prio} onChange={setPrio} options={prios.map((v) => ({ value: v, label: t(`settings.modes.${v}`) }))} />
      {/* Обе полосы лежат на одном месте и сменяют друг друга растворением: высота карточки не меняется, меню не прыгает. */}
      <div className="ovm-flip">
        <div className="ovm-now apply" inert={!asking}>
          {restarting ? (
            <>
              <RotateCw className="ovm-i spin" />
              <span>{t('stream.restarting')}</span>
            </>
          ) : (
            <>
              <button className="ovm-btn" onClick={() => (setQ(applied), setPrio(priority))}>
                {t('ovm.cancel')}
              </button>
              <button className="ovm-btn primary" title={t('ovm.applyQuick')} onClick={apply}>
                {t('ovm.apply')}
              </button>
            </>
          )}
        </div>
        <div className="ovm-now" inert={asking}>
          <Activity className="ovm-i" />
          <span>
            {t('ovm.now')} <b>{active ? summary(active, t) : '—'}</b>
            {reason && <span className="ovm-reason"> — {reason}</span>}
          </span>
        </div>
      </div>
    </Card>
  )
}

/** Переключатель-сегменты во всю ширину (выбор режима, разрешения, частоты). */
function Seg<T extends string | number>({ value, onChange, options, label, className = '' }: { value: T; onChange: (v: T) => void; options: { value: T; label: string }[]; label: string; className?: string }) {
  // Стрелки — как у обычной группы переключателей; Tab останавливается только на выбранном.
  const onKey = (e: React.KeyboardEvent<HTMLButtonElement>): void => {
    const dir = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0
    if (!dir) return
    e.preventDefault()
    const i = (Math.max(0, options.findIndex((o) => o.value === value)) + dir + options.length) % options.length
    onChange(options[i].value)
    e.currentTarget.parentElement?.querySelectorAll('button')[i]?.focus()
  }
  const known = options.some((o) => o.value === value)
  return (
    <div className={`ovm-seg ${className}`} role="radiogroup" aria-label={label}>
      {options.map((o, i) => (
        <button
          key={String(o.value)}
          role="radio"
          aria-checked={o.value === value}
          tabIndex={o.value === value || (!known && i === 0) ? 0 : -1}
          className={o.value === value ? 'on' : ''}
          onClick={() => onChange(o.value)}
          onKeyDown={onKey}
        >
          {o.label}
        </button>
      ))}
    </div>
  )
}

/** Moonlight не сменил вид окна: подсказка в карточке «Монитор и окно» (кнопка есть и внизу). */
const useModeFailed = create<{ failed: boolean }>(() => ({ failed: false }))
async function changeMode(m: StreamWindowMode): Promise<void> {
  useModeFailed.setState({ failed: false })
  const ok = await api()
    .overlay.setWindowMode(m)
    .catch(() => false)
  useModeFailed.setState({ failed: !ok })
}

/** Вид окна до «Свернуть в окно»: «Развернуть» возвращает его (меню собирается заново при каждом открытии). */
let lastFullMode: StreamWindowMode = 'borderless'

function ScreenCard() {
  const { t } = useTranslation()
  const ov = useApp((s) => s.overlay)
  const displayMode = useApp((s) => s.settings!.stream.displayMode)
  const restarting = useApp((s) => !!s.client.restarting)
  const [target, setTarget] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)
  const [modeTarget, setModeTarget] = useState<StreamWindowMode | null>(null)
  const modeFailed = useModeFailed((s) => s.failed)
  const mode = ov.windowMode ?? displayMode
  if (mode !== 'windowed') lastFullMode = mode
  const screens = [...ov.screens].sort((a, b) => a.x - b.x || a.y - b.y)
  const move = (s: OverlayScreen): void => {
    if (ov.busy || restarting || s.id === ov.streamScreen) return
    setTarget(s.id)
    setFailed(false)
    void api()
      .overlay.moveTo(s.id)
      .then((ok) => setFailed(!ok))
      .finally(() => setTarget(null))
  }
  const setMode = (m: StreamWindowMode): void => {
    if (ov.busy || restarting || m === mode) return
    setModeTarget(m)
    void changeMode(m).finally(() => setModeTarget(null))
  }
  const modes: { v: StreamWindowMode; icon: ReactNode }[] = [
    { v: 'fullscreen', icon: <ModeFull /> },
    { v: 'borderless', icon: <ModeBorderless /> },
    { v: 'windowed', icon: <AppWindow className="ovm-i" /> }
  ]
  return (
    <Card icon={<Monitor className="ovm-i" />} title={t('ovm.screen')} aside={t('ovm.screenAside')}>
      <div className="ovm-screen-left">
        <div className="ovm-mons">
          {screens.map((s, i) => {
            const here = s.id === ov.streamScreen
            const moving = target === s.id
            return (
              <button
                key={s.id}
                className={`ovm-mon ${here ? 'here' : ''} ${moving ? 'moving' : ''}`}
                aria-current={here || undefined}
                onClick={() => move(s)}
                disabled={here || !!ov.busy || restarting}
              >
                {/* Значок в пропорциях монитора: вертикальный видно сразу. Подписи — рядом, им хватает места при любом числе мониторов. */}
                <span className="ovm-mon-pic">
                  <span className="ovm-num" style={s.width >= s.height ? { width: '100%', aspectRatio: `${s.width} / ${s.height}` } : { height: '100%', aspectRatio: `${s.width} / ${s.height}` }}>
                    {i + 1}
                  </span>
                </span>
                <span className="ovm-main">
                  <span className="ovm-t">
                    {s.width}×{s.height}
                    {s.primary && <span className="ovm-faint"> · {t('ovm.primary')}</span>}
                  </span>
                  <span className="ovm-mon-act">{here ? t('ovm.here') : moving ? t('ovm.moving') : t('ovm.moveHere')}</span>
                </span>
                {here ? <Play className="ovm-i" /> : moving ? <RotateCw className="ovm-i spin" /> : <ArrowRight className="ovm-i" />}
              </button>
            )
          })}
        </div>
        {(failed || screens.length < 2) && <div className={`ovm-h ovm-center ${failed ? 'warn' : ''}`}>{failed ? t('ovm.moveFailed') : t('ovm.oneScreen')}</div>}
      </div>
      <div className="ovm-sep" />
      <div>
        <div className="ovm-lbl">{t('ovm.windowMode')}</div>
        <div className="ovm-tiles c3">
          {modes.map((m) => (
            <button key={m.v} className={`ovm-tile ${mode === m.v ? 'sel' : ''} ${modeTarget === m.v ? 'busy' : ''}`} aria-pressed={mode === m.v} disabled={!!ov.busy || restarting} onClick={() => setMode(m.v)}>
              <span className="ovm-tt">
                {modeTarget === m.v ? <RotateCw className="ovm-i spin" /> : m.icon}
                {t(`settings.displayModes.${m.v}`)}
              </span>
            </button>
          ))}
        </div>
        <div className={`ovm-h ovm-center ${modeFailed ? 'warn' : ''}`} style={{ marginTop: 'var(--gap-s)' }}>
          {modeFailed ? t('ovm.modeFailed') : (mode === 'fullscreen' && modeTarget === 'borderless') || (mode === 'borderless' && modeTarget === 'fullscreen') ? t('ovm.modeRestart') : t('ovm.modeHint')}
        </div>
      </div>
    </Card>
  )
}

/** Короткая сводка справа на плитке «Ещё настройки». */
function MoreSummary({ k }: { k: SheetKey }) {
  const { t } = useTranslation()
  const c = useApp(useShallow((s) => ({ rtt: s.client.rttMs, jitter: s.client.jitterMs, speed: s.client.speedMbps, pads: s.client.pads, st: s.settings!.stream })))
  const { quality } = useHostQuality()
  if (k === 'stats') return <>{[c.rtt !== undefined && `${c.rtt} ${t('stats.ms')}${c.jitter !== undefined ? ` ± ${c.jitter}` : ''}`, c.speed !== undefined && t('stats.atLeast', { value: c.speed })].filter(Boolean).join(' · ')}</>
  // На автоподборе сохранённое ручное качество не действует: показывать его — путать с тем, что идёт сейчас.
  if (k === 'detail' && c.st.autoQuality) return <>{t('common.auto')}</>
  if (k === 'detail')
    return (
      <>
        {[quality.resolution === 'auto' ? t('settings.resolutionAuto') : quality.resolution === '4K' ? '4K' : `${quality.resolution}p`, `${quality.fps}`, quality.bitrateKbps ? t('settings.mbps', { value: quality.bitrateKbps / 1000 }) : t('settings.bitrateAuto').toLowerCase()].join(' · ')}
      </>
    )
  if (k === 'pads') {
    const me = c.pads?.find((p) => p.you)
    return <>{me?.slot ? t('ovm.youArePlayer', { n: me.slot }) : c.st.singleGamepad ? t('ovm.singlePad') : ''}</>
  }
  return <>{c.st.absoluteMouse ? t('ovm.absMouse') : t(`settings.captureModes.${c.st.captureSystemKeys}`)}</>
}

// ---------------------------------------------------------------------------------------------
// Нижняя панель: большие «Вернуться в игру» и «Отключиться», посередине четыре действия.
// ---------------------------------------------------------------------------------------------

function Dock({ inert }: { inert: boolean }) {
  const { t } = useTranslation()
  const ov = useApp((s) => s.overlay)
  const displayMode = useApp((s) => s.settings!.stream.displayMode)
  const restarting = useApp((s) => !!s.client.restarting)
  const keys = useApp((s) => s.settings!.hotkeys)
  const leaveOn = useApp((s) => s.hotkeys.clientLeave === 'ok') && !!keys.clientLeave
  const [confirm, setConfirm] = useState(import.meta.env.DEV && new URLSearchParams(location.search).has('confirm'))
  const timer = useRef<number | undefined>(undefined)
  useEffect(() => () => window.clearTimeout(timer.current), [])
  const mode = ov.windowMode ?? displayMode
  const windowed = mode === 'windowed'
  const askedAt = useRef(0)
  // Фокус — на «Остаться», а после ответа обратно на кнопку: спрятанная половина недоступна с клавиатуры.
  const no = useRef<HTMLButtonElement>(null)
  const leave = useRef<HTMLButtonElement>(null)
  const asked = useRef(false)
  useEffect(() => {
    if (confirm) no.current?.focus()
    else if (asked.current && [document.body, no.current].includes(document.activeElement as HTMLButtonElement)) leave.current?.focus({ preventScroll: true })
    asked.current = confirm
  }, [confirm])
  const ask = (): void => {
    askedAt.current = performance.now()
    setConfirm(true)
    window.clearTimeout(timer.current)
    // Не ответили — кнопка возвращается сама: случайный клик не выкидывает из игры.
    timer.current = window.setTimeout(() => setConfirm(false), 6000)
  }
  const menuKeys = [keys.clientMenu, keys.clientMenuAlt].filter(Boolean).map(showKey).join(', ') || '—'
  return (
    <footer className="ovm-dock" inert={inert}>
      <div className="ovm-dock-in">
        <button className="ovm-big play" onClick={() => void api().overlay.close()}>
          <span className="ovm-bi">
            <Play className="ovm-i" />
          </span>
          <span className="ovm-big-text">
            <b>{t('ovm.back')}</b>
            <small>{t('ovm.backHint')}</small>
          </span>
          <kbd>Esc</kbd>
        </button>
        <div className="ovm-tools">
          <button className="ovm-tool" disabled={ov.screens.length < 2} title={t('ovm.otherScreenHint')} onClick={() => void api().overlay.toOtherScreen()}>
            <MousePointer2 className="ovm-i" />
            <b>{t('ovm.otherScreen')}</b>
          </button>
          <button
            className="ovm-tool"
            disabled={!!ov.busy || restarting}
            title={windowed ? t('ovm.toFullHint') : t('ovm.toWindowHint')}
            onClick={() => void changeMode(windowed ? lastFullMode : 'windowed')}
          >
            {ov.busy === 'mode' ? <RotateCw className="ovm-i spin" /> : windowed ? <Maximize2 className="ovm-i" /> : <AppWindow className="ovm-i" />}
            <b>{windowed ? t('ovm.toFull') : t('ovm.toWindow')}</b>
          </button>
          <button className="ovm-tool" disabled={restarting} title={t('ovm.restartHint')} onClick={() => void api().client.restartStream()}>
            <RotateCw className={`ovm-i ${restarting ? 'spin' : ''}`} />
            <b>{t('ovm.restart')}</b>
          </button>
          <button className="ovm-tool" title={t('ovm.openAppHint')} onClick={() => void api().overlay.openApp()}>
            <House className="ovm-i" />
            <b>{t('ovm.openApp')}</b>
          </button>
        </div>
        <div className="ovm-flip">
          <div className="ovm-confirm" role="alertdialog" aria-label={t('ovm.leaveAsk')} inert={!confirm}>
            {/* «Да» появляется на месте кнопки «Отключиться»: второй щелчок двойного нажатия не считается ответом. */}
            <button className="ovm-yes" onClick={() => performance.now() - askedAt.current > 400 && void api().client.cancel()}>
              {t('ovm.leaveYes')}
            </button>
            <button ref={no} className="ovm-no" onClick={() => setConfirm(false)}>
              {t('ovm.leaveNo')}
            </button>
          </div>
          <button ref={leave} className="ovm-big leave" onClick={ask} inert={confirm}>
            <span className="ovm-bi">
              <LogOut className="ovm-i" />
            </span>
            <span className="ovm-big-text">
              <b>{t('ovm.leave')}</b>
              <small>{t('ovm.leaveHint')}</small>
            </span>
            {leaveOn && <kbd>{showKey(keys.clientLeave)}</kbd>}
          </button>
        </div>
      </div>
      <div className="ovm-tip">{leaveOn ? t('ovm.tip', { keys: menuKeys, leave: showKey(keys.clientLeave) }) : t('ovm.tipNoLeave', { keys: menuKeys })}</div>
    </footer>
  )
}

// ---------------------------------------------------------------------------------------------
// Окна «Ещё настройки»: плитка вырастает в окно посередине экрана и уменьшается обратно.
// Анимируются только сдвиг, масштаб и прозрачность: их считает видеокарта, а не пересборка вёрстки на каждом кадре.
// ---------------------------------------------------------------------------------------------

const EASE = 'cubic-bezier(0.22, 1, 0.36, 1)'
type Box = { left: number; top: number; width: number; height: number }
/** Окно, сжатое до размеров плитки: от этого вида оно вырастает и к нему возвращается. */
const from = (tile: Box, f: Box): string => `translate(${tile.left - f.left}px, ${tile.top - f.top}px) scale(${tile.width / f.width}, ${tile.height / f.height})`
const boxOf = (el: Element): Box => {
  const r = el.getBoundingClientRect()
  return { left: r.left, top: r.top, width: r.width, height: r.height }
}
const reduced = (): boolean => window.matchMedia('(prefers-reduced-motion: reduce)').matches

function SheetWindow({
  anchor,
  icon,
  title,
  onClosed,
  footer,
  children
}: {
  anchor: HTMLElement
  icon: ReactNode
  title: string
  onClosed: () => void
  footer: (close: () => void) => ReactNode
  children: ReactNode
}) {
  const { t } = useTranslation()
  const sheet = useRef<HTMLElement>(null)
  const scrim = useRef<HTMLDivElement>(null)
  const head = useRef<HTMLDivElement>(null)
  const body = useRef<HTMLDivElement>(null)
  const foot = useRef<HTMLDivElement>(null)
  const content = useRef<HTMLDivElement>(null)
  const fin = useRef<Box | null>(null)
  const closing = useRef(false)

  useLayoutEffect(() => {
    const sh = sheet.current!
    const a = boxOf(anchor)
    let W = 0
    let H = 0
    let w = 0
    const measure = (): void => {
      W = window.innerWidth
      H = window.innerHeight
      const rem = parseFloat(getComputedStyle(document.documentElement).fontSize)
      w = Math.min(W - 32, Math.max(boxOf(anchor).width, Math.min(W * 0.72, 64 * rem)))
      sh.style.width = `${w}px`
      sh.classList.remove('dense')
    }
    measure()
    // Высота — по содержимому (шапка, содержимое с отступами окна, низ и рамки). Не помещается — плотнее
    // (меньше отступов): прокрутки в окне быть не должно.
    const need = (): number => {
      const b = getComputedStyle(body.current!)
      const pad = parseFloat(b.paddingTop) + parseFloat(b.paddingBottom) + parseFloat(b.borderTopWidth)
      return Math.ceil(head.current!.offsetHeight + content.current!.offsetHeight + pad + foot.current!.offsetHeight + 2)
    }
    const fit = (): Box => {
      let h = need()
      if (h > H * 0.9 && !sh.classList.contains('dense')) {
        sh.classList.add('dense')
        h = need()
      }
      h = Math.min(h, H - 24)
      return { left: (W - w) / 2, top: (H - h) / 2, width: w, height: h }
    }
    const place = (f: Box): void => {
      fin.current = f
      Object.assign(sh.style, { left: `${f.left}px`, top: `${f.top}px`, height: `${f.height}px`, visibility: '' })
    }
    place(fit())
    const f = fin.current!
    sh.focus({ preventScroll: true })
    // Содержимое выросло или уменьшилось (появились «Отмена» и «Применить», советы в статистике): окно — по нему.
    const ro = new ResizeObserver(() => {
      if (closing.current) return
      const next = fit()
      // Только растёт: строка советов то есть, то нет, и окно прыгало бы вместе с ней.
      if (next.height - (fin.current?.height ?? 0) > 1) place(next)
    })
    ro.observe(content.current!)
    ro.observe(foot.current!)
    // Трансляцию перенесли на другой монитор или сменилось его разрешение: окно — снова по центру и по размеру.
    const onResize = (): void => {
      if (closing.current) return
      measure()
      place(fit())
    }
    window.addEventListener('resize', onResize)
    const cleanup = (): void => {
      ro.disconnect()
      window.removeEventListener('resize', onResize)
    }
    anchor.classList.add('lifted')
    if (reduced()) return cleanup
    sh.animate([{ transform: from(a, f) }, { transform: 'none' }], { duration: 260, easing: EASE })
    scrim.current!.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 200, easing: 'ease-out' })
    for (const el of [head.current!, body.current!, foot.current!]) el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 170, delay: 80, easing: 'ease-out', fill: 'backwards' })
    return cleanup
  }, [anchor])

  const close = useCallback(() => {
    if (closing.current) return
    closing.current = true
    const done = (): void => {
      anchor.classList.remove('lifted')
      onClosed()
    }
    const sh = sheet.current
    const f = fin.current
    if (!sh || !f || reduced()) return done()
    const to = boxOf(anchor)
    for (const el of [head.current!, body.current!, foot.current!]) el.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 80, fill: 'forwards' })
    scrim.current!.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 200, easing: 'ease-in', fill: 'forwards' })
    sh.animate([{ transform: 'none' }, { transform: from(to, f) }], { duration: 220, easing: EASE, fill: 'forwards' }).onfinish = done
  }, [anchor, onClosed])

  useEffect(() => {
    // Esc закрывает окно, а не меню (раньше обработчика меню). Открыто окно проверки канала — Esc ему.
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape' || document.querySelector('.backdrop')) return
      e.stopImmediatePropagation()
      close()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [close])

  return (
    <>
      <div className="ovm-sheet-scrim" ref={scrim} onMouseDown={close} />
      <section className="ovm-sheet" ref={sheet} role="dialog" aria-modal="true" aria-label={title} tabIndex={-1} style={{ visibility: 'hidden' }}>
        <div className="ovm-sheet-head" ref={head}>
          <span className="ovm-ico">{icon}</span>
          <span className="ovm-main">
            <span className="ovm-t">{title}</span>
          </span>
          <button className="ovm-sheet-x" onClick={close} title={`${t('ovm.minimize')} (Esc)`}>
            <Minimize2 className="ovm-i" />
            <span>{t('ovm.minimize')}</span>
            <kbd>Esc</kbd>
          </button>
        </div>
        <div className="ovm-sheet-body" ref={body}>
          <div className="ovm-sheet-content" ref={content}>
            {children}
          </div>
        </div>
        <div className="ovm-sheet-foot" ref={foot}>
          {footer(close)}
          <span className="ovm-h ovm-foot-tip">{t('ovm.sheetTip')}</span>
        </div>
      </section>
    </>
  )
}

type SheetProps = { anchor: HTMLElement; onClosed: () => void }

function DoneFooter({ close }: { close: () => void }) {
  const { t } = useTranslation()
  return (
    <button className="ovm-btn primary" onClick={close}>
      {t('ovm.done')}
    </button>
  )
}

/** Изменения, которые вступают в силу с перезапуском трансляции: «Отмена» и «Применить». */
function ApplyFooter({ dirty, close, onApply }: { dirty: boolean; close: () => void; onApply: () => Promise<void> }) {
  const { t } = useTranslation()
  const [busy, setBusy] = useState(false)
  if (!dirty) return <DoneFooter close={close} />
  return (
    <>
      <span className="ovm-h ovm-foot-h">{t('ovm.restartNote')}</span>
      <button className="ovm-btn" onClick={close}>
        {t('ovm.cancel')}
      </button>
      <button
        className="ovm-btn primary"
        disabled={busy}
        onClick={() => {
          setBusy(true)
          void onApply().finally(close)
        }}
      >
        <RotateCw className={`ovm-i ${busy ? 'spin' : ''}`} /> {t('ovm.apply')}
      </button>
    </>
  )
}

function StatsSheet({ anchor, onClosed }: SheetProps) {
  const { t } = useTranslation()
  const { c, items, enc } = useStatItems()
  const [check, setCheck] = useState(false)
  return (
    <SheetWindow anchor={anchor} icon={<Activity className="ovm-i" />} title={t('ovm.statsTitle')} onClosed={onClosed} footer={(close) => <DoneFooter close={close} />}>
      <div className="ovm-stats">
        {items.map((i) => (
          <div key={i.label} className="ovm-stat">
            <span>{i.label}</span>
            <b className={i.tone ?? ''}>{i.value}</b>
          </div>
        ))}
      </div>
      <StatTips c={c} software={enc?.vendor === 'software'} />
      <div className="ovm-btns">
        {c.hostAddress && (
          <button className="ovm-btn" onClick={() => setCheck(true)} title={t('settings.channelTip')}>
            <Radar className="ovm-i" /> {t('ovm.checkChannel')}
          </button>
        )}
        <button className="ovm-btn" onClick={() => void api().overlay.toggleStats()} title={t('stats.moonlightHint')}>
          <Eye className="ovm-i" /> {t('ovm.statsOverlay')}
        </button>
      </div>
      <ChannelCheckModal open={check} address={c.hostAddress} onClose={() => setCheck(false)} />
    </SheetWindow>
  )
}

function DetailSheet({ anchor, onClosed }: SheetProps) {
  const { t } = useTranslation()
  const st = useApp((s) => s.settings!.stream)
  const hostMode = useApp((s) => s.client.policy?.mode)
  const { address, quality } = useHostQuality()
  const [d, setD] = useState({ ...quality, codec: st.codec, vsync: st.vsync, framePacing: st.framePacing, hdr: st.hdr })
  const set = (patch: Partial<typeof d>): void => setD((x) => ({ ...x, ...patch }))
  const qChanged = d.resolution !== quality.resolution || d.fps !== quality.fps || d.bitrateKbps !== quality.bitrateKbps
  const pacingByMode = st.priority === 'auto'
  const dirty = qChanged || d.codec !== st.codec || d.vsync !== st.vsync || d.hdr !== st.hdr || (!pacingByMode && d.framePacing !== st.framePacing)
  const apply = async (): Promise<void> => {
    const stream: Partial<StreamSettings> = {}
    if (d.codec !== st.codec) stream.codec = d.codec
    if (d.vsync !== st.vsync) stream.vsync = d.vsync
    if (d.hdr !== st.hdr) stream.hdr = d.hdr
    if (!pacingByMode && d.framePacing !== st.framePacing) stream.framePacing = d.framePacing
    // Своё разрешение, частота или битрейт: автоподбор больше не решает за игрока.
    if (qChanged && st.autoQuality) stream.autoQuality = false
    await applyStream(address, qChanged ? { resolution: d.resolution, fps: d.fps, bitrateKbps: d.bitrateKbps } : null, stream)
  }
  const resolutions: { value: Resolution; label: string }[] = [
    { value: '720', label: '720p' },
    { value: '1080', label: '1080p' },
    { value: '1440', label: '1440p' },
    ...(d.resolution === '4K' || quality.resolution === '4K' ? [{ value: '4K' as const, label: '4K' }] : []),
    { value: 'auto', label: t('settings.resolutionAuto') }
  ]
  const fpsList = [...new Set([30, 60, 120, 144, quality.fps])].sort((a, b) => a - b)
  const rates = [...new Set([10000, 20000, 40000, 80000, ...(quality.bitrateKbps ? [quality.bitrateKbps] : [])])].sort((a, b) => a - b)
  const codecs: { value: Codec; label: string }[] = [
    { value: 'auto', label: t('common.auto') },
    { value: 'H.264', label: 'H.264' },
    { value: 'HEVC', label: 'HEVC' },
    { value: 'AV1', label: 'AV1' }
  ]
  const pacing = pacingByMode ? CLIENT_TUNING[clientMode(st.priority, hostMode)].framePacing : d.framePacing
  return (
    <SheetWindow
      anchor={anchor}
      icon={<SlidersHorizontal className="ovm-i" />}
      title={t('ovm.detailTitle')}
      onClosed={onClosed}
      footer={(close) => <ApplyFooter dirty={dirty} close={close} onApply={apply} />}
    >
      {st.autoQuality && <div className="ovm-h warn ovm-center ovm-sheet-note">{t('ovm.autoOff')}</div>}
      <div className="ovm-two">
        <div className="ovm-pc">
          <div className="ovm-set stacked">
            <div className="ovm-t">{t('ovm.resolution')}</div>
            <Seg<Resolution> label={t('settings.resolution')} value={d.resolution} onChange={(v) => set({ resolution: v })} options={resolutions} />
          </div>
          <div className="ovm-set stacked">
            <div className="ovm-t">{t('ovm.fps')}</div>
            <Seg<number> label={t('settings.fps')} value={d.fps} onChange={(v) => set({ fps: v })} options={fpsList.map((v) => ({ value: v, label: String(v) }))} />
          </div>
          <div className="ovm-set stacked">
            <div>
              <div className="ovm-t">{t('ovm.bitrate')}</div>
              <div className="ovm-h">{t('ovm.bitrateHint')}</div>
            </div>
            <Seg<number> label={t('settings.bitrate')} value={d.bitrateKbps} onChange={(v) => set({ bitrateKbps: v })} options={[{ value: 0, label: t('settings.bitrateAuto') }, ...rates.map((v) => ({ value: v, label: String(v / 1000) }))]} />
          </div>
          <div className="ovm-set stacked">
            <div className="ovm-t">{t('ovm.codec')}</div>
            <Seg<Codec> label={t('settings.codec')} value={d.codec} onChange={(v) => set({ codec: v })} options={codecs} />
          </div>
        </div>
        <div className="ovm-pc">
          <SetRow title={t('ovm.vsync')} hint={t('ovm.vsyncHint')}>
            <Switch checked={d.vsync} onChange={(v) => set({ vsync: v })} label={t('ovm.vsync')} />
          </SetRow>
          <SetRow title={t('ovm.framePacing')} hint={pacingByMode ? t('ovm.framePacingAuto', { value: t(pacing ? 'settings.on' : 'settings.off') }) : t('ovm.framePacingHint')}>
            <Switch checked={pacing} disabled={pacingByMode} onChange={(v) => set({ framePacing: v })} label={t('ovm.framePacing')} />
          </SetRow>
          <SetRow title={t('ovm.hdr')} hint={t('ovm.hdrHint')}>
            <Switch checked={d.hdr} onChange={(v) => set({ hdr: v })} label={t('ovm.hdr')} />
          </SetRow>
        </div>
      </div>
    </SheetWindow>
  )
}

function SetRow({ title, hint, children }: { title: string; hint?: string; children?: ReactNode }) {
  return (
    <div className="ovm-set">
      <div>
        <div className="ovm-t">{title}</div>
        {hint && <div className="ovm-h">{hint}</div>}
      </div>
      {children}
    </div>
  )
}

function PadsSheet({ anchor, onClosed }: SheetProps) {
  const { t } = useTranslation()
  const allowed = useApp((s) => !!s.client.perms?.gamepad)
  const restarting = useApp((s) => !!s.client.restarting)
  const single = useApp((s) => s.settings!.stream.singleGamepad)
  const pads = useApp((s) => s.client.pads)
  const identify = useApp((s) => s.client.padIdentify)
  const update = useApp((s) => s.updateSettings)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    if (!restarting) setBusy(false)
  }, [restarting])
  const reset = (): void => {
    setBusy(true)
    void api()
      .client.resetGamepad()
      .then((ok) => !ok && setBusy(false))
  }
  return (
    <SheetWindow anchor={anchor} icon={<Gamepad2 className="ovm-i" />} title={t('ovm.padsTitle')} onClosed={onClosed} footer={(close) => <DoneFooter close={close} />}>
      {!allowed && <div className="ovm-h warn ovm-center ovm-sheet-note">{t('stream.gamepadOff')}</div>}
      <div className="ovm-two">
        <div className="ovm-pc">
          <div className="ovm-sub">{t('ovm.padsWho')}</div>
          {pads?.length ? (
            <ul className="ovm-pads">
              {pads.map((p, i) => (
                <li key={`${p.nickname}-${p.slot ?? 0}-${i}`} className={p.you ? 'you' : ''}>
                  <span className={`ovm-n ${p.slot ? '' : 'none'}`}>{p.slot ?? '—'}</span>
                  <span>
                    {p.you ? t('ovm.padsYou', { name: p.nickname }) : p.nickname}
                    {!p.slot && <span className="ovm-faint">&nbsp;· {t('ovm.padsNone')}</span>}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <div className="ovm-h">{t('stream.padsUnknown')}</div>
          )}
          <div className={`ovm-h ${identify === 'notFound' ? 'warn' : identify === 'done' ? 'ok' : ''}`}>
            {identify === 'waiting' ? t('stream.identifyWaiting') : identify === 'notFound' ? t('stream.identifyNotFound') : identify === 'done' ? t('stream.identifyDone') : t('ovm.identifyHint')}
          </div>
          <Button className="ovm-full" icon={<Gamepad2 size={16} />} loading={identify === 'waiting'} disabled={!allowed || identify === 'waiting'} onClick={() => void api().client.identifyPad()}>
            {t('ovm.identify')}
          </Button>
        </div>
        <div className="ovm-pc">
          <SetRow title={t('ovm.singlePad')} hint={t('ovm.singlePadHint')}>
            <Switch
              checked={single}
              label={t('ovm.singlePad')}
              onChange={(v) => {
                // Режим меняется только с перезапуском трансляции: делаем его сразу.
                void update({ stream: { singleGamepad: v } }).then(() => reset())
              }}
            />
          </SetRow>
          <SetRow title={t('ovm.padStuck')} hint={t('ovm.padStuckHint')} />
          <Button className="ovm-full" icon={<RotateCw size={16} />} loading={busy && restarting} disabled={busy || !allowed} onClick={reset}>
            {t('ovm.padReset')}
          </Button>
        </div>
      </div>
    </SheetWindow>
  )
}

function InputSheet({ anchor, onClosed }: SheetProps) {
  const { t } = useTranslation()
  const st = useApp((s) => s.settings!.stream)
  const keys = useApp((s) => s.settings!.hotkeys)
  const [d, setD] = useState({ absoluteMouse: st.absoluteMouse, captureSystemKeys: st.captureSystemKeys })
  const dirty = d.absoluteMouse !== st.absoluteMouse || d.captureSystemKeys !== st.captureSystemKeys
  const apply = (): Promise<void> => applyStream(undefined, null, { absoluteMouse: d.absoluteMouse, captureSystemKeys: d.captureSystemKeys })
  const menuKeys = [keys.clientMenu, keys.clientMenuAlt].filter(Boolean)
  return (
    <SheetWindow anchor={anchor} icon={<Mouse className="ovm-i" />} title={t('ovm.inputTitle')} onClosed={onClosed} footer={(close) => <ApplyFooter dirty={dirty} close={close} onApply={apply} />}>
      <div className="ovm-two">
        <div className="ovm-pc">
          <SetRow title={t('ovm.absMouse')} hint={t('ovm.absMouseHint')}>
            <Switch checked={d.absoluteMouse} onChange={(v) => setD((x) => ({ ...x, absoluteMouse: v }))} label={t('ovm.absMouse')} />
          </SetRow>
          <div className="ovm-set stacked">
            <div>
              <div className="ovm-t">{t('ovm.sysKeys')}</div>
              <div className="ovm-h">{t('ovm.sysKeysHint')}</div>
            </div>
            <Seg label={t('ovm.sysKeys')} value={d.captureSystemKeys} onChange={(v) => setD((x) => ({ ...x, captureSystemKeys: v }))} options={(['never', 'fullscreen', 'always'] as const).map((v) => ({ value: v, label: t(`settings.captureModes.${v}`) }))} />
          </div>
        </div>
        <div className="ovm-pc">
          <div className="ovm-sub">{t('ovm.hotkeys')}</div>
          <div className="ovm-kbdline">
            <span>{t('ovm.hkMenu')}</span>
            <span>{menuKeys.length ? menuKeys.map((k) => <kbd key={k}>{showKey(k)}</kbd>) : <span className="ovm-faint">{t('hotkeys.off')}</span>}</span>
          </div>
          {keys.clientLeave && (
            <div className="ovm-kbdline">
              <span>{t('ovm.hkLeave')}</span>
              <kbd>{showKey(keys.clientLeave)}</kbd>
            </div>
          )}
          <div className="ovm-kbdline">
            <span>{t('ovm.hkMouse')}</span>
            <kbd>Ctrl+Alt+Shift+Z</kbd>
          </div>
          <div className="ovm-kbdline">
            <span>{t('ovm.hkStats')}</span>
            <kbd>Ctrl+Alt+Shift+S</kbd>
          </div>
        </div>
      </div>
    </SheetWindow>
  )
}

