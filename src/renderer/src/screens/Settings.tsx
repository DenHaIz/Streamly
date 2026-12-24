import { AnimatePresence } from 'framer-motion'
import {
  Activity,
  Archive,
  ChevronDown,
  ClipboardCopy,
  Download,
  FileText,
  FolderOpen,
  Gamepad2,
  Gauge,
  Info,
  Keyboard,
  Monitor,
  Moon,
  Mouse,
  Network,
  RefreshCw,
  Server,
  ShieldCheck,
  SlidersHorizontal,
  Stethoscope,
  Sun,
  Tv,
  Users,
  Bell,
  Volume2,
  Wrench,
  Cpu,
  Cable
} from 'lucide-react'
import { currentPreset, PRESETS, type Preset } from '@/lib/quality'
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import type { InputPerms } from '@shared/perms'
import type {
  ClientPriority,
  Codec,
  DisplayMode,
  EncoderPreset,
  HostDisplay,
  HostSettings,
  KnownNet,
  Lang,
  LossProtection,
  NetStatus,
  Resolution,
  CaptureKeys,
  StreamPriority,
  ThemePref,
  TrustedFriendView,
  VpnKind
} from '@shared/types'
import { CLIENT_TUNING, clientMode, HOST_TUNING, hostEncoder, hostFec, STREAM_MODES } from '@shared/modes'
import { AUTO_BITRATE_CAP_WIDE, autoBitrateCap } from '@shared/quality'
import { useApp, type SettingsTab } from '@/store/app'
import { api } from '@/lib/bridge'
import { PixelLogo } from '@/components/PixelLogo'
import { EncoderCustomPanel } from '@/components/EncoderCustomPanel'
import { UpdatePanel } from '@/components/Update'
import { HotkeysCard, showKey } from '@/components/Hotkeys'
import { PadsCard } from '@/components/Pads'
import { ChannelCheckModal } from '@/components/ChannelCheck'
import { useVolume } from '@/components/StreamControls'
import { Avatar, Button, Collapse, CollapseItem, Row, Segmented, Select, Slider, Switch, TabPanels, useTip } from '@/components/ui'

type Tab = SettingsTab

const TABS: { id: Tab; icon: ReactNode }[] = [
  { id: 'general', icon: <SlidersHorizontal size={16} /> },
  { id: 'stream', icon: <Tv size={16} /> },
  { id: 'host', icon: <Server size={16} /> },
  { id: 'net', icon: <Network size={16} /> },
  { id: 'about', icon: <Info size={16} /> }
]

const PANELS: { id: Tab; node: ReactNode }[] = [
  { id: 'general', node: <General /> },
  { id: 'stream', node: <StreamTab /> },
  { id: 'host', node: <HostTab /> },
  { id: 'net', node: <NetTab /> },
  { id: 'about', node: <About /> }
]

export function SettingsScreen() {
  const { t } = useTranslation()
  const tab = useApp((x) => x.settingsTab)
  const setTab = useApp((x) => x.setSettingsTab)
  const advanced = useApp((x) => x.settings!.showAdvanced)
  const update = useApp((x) => x.updateSettings)
  const advTip = useTip(t('settings.showAdvancedHint'))
  // Новая вкладка — всегда с начала (до отрисовки); прошлая уходит с того места, до которого её прокрутили.
  const panel = useRef<HTMLDivElement>(null)
  const [offset, setOffset] = useState(0)
  const select = (id: Tab): void => {
    setOffset(panel.current?.closest('.page')?.scrollTop ?? 0)
    setTab(id)
  }
  useLayoutEffect(() => void panel.current?.closest('.page')?.scrollTo(0, 0), [tab])
  return (
    <div className="page-inner">
      <div className="page-header">
        <h1 className="page-title">{t('settings.title')}</h1>
        <div className="spacer" />
        {/* Тонкие настройки спрятаны: один переключатель на все вкладки. */}
        <div className="advanced-toggle" {...advTip.props}>
          <Wrench size={15} />
          <span>{t('settings.showAdvanced')}</span>
          <Switch checked={advanced} onChange={(v) => void update({ showAdvanced: v })} label={t('settings.showAdvanced')} />
          {advTip.node}
        </div>
      </div>
      <div className="settings-layout">
        <nav className="tabs" role="tablist" aria-orientation="vertical">
          {TABS.map((x) => (
            <TabButton key={x.id} id={x.id} icon={x.icon} active={tab === x.id} onSelect={select} />
          ))}
          <span className="tab-pill" aria-hidden />
        </nav>
        <div className="tab-body" id="settings-panel" role="tabpanel" aria-labelledby={`tab-${tab}`} ref={panel}>
          <TabPanels active={tab} tabs={PANELS} offset={offset} />
        </div>
      </div>
    </div>
  )
}

function TabButton({ id, icon, active, onSelect }: { id: Tab; icon: ReactNode; active: boolean; onSelect: (t: Tab) => void }) {
  const { t } = useTranslation()
  const tip = useTip(t(`settings.tabTips.${id}`))
  return (
    <button
      id={`tab-${id}`}
      role="tab"
      aria-selected={active}
      aria-controls="settings-panel"
      tabIndex={active ? 0 : -1}
      className={`tab ${active ? 'active' : ''}`}
      // По нажатию, а не по отпусканию кнопки мыши: отклик на 0,1 с раньше. Клик остаётся для клавиатуры и экранного диктора.
      onPointerDown={(e) => {
        if (e.button === 0 && !active) onSelect(id)
      }}
      onClick={() => {
        if (!active) onSelect(id)
      }}
      onKeyDown={(e) => {
        const dir = e.key === 'ArrowDown' || e.key === 'ArrowRight' ? 1 : e.key === 'ArrowUp' || e.key === 'ArrowLeft' ? -1 : 0
        const edge = e.key === 'Home' ? 0 : e.key === 'End' ? TABS.length - 1 : -1
        if (!dir && edge < 0) return
        e.preventDefault()
        const i = TABS.findIndex((y) => y.id === id)
        const next = TABS[edge < 0 ? (i + dir + TABS.length) % TABS.length : edge].id
        onSelect(next)
        document.getElementById(`tab-${next}`)?.focus()
      }}
      {...tip.props}
    >
      {icon}
      {t(`settings.tabs.${id}`)}
      {tip.node}
    </button>
  )
}

/** Карточка настроек с заголовком раздела. */
function Card({ title, icon, children }: { title?: ReactNode; icon?: ReactNode; children: ReactNode }) {
  return (
    <div className="card card-pad">
      {title && (
        <div className="section-title">
          {icon}
          {title}
        </div>
      )}
      {children}
    </div>
  )
}

/** Карточка расширенных настроек: раскрывается и сворачивается вместе с переключателем в заголовке. */
function AdvancedCard({ title, children }: { title?: string; children: ReactNode }) {
  const { t } = useTranslation()
  const open = useApp((x) => x.settings!.showAdvanced)
  return (
    <Collapse open={open}>
      <div className="card card-pad advanced-card">
        <div className="section-title">
          <Wrench size={14} />
          {title ?? t('settings.advanced')}
        </div>
        {children}
      </div>
    </Collapse>
  )
}

/** Подсказка из описания и строки с цифрами. */
function TipText({ text, meta }: { text: string; meta?: string }) {
  return (
    <>
      <span className="tip-line">{text}</span>
      {meta && <span className="tip-meta">{meta}</span>}
    </>
  )
}

/* ---------------------------------- Общие ---------------------------------- */

function General() {
  const { t } = useTranslation()
  const s = useApp((x) => x.settings)!
  const update = useApp((x) => x.updateSettings)
  const [nick, setNick] = useState(s.nickname)
  useEffect(() => setNick(s.nickname), [s.nickname])
  return (
    <div className="settings-stack">
      <Card title={t('settings.app')} icon={<SlidersHorizontal size={14} />}>
        <Row title={t('settings.language')}>
          <Segmented<Lang>
            value={s.language}
            onChange={(v) => void update({ language: v })}
            options={[
              { value: 'ru', label: 'Русский' },
              { value: 'en', label: 'English' }
            ]}
          />
        </Row>
        <Row title={t('settings.theme')}>
          <Segmented<ThemePref>
            value={s.theme}
            onChange={(v) => void update({ theme: v })}
            options={[
              { value: 'system', label: <><Monitor size={14} />{t('settings.themes.system')}</> },
              { value: 'light', label: <><Sun size={14} />{t('settings.themes.light')}</> },
              { value: 'dark', label: <><Moon size={14} />{t('settings.themes.dark')}</> }
            ]}
          />
        </Row>
        <Row title={t('settings.nickname')} tip={t('settings.nicknameTip')}>
          <input
            className="input"
            style={{ width: 220, maxWidth: '100%' }}
            value={nick}
            maxLength={24}
            aria-label={t('settings.nickname')}
            onChange={(e) => setNick(e.target.value)}
            onBlur={() => {
              const clean = nick.trim()
              // Пустой ник не сохраняем и возвращаем прежний, чтобы было видно, какой действует.
              if (!clean) return setNick(s.nickname)
              if (clean !== s.nickname) void update({ nickname: clean })
            }}
            onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
          />
        </Row>
        <Row title={t('settings.autostart')} tip={t('settings.autostartTip')}>
          <Switch checked={s.autostart} onChange={(v) => void update({ autostart: v })} />
        </Row>
        <Row title={t('settings.closeToTray')} tip={t('settings.closeToTrayTip')}>
          <Switch checked={s.closeToTray} onChange={(v) => void update({ closeToTray: v })} />
        </Row>
      </Card>
      <HotkeysCard />
      <LogsCard />
      <AdvancedCard>
        <Row title={t('settings.autoStartHosting')} tip={t('settings.autoStartHostingTip')}>
          <Switch checked={s.host.autoStartHosting} onChange={(v) => void update({ host: { autoStartHosting: v } })} />
        </Row>
      </AdvancedCard>
    </div>
  )
}

/** Журнал работы: 14 дней, архив для отправки, отчёт в буфер. */
function LogsCard() {
  const { t } = useTranslation()
  const toast = useApp((x) => x.toast)
  const [busy, setBusy] = useState(false)
  const save = async (): Promise<void> => {
    if (busy) return
    setBusy(true)
    try {
      const path = await api().exportLogs()
      if (path) toast({ tone: 'success', text: t('logs.saved') }, 6000)
    } catch {
      toast({ tone: 'danger', text: t('logs.failed') })
    } finally {
      setBusy(false)
    }
  }
  return (
    <Card title={t('logs.title')} icon={<FileText size={14} />}>
      <p className="card-text">{t('logs.hint')}</p>
      <div className="row-buttons">
        <Button size="sm" variant="primary" icon={<Archive size={15} />} loading={busy} onClick={() => void save()}>
          {t('logs.save')}
        </Button>
        <Button size="sm" icon={<ClipboardCopy size={15} />} onClick={() => void api().copyDiagnostics().then(() => toast({ tone: 'success', text: t('settings.diagnosticsCopied') }))}>
          {t('settings.copyDiagnostics')}
        </Button>
        <Button size="sm" variant="ghost" icon={<FolderOpen size={15} />} onClick={() => void api().openLogs()}>
          {t('settings.openLogs')}
        </Button>
      </div>
    </Card>
  )
}

/* ---------------------------------- Игрок ---------------------------------- */

function StreamTab() {
  const { t } = useTranslation()
  const st = useApp((x) => x.settings)!.stream
  const advanced = useApp((x) => x.settings!.showAdvanced)
  const hostMode = useApp((x) => x.client.policy?.mode)
  const update = useApp((x) => x.updateSettings)
  const set = (patch: Partial<typeof st>): void => void update({ stream: patch })
  const preset = currentPreset(st)
  const [vol, setVol] = useVolume()
  const keys = useApp((x) => x.settings!.hotkeys)
  const effective = clientMode(st.priority, hostMode)
  const onOff = (v: boolean): string => t(v ? 'settings.on' : 'settings.off')
  const clientMeta = (m: StreamPriority): string => {
    const c = CLIENT_TUNING[m]
    return t('settings.clientMeta', { share: Math.round(c.share * 100), pacing: onOff(c.framePacing), lower: Math.round(c.lowerAfterMs / 1000) })
  }
  return (
    <div className="settings-stack">
      <Card title={t('settings.quality')} icon={<Gauge size={14} />}>
        <Row stacked title={t('settings.mode')} tip={t('settings.modeTip')} hint={st.priority === 'auto' && hostMode ? t('settings.modeHostNow', { mode: t(`settings.modes.${hostMode}`) }) : undefined}>
          <Segmented<ClientPriority>
            value={st.priority}
            // Свой режим: выравнивание кадров по нему (дальше его можно поменять в расширенных).
            onChange={(v) => set(v === 'auto' ? { priority: v } : { priority: v, framePacing: CLIENT_TUNING[v].framePacing })}
            options={(['auto', ...STREAM_MODES] as ClientPriority[]).map((v) => ({
              value: v,
              label: t(`settings.modes.${v}`),
              tip: <TipText text={t(`settings.modeDesc.${v}`)} meta={v === 'auto' ? (hostMode ? clientMeta(hostMode) : undefined) : clientMeta(v)} />
            }))}
          />
        </Row>
        <Row title={t('settings.autoQuality')} tip={t('settings.autoQualityTip')}>
          <Switch checked={st.autoQuality} onChange={(v) => set({ autoQuality: v })} />
        </Row>
        <Row stacked title={t('settings.preset')} tip={t('settings.presetTip')} hint={st.autoQuality ? t('settings.presetsByAuto') : undefined} disabled={st.autoQuality}>
          <Segmented<Preset | 'custom'>
            value={preset}
            disabled={st.autoQuality}
            // «Своё» раскрывает расширенные настройки, где разрешение, частота и битрейт.
            onChange={(v) => (v === 'custom' ? !advanced && void update({ showAdvanced: true }) : set(PRESETS[v]))}
            options={(['economy', 'balanced', 'high', 'custom'] as const).map((v) => ({ value: v, label: t(`settings.presets.${v}`), tip: t(`settings.presetsTip.${v}`) }))}
          />
        </Row>
        <HostQualityList />
      </Card>
      <Card title={t('settings.inGame')} icon={<Volume2 size={14} />}>
        <Row title={t('settings.volume')} tip={t('settings.volumeTip')}>
          <div className="slider-field">
            <Slider value={vol} onChange={setVol} />
            <span className="sc-value">{vol}%</span>
          </div>
        </Row>
        <Row title={t('settings.muteChat')} tip={t('settings.muteChatTip')}>
          <Switch checked={st.muteHostChat} onChange={(v) => set({ muteHostChat: v })} />
        </Row>
        <Row title={t('settings.displayMode')} tip={t('settings.displayModeTip')} hint={st.displayMode === 'fullscreen' ? t('settings.fullscreenWarn') : undefined}>
          <Select<DisplayMode>
            value={st.displayMode}
            onChange={(v) => set({ displayMode: v })}
            options={(['fullscreen', 'borderless', 'windowed'] as const).map((v) => ({ value: v, label: t(`settings.displayModes.${v}`) }))}
          />
        </Row>
        <Row title={t('settings.overlayKey')} tip={t('settings.overlayKeyTip')}>
          <span className="kbd-group">
            {keys.clientMenu && <kbd className="kbd">{showKey(keys.clientMenu)}</kbd>}
            {keys.clientMenuAlt && <kbd className="kbd">{showKey(keys.clientMenuAlt)}</kbd>}
            {!keys.clientMenu && !keys.clientMenuAlt && <span className="faint">{t('hotkeys.off')}</span>}
          </span>
        </Row>
      </Card>
      <PadsCard />
      <AdvancedCard title={t('settings.advVideo')}>
        <Row title={t('settings.resolution')} tip={t('settings.resolutionTip')}>
          <Select<Resolution>
            value={st.resolution}
            onChange={(v) => set({ resolution: v })}
            options={[
              { value: 'auto', label: t('settings.resolutionAuto') },
              { value: '720', label: '1280 × 720' },
              { value: '1080', label: '1920 × 1080' },
              { value: '1440', label: '2560 × 1440' },
              { value: '4K', label: '3840 × 2160' }
            ]}
          />
        </Row>
        <Row title={t('settings.fps')} tip={t('settings.fpsTip')}>
          <Segmented<string> value={String(st.fps)} onChange={(v) => set({ fps: Number(v) })} options={['30', '60', '90', '120', '144'].map((v) => ({ value: v, label: v }))} />
        </Row>
        <Row title={t('settings.bitrate')} tip={t('settings.bitrateTip')}>
          <Select<number>
            value={st.bitrateKbps}
            onChange={(v) => set({ bitrateKbps: v })}
            options={[
              { value: 0, label: t('settings.bitrateAuto') },
              ...[...new Set([5, 10, 15, 20, 30, 40, 50, 80, 120, ...(st.bitrateKbps ? [st.bitrateKbps / 1000] : [])])]
                .sort((a, b) => a - b)
                .map((m) => ({ value: m * 1000, label: t('settings.mbps', { value: m }) }))
            ]}
          />
        </Row>
        <Row title={t('settings.codec')} tip={t('settings.codecTip')}>
          <Select<Codec>
            value={st.codec}
            onChange={(v) => set({ codec: v })}
            options={[
              { value: 'auto', label: t('common.auto') },
              { value: 'H.264', label: 'H.264' },
              { value: 'HEVC', label: 'HEVC (H.265)' },
              { value: 'AV1', label: 'AV1' }
            ]}
          />
        </Row>
        <Row title={t('settings.hdr')} tip={t('settings.hdrTip')}>
          <Switch checked={st.hdr} onChange={(v) => set({ hdr: v })} />
        </Row>
        <Row title={t('settings.yuv444')} tip={t('settings.yuv444Tip')}>
          <Switch checked={st.yuv444} onChange={(v) => set({ yuv444: v })} />
        </Row>
      </AdvancedCard>
      <AdvancedCard title={t('settings.advPicture')}>
        <Row title={t('settings.vsync')} tip={t('settings.vsyncTip')}>
          <Switch checked={st.vsync} onChange={(v) => set({ vsync: v })} />
        </Row>
        <Row
          title={t('settings.framePacing')}
          tip={t('settings.framePacingTip')}
          hint={st.priority === 'auto' ? t('settings.byMode', { value: onOff(CLIENT_TUNING[effective].framePacing) }) : undefined}
          disabled={st.priority === 'auto'}
        >
          <Switch checked={st.priority === 'auto' ? CLIENT_TUNING[effective].framePacing : st.framePacing} disabled={st.priority === 'auto'} onChange={(v) => set({ framePacing: v })} />
        </Row>
        <Row title={t('settings.perfOverlay')} tip={t('settings.perfOverlayTip')}>
          <Switch checked={st.perfOverlay} onChange={(v) => set({ perfOverlay: v })} />
        </Row>
      </AdvancedCard>
      <AdvancedCard title={t('settings.advInput')}>
        <Row title={t('settings.absoluteMouse')} tip={t('settings.absoluteMouseTip')}>
          <Switch checked={st.absoluteMouse} onChange={(v) => set({ absoluteMouse: v })} />
        </Row>
        <Row title={t('settings.singleGamepad')} tip={t('settings.singleGamepadTip')}>
          <Switch checked={st.singleGamepad} onChange={(v) => set({ singleGamepad: v })} />
        </Row>
        <Row title={t('settings.captureKeys')} tip={t('settings.captureKeysTip')}>
          <Select<CaptureKeys>
            value={st.captureSystemKeys}
            onChange={(v) => set({ captureSystemKeys: v })}
            options={(['never', 'fullscreen', 'always'] as const).map((v) => ({ value: v, label: t(`settings.captureModes.${v}`) }))}
          />
        </Row>
      </AdvancedCard>
    </div>
  )
}

/** Своё качество отдельных хостов (запоминается из меню Alt+Q). */
function HostQualityList() {
  const { t } = useTranslation()
  const hq = useApp((x) => x.settings!.hostQuality)
  const recent = useApp((x) => x.settings!.recentHosts)
  const update = useApp((x) => x.updateSettings)
  const entries = Object.entries(hq)
  return (
    <Collapse open={entries.length > 0}>
      <div className="subsection">
        <div className="section-title">{t('settings.hostQuality')}</div>
        <AnimatePresence initial={false}>
          {entries.map(([addr, q]) => {
            const p = currentPreset(q)
            return (
              <CollapseItem key={addr}>
                <Row title={recent.find((h) => h.address === addr)?.name ?? addr} hint={`${addr} · ${t(`settings.presets.${p}`)}`}>
                  <Button size="sm" variant="ghost" onClick={() => void update({ hostQuality: { [addr]: null } } as never)}>
                    {t('settings.resetHostQuality')}
                  </Button>
                </Row>
              </CollapseItem>
            )
          })}
        </AnimatePresence>
      </div>
    </Collapse>
  )
}

/* ---------------------------------- Хост ---------------------------------- */

const ENC_LABEL: Record<Exclude<EncoderPreset, 'auto' | 'custom'>, string> = { latency: 'NVENC P1', balanced: 'NVENC P3', quality: 'NVENC P5 + AQ' }

/** Потолок «Авто» одному игроку, Мбит/с: обычный и для ровного прямого канала NetBird/Tailscale («20–40»). */
function autoCapText(mode: keyof typeof HOST_TUNING): string {
  const f = HOST_TUNING[mode].capFactor / 1000
  const base = Math.round(autoBitrateCap(1) * f)
  return mode === 'stable' ? String(base) : `${base}–${Math.round(AUTO_BITRATE_CAP_WIDE * f)}`
}

/** Что сейчас действует у хоста: защита, потолок, кодирование (с пометкой «вручную»). */
function useHostSummary(h: HostSettings): string {
  const { t } = useTranslation()
  const manual = (v: string, on: boolean): string => (on ? `${v} (${t('settings.manual')})` : v)
  const enc = hostEncoder(h)
  const encText = enc === 'custom' ? t('settings.manual') : manual(ENC_LABEL[enc], h.encoderPreset !== 'auto')
  const fec = manual(String(hostFec(h)), h.lossProtection !== 'auto')
  const cap =
    h.maxBitrateKbps === 0
      ? t('settings.capUnlimited')
      : h.maxBitrateKbps === -1
        ? t('settings.capPerPlayer', { value: autoCapText(h.mode) })
        : manual(t('settings.capPerPlayer', { value: h.maxBitrateKbps / 1000 }), true)
  return t('settings.hostNow', { fec, cap, enc: encText })
}

function HostTab() {
  const { t, i18n } = useTranslation()
  const h = useApp((x) => x.settings)!.host
  const update = useApp((x) => x.updateSettings)
  const [trusted, setTrusted] = useState<TrustedFriendView[] | null>(null)
  const [displays, setDisplays] = useState<HostDisplay[]>([])
  const pendingRestart = useApp((x) => x.host?.pendingRestart)
  const summary = useHostSummary(h)

  useEffect(() => {
    void api().host.listTrusted().then(setTrusted)
    void api().host.listDisplays().then(setDisplays)
  }, [])

  const known = displays.some((d) => d.id === h.display)
  const displayOptions = [
    { value: 'primary', label: t('settings.displayPrimary') },
    ...displays.map((d, i) => ({
      value: d.id,
      label: `${d.name || t('settings.displayN', { n: i + 1 })}${d.width ? ` · ${d.width}×${d.height}${d.fps ? ` · ${t('settings.hz', { value: d.fps })}` : ''}` : ''}${d.primary ? ` (${t('settings.displayIsPrimary')})` : ''}`
    })),
    // Монитор из настроек сейчас не подключён (или список ещё не получен): оставляем его в списке.
    ...(h.display !== 'primary' && h.display !== 'virtual' && !known ? [{ value: h.display, label: t('settings.displayMissing') }] : []),
    { value: 'virtual', label: t('settings.displayVirtual') }
  ]

  // Только изменённый пункт: быстрые нажатия по разным пунктам не затирают друг друга.
  const setDefault = (key: keyof InputPerms, v: boolean): void => void update({ host: { defaultPerms: { [key]: v } } })
  const remove = async (id: string): Promise<void> => {
    await api().host.removeTrusted(id)
    setTrusted(await api().host.listTrusted())
  }
  const fmt = new Intl.DateTimeFormat(i18n.language, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
  const modeMeta = (m: StreamPriority): string => {
    const x = HOST_TUNING[m]
    return t('settings.hostMeta', { fec: x.fec, cap: autoCapText(m), enc: ENC_LABEL[x.encoder] })
  }

  return (
    <div className="settings-stack">
      <Card title={t('settings.hostMode')} icon={<Gauge size={14} />}>
        <Row stacked title={t('settings.mode')} tip={t('settings.hostModeTip')} hint={summary}>
          <Segmented<StreamPriority>
            value={h.mode}
            onChange={(v) => void update({ host: { mode: v } })}
            options={STREAM_MODES.map((v) => ({ value: v, label: t(`settings.modes.${v}`), tip: <TipText text={t(`settings.hostModeDesc.${v}`)} meta={modeMeta(v)} /> }))}
          />
        </Row>
        <Collapse open={!!pendingRestart}>
          <div className="info-note warn">{t('settings.pendingRestart')}</div>
        </Collapse>
      </Card>

      <Card title={t('settings.players')} icon={<Users size={14} />}>
        <Row title={t('settings.maxPlayers')} tip={t('settings.maxPlayersTip')}>
          <Segmented<string> value={String(h.maxPlayers)} onChange={(v) => void update({ host: { maxPlayers: Number(v) } })} options={['1', '2', '3', '4'].map((v) => ({ value: v, label: v }))} />
        </Row>
        <Row title={t('settings.defaultPerms')} tip={t('settings.defaultPermsTip')}>
          <div className="perms">
            {(
              [
                ['keyboard', <Keyboard size={16} key="k" />],
                ['mouse', <Mouse size={16} key="m" />],
                ['gamepad', <Gamepad2 size={16} key="g" />]
              ] as const
            ).map(([key, icon]) => (
              <button key={key} className={`perm ${h.defaultPerms[key] ? 'on' : ''}`} aria-pressed={h.defaultPerms[key]} onClick={() => setDefault(key, !h.defaultPerms[key])}>
                <span className="perm-icon">{icon}</span>
                {t(`host.${key}`)}
                <span className="perm-led" />
              </button>
            ))}
          </div>
        </Row>
        <Row title={t('settings.inviteAutoAdmit')} tip={t('settings.inviteAutoAdmitTip')}>
          <Switch checked={h.inviteAutoAdmit} onChange={(v) => void update({ host: { inviteAutoAdmit: v } })} />
        </Row>
      </Card>

      <Card title={t('settings.notifications')} icon={<Bell size={14} />}>
        <Row title={t('settings.notifyRequests')} tip={t('settings.notifyRequestsTip')}>
          <Switch checked={h.notifyRequests} onChange={(v) => void update({ host: { notifyRequests: v } })} />
        </Row>
        <Row title={t('settings.requestSound')} tip={t('settings.requestSoundTip')}>
          <Switch checked={h.requestSound} onChange={(v) => void update({ host: { requestSound: v } })} />
        </Row>
        <Row title={t('settings.gameNotify')} tip={t('settings.gameNotifyTip')}>
          <Switch checked={h.gameNotify} onChange={(v) => void update({ host: { gameNotify: v } })} />
        </Row>
      </Card>

      <Card title={t('settings.displayCard')} icon={<Monitor size={14} />}>
        <Row title={t('settings.display')} tip={t('settings.displayTip')} hint={displays.length ? undefined : t('settings.displayHintEmpty')}>
          <Select<string> value={h.display} onChange={(v) => void update({ host: { display: v } })} options={displayOptions} />
        </Row>
        <Collapse open={h.display === 'virtual'}>
          <div className="info-note">{t('settings.virtualExplain')}</div>
          <Row title={t('settings.virtualOnly')} tip={t('settings.virtualOnlyTip')}>
            <Switch checked={h.virtualOnly} onChange={(v) => void update({ host: { virtualOnly: v } })} />
          </Row>
        </Collapse>
      </Card>

      <Card title={t('settings.soundCard')} icon={<Volume2 size={14} />}>
        <Row title={t('settings.keepHostAudio')} tip={t('settings.keepHostAudioTip')}>
          <Switch checked={h.keepHostAudio} onChange={(v) => void update({ host: { keepHostAudio: v } })} />
        </Row>
        <Row title={t('settings.chatRouting')} tip={t('settings.chatRoutingTip')}>
          <Switch checked={h.chatRouting} onChange={(v) => void update({ host: { chatRouting: v } })} />
        </Row>
      </Card>

      <AdvancedCard title={t('settings.advEncoding')}>
        <Row stacked title={t('settings.encoderPreset')} tip={t('settings.encoderPresetTip')}>
          <Segmented<EncoderPreset>
            value={h.encoderPreset}
            onChange={(v) => void update({ host: { encoderPreset: v } })}
            options={(['auto', 'latency', 'balanced', 'quality', 'custom'] as const).map((v) => ({ value: v, label: t(`settings.encoderPresets.${v}`), tip: t(`settings.encoderTips.${v}`) }))}
          />
        </Row>
        <Collapse open={h.encoderPreset === 'custom'}>
          <EncoderCustomPanel />
        </Collapse>
        <Row title={t('settings.maxBitrate')} tip={t('settings.maxBitrateTip')}>
          <Select<number>
            value={h.maxBitrateKbps}
            onChange={(v) => void update({ host: { maxBitrateKbps: v } })}
            options={[
              { value: -1, label: t('settings.bitrateCapAuto') },
              ...[5, 10, 15, 20, 30, 50].map((m) => ({ value: m * 1000, label: t('settings.mbps', { value: m }) })),
              { value: 0, label: t('settings.unlimited') }
            ]}
          />
        </Row>
        <Row title={t('settings.lossProtection')} tip={t('settings.lossProtectionTip')}>
          <Segmented<LossProtection>
            value={h.lossProtection}
            onChange={(v) => void update({ host: { lossProtection: v } })}
            options={(['auto', 'low', 'normal', 'high', 'max'] as const).map((v) => ({ value: v, label: t(`settings.loss.${v}`) }))}
          />
        </Row>
      </AdvancedCard>

      <Card>
        <Row title={t('settings.selfCheck')} tip={t('settings.selfCheckTip')}>
          <Button size="sm" icon={<Stethoscope size={15} />} onClick={() => useApp.getState().openDiag({ mode: 'host' })}>
            {t('host.selfCheck')}
          </Button>
        </Row>
      </Card>

      <Card title={t('settings.trustedFriends')} icon={<ShieldCheck size={14} />}>
        {trusted && trusted.length === 0 && <p className="card-text">{t('settings.trustedEmpty')}</p>}
        <AnimatePresence initial={false}>
          {trusted?.map((f) => (
            <CollapseItem key={f.deviceId}>
              <div className="row">
                <Avatar name={f.nickname} size={34} />
                <div className="row-text">
                  <div className="row-title">{f.nickname}</div>
                  {f.lastSeen && <div className="row-hint">{t('settings.lastSeen', { date: fmt.format(f.lastSeen) })}</div>}
                </div>
                <Button size="sm" variant="danger" onClick={() => void remove(f.deviceId)}>
                  {t('settings.remove')}
                </Button>
              </div>
            </CollapseItem>
          ))}
        </AnimatePresence>
      </Card>
    </div>
  )
}

/* ---------------------------------- Сеть ---------------------------------- */

/** Порядок в списке: тот же, что и в выборе по умолчанию. */
const NET_ROWS: KnownNet[] = ['radmin', 'netbird', 'tailscale', 'zerotier']

function netStatusText(n: NetStatus, kind: KnownNet, disabled: boolean, t: (k: string, o?: Record<string, unknown>) => string): { text: string; tone: string } {
  const s = n[kind]
  if (disabled) return { text: t('settings.netStatus.disabled'), tone: '' }
  if (s.connected && s.ip) return { text: t('settings.netStatus.connected', { ip: s.ip }), tone: 'pill-success' }
  if (s.installed) return { text: t('settings.netStatus.off'), tone: 'pill-warning' }
  return { text: t('settings.netStatus.missing'), tone: '' }
}

function NetTab() {
  const { t } = useTranslation()
  const n = useApp((x) => x.net)
  const ns = useApp((x) => x.settings)!.net
  const packetSize = useApp((x) => x.settings!.stream.packetSize)
  const recent = useApp((x) => x.settings!.recentHosts)
  const update = useApp((x) => x.updateSettings)
  const [help, setHelp] = useState(false)
  const [scan, setScan] = useState<NetStatus['candidates'] | null>(null)
  const [scanning, setScanning] = useState(false)
  const [target, setTarget] = useState<string>(recent[0]?.address ?? '')
  const [check, setCheck] = useState(false)

  const toggle = (kind: VpnKind, on: boolean): void => {
    const disabled = on ? ns.disabled.filter((k) => k !== kind) : [...new Set([...ns.disabled, kind])]
    void update({ net: { disabled } })
  }
  const rescan = async (): Promise<void> => {
    setScanning(true)
    try {
      setScan((await api().scanNet()).candidates ?? [])
    } finally {
      setScanning(false)
    }
  }
  useEffect(() => {
    void rescan()
    // Только при открытии вкладки.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  // Разрешённые адаптеры показываем, даже если сейчас их нет в системе (чтобы их можно было убрать).
  const candidates = [...(scan ?? n.candidates ?? [])]
  for (const name of ns.extraAdapters) if (!candidates.some((c) => c.name === name)) candidates.push({ name, ip: '' })
  const setAdapter = (name: string, on: boolean): void => {
    const extraAdapters = on ? [...new Set([...ns.extraAdapters, name])] : ns.extraAdapters.filter((x) => x !== name)
    void update({ net: { extraAdapters } })
  }
  const steps = t('settings.netbirdSteps', { returnObjects: true }) as string[]

  return (
    <div className="settings-stack">
      <Card title={t('settings.networks')} icon={<Network size={14} />}>
        {NET_ROWS.map((kind) => {
          const off = ns.disabled.includes(kind)
          const st = netStatusText(n, kind, off, t)
          const name = t(`settings.netNames.${kind}`)
          return (
            <Row key={kind} title={name} tip={t(`settings.netTips.${kind}`)} disabled={off}>
              <span className={`pill ${st.tone}`}>{st.text}</span>
              <Switch checked={!off} onChange={(v) => toggle(kind, v)} label={t('settings.netUse', { name })} />
            </Row>
          )
        })}
        <Row title={t('settings.prefer')} tip={t('settings.preferTip')}>
          <Select<'auto' | VpnKind>
            value={ns.prefer}
            onChange={(v) => void update({ net: { prefer: v } })}
            options={[{ value: 'auto' as const, label: t('settings.preferAuto') }, ...(['radmin', 'netbird', 'tailscale', 'zerotier', 'other'] as const).map((k) => ({ value: k, label: t(`settings.netNames.${k}`) }))]}
          />
        </Row>
        <button className="disclosure" aria-expanded={help} onClick={() => setHelp(!help)}>
          <ChevronDown size={16} style={{ transform: help ? 'rotate(180deg)' : undefined }} />
          {t('settings.netbirdHelp')}
        </button>
        <Collapse open={help}>
          <ol className="how-to">
            {steps.map((s) => (
              <li key={s}>{s}</li>
            ))}
          </ol>
          <div className="row-buttons">
            <Button size="sm" onClick={() => void api().openExternal('https://app.netbird.io/')}>
              netbird.io
            </Button>
            <Button size="sm" variant="ghost" onClick={() => void api().openExternal('https://netbird.io/download')}>
              {t('update.download')}
            </Button>
          </div>
        </Collapse>
      </Card>

      <Card title={t('settings.channel')} icon={<Activity size={14} />}>
        <Row title={t('settings.channelHost')} tip={t('settings.channelTip')}>
          <Select<string>
            value={target}
            onChange={setTarget}
            options={[...recent.map((h) => ({ value: h.address, label: `${h.name} · ${h.address}` })), { value: '', label: t('settings.channelOnlyInternet') }]}
          />
          <Button size="sm" variant="primary" icon={<Activity size={15} />} onClick={() => setCheck(true)}>
            {t('settings.channelRun')}
          </Button>
        </Row>
      </Card>
      <ChannelCheckModal open={check} address={target || undefined} onClose={() => setCheck(false)} />

      <AdvancedCard title={t('settings.advAdapters')}>
        <Row title={t('settings.adaptersFound')} tip={t('settings.adaptersTip')} hint={candidates.length ? undefined : t('settings.adaptersEmpty')}>
          <Button size="sm" variant="ghost" icon={<RefreshCw size={15} className={scanning ? 'spin' : undefined} />} disabled={scanning} onClick={() => void rescan()}>
            {t('settings.adaptersScan')}
          </Button>
        </Row>
        {candidates.map((c) => (
          <Row key={c.name} title={<><Cable size={15} />{c.name}</>} hint={[c.description, c.ip].filter(Boolean).join(' · ') || undefined}>
            <Switch checked={ns.extraAdapters.includes(c.name)} onChange={(v) => setAdapter(c.name, v)} label={c.name} />
          </Row>
        ))}
      </AdvancedCard>

      <AdvancedCard title={t('settings.advPackets')}>
        <Row title={t('settings.packetSize')} tip={t('settings.packetSizeTip')}>
          <Select<number>
            value={packetSize}
            onChange={(v) => void update({ stream: { packetSize: v } })}
            options={[{ value: 0, label: t('common.auto') }, ...[1024, 1200, 1280, 1392].map((v) => ({ value: v, label: t('settings.bytes', { value: v }) }))]}
          />
        </Row>
      </AdvancedCard>
    </div>
  )
}

/* ------------------------------- О программе ------------------------------- */

function About() {
  const { t } = useTranslation()
  const info = useApp((x) => x.appInfo)
  const auto = useApp((x) => x.settings!.updates.auto)
  const update = useApp((x) => x.updateSettings)
  return (
    <div className="settings-stack">
      <Card>
        <div className="about-head">
          <div className="hero-logo" style={{ width: 52, height: 52, margin: 0 }}>
            <PixelLogo size={52} />
          </div>
          <div>
            <div className="about-name">Streamly</div>
            <div className="muted">{t('settings.version', { version: info?.version ?? '' })}</div>
          </div>
        </div>
        <p className="card-text">{t('settings.aboutText')}</p>
      </Card>

      <Card title={t('update.title')} icon={<Download size={14} />}>
        <UpdatePanel />
        <Row title={t('update.auto')} tip={t('update.autoHint')}>
          <Switch checked={auto} onChange={(v) => void update({ updates: { auto: v } })} />
        </Row>
      </Card>

      <AdvancedCard title={t('settings.components')}>
        <Row title={<><Cpu size={15} />Moonlight</>}>
          <span className={`pill ${info?.moonlightAvailable ? 'pill-success' : 'pill-danger'}`}>{info?.moonlightAvailable ? t('settings.bundled') : t('settings.notBundled')}</span>
        </Row>
        <Row title={<><Server size={15} />Apollo</>}>
          <span className={`pill ${info?.apolloInstalled ? 'pill-success' : info?.apolloBundled ? 'pill-accent' : 'pill-danger'}`}>
            {info?.apolloInstalled ? t('settings.installed') : info?.apolloBundled ? t('settings.notInstalledBundled') : t('settings.notBundled')}
          </span>
        </Row>
        <div className="row-buttons card-foot">
          {(
            [
              ['Streamly', 'https://github.com/DenHaIz/Streamly'],
              ['Apollo', 'https://github.com/ClassicOldSong/Apollo'],
              ['Moonlight', 'https://github.com/moonlight-stream/moonlight-qt'],
              ['Radmin VPN', 'https://www.radmin-vpn.com/'],
              ['NetBird', 'https://netbird.io/download'],
              ['ZeroTier', 'https://www.zerotier.com/download/']
            ] as const
          ).map(([name, url]) => (
            <Button key={name} size="sm" onClick={() => void api().openExternal(url)}>
              {name}
            </Button>
          ))}
        </div>
      </AdvancedCard>
    </div>
  )
}
