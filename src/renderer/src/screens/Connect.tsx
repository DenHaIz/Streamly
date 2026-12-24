import { AnimatePresence, motion } from 'framer-motion'
import { Activity, Check, Clock, MonitorPlay, PlugZap, RefreshCw, Search, Unplug, X, Stethoscope } from 'lucide-react'
import { ChannelCheckModal } from '@/components/ChannelCheck'
import { useEffect, useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import type { ClientState, DiscoveredHost, ErrorCode } from '@shared/types'
import { useApp } from '@/store/app'
import { api } from '@/lib/bridge'
import { Avatar, Button, listItem, Swap } from '@/components/ui'
import { RadminHelp } from '@/components/RadminBadge'
import { showKey } from '@/components/Hotkeys'
import { ErrorCard } from '@/components/ErrorCard'
import { StreamControls, StreamStats } from '@/components/StreamControls'

const ACTIVE: ClientState['phase'][] = ['connecting', 'waitingApproval', 'pairing', 'launching']

/** Ошибки, при которых полезна «Проверка связи»: она покажет, что именно не так в сети. */
const NETWORK_ERRORS = new Set<ErrorCode>(['host_unreachable', 'host_not_hosting', 'pair_no_request', 'pair_failed', 'stream_timeout', 'stream_failed', 'connection_lost'])

export function Connect() {
  const client = useApp((s) => s.client)
  const online = useApp((s) => s.net.links.length > 0)
  const view = ACTIVE.includes(client.phase) ? 'progress' : client.phase === 'streaming' ? 'streaming' : client.phase === 'error' || client.phase === 'ended' ? 'result' : online ? 'list' : 'net'
  return (
    <div className="page-inner">
      <Swap k={view}>
        {view === 'progress' && <Progress client={client} />}
        {view === 'streaming' && <Streaming client={client} />}
        {view === 'result' && <Result client={client} />}
        {view === 'net' && <NoRadmin />}
        {view === 'list' && <HostList />}
      </Swap>
    </div>
  )
}

function NoRadmin() {
  return (
    <div className="card card-pad center-card net-card">
      <RadminHelp />
    </div>
  )
}

/** Повторный клик, пока подключение уже запускается, не должен обрывать первую попытку. */
let connectingUntil = 0
function connectOnce(address: string): void {
  if (Date.now() < connectingUntil) return
  connectingUntil = Date.now() + 1500
  void api().client.connect(address)
}

const isIp = (s: string): boolean => /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.test(s) && s.split('.').every((n) => Number(n) <= 255)

function HostList() {
  const { t } = useTranslation()
  const hosts = useApp((s) => s.hosts)
  const [searching, setSearching] = useState(false)
  const [manual, setManual] = useState('')
  const [channel, setChannel] = useState(false)

  const discover = async (visible: boolean): Promise<void> => {
    if (visible) setSearching(true)
    try {
      await api().client.discover()
    } finally {
      if (visible) setSearching(false)
    }
  }

  useEffect(() => {
    void discover(true)
    // Фоновое обновление списка не трогает индикатор поиска, чтобы статус не мигал.
    // Окно свёрнуто в трей — не ищем: каждый поиск запускает arp и шлёт пакеты; при возвращении — сразу.
    const tick = (): void => {
      if (!document.hidden) void discover(!useApp.getState().hosts.some((h) => h.online))
    }
    const timer = setInterval(tick, 10_000)
    const shown = (): void => {
      if (!document.hidden) tick()
    }
    document.addEventListener('visibilitychange', shown)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', shown)
    }
  }, [])

  const submit = (e: FormEvent): void => {
    e.preventDefault()
    if (isIp(manual.trim())) connectOnce(manual.trim())
  }

  return (
    <div>
      <div className="page-header">
        <h1 className="page-title">{t('connect.title')}</h1>
        <div className="spacer" />
        <Button size="lg" icon={<RefreshCw size={18} className={searching ? 'spin' : ''} />} onClick={() => void discover(true)} disabled={searching}>
          {t('connect.refresh')}
        </Button>
      </div>

      <div className="radar-row card card-pad">
        <div className={`radar ${searching ? 'active' : ''}`}>
          <span />
          <span />
          <span />
          <Search size={18} />
        </div>
        <div style={{ flex: 1 }}>
          <div style={{ fontWeight: 600 }}>{searching ? t('connect.searching') : hosts.some((h) => h.online) ? t('connect.found') : t('connect.nothing')}</div>
          {/* Подсказка остаётся и во время поиска: иначе список под ней прыгал бы при каждом обновлении. */}
          {!hosts.some((h) => h.online) && <div className="faint" style={{ fontSize: 'var(--fs-sm)', marginTop: 2 }}>{t('connect.nothingHint')}</div>}
        </div>
      </div>

      <div className="hosts">
        <AnimatePresence initial={false}>
          {hosts.map((h) => (
            <HostCard key={h.address} h={h} />
          ))}
        </AnimatePresence>
      </div>

      <form className="card card-pad manual" onSubmit={submit}>
        <label className="field">
          <span className="field-label">{t('connect.manual')}</span>
          <input className="input" placeholder={t('connect.manualPlaceholder')} value={manual} onChange={(e) => setManual(e.target.value.replace(/,/g, '.').replace(/[^\d.]/g, ''))} maxLength={15} inputMode="decimal" />
        </label>
        <Button
          type="button"
          variant="ghost"
          disabled={!isIp(manual.trim())}
          icon={<Stethoscope size={16} />}
          onClick={() => useApp.getState().openDiag({ mode: 'client', address: manual.trim() })}
        >
          {t('connect.check')}
        </Button>
        <Button type="button" variant="ghost" disabled={!isIp(manual.trim())} icon={<Activity size={16} />} onClick={() => setChannel(true)}>
          {t('settings.channel')}
        </Button>
        <Button type="submit" variant="primary" disabled={!isIp(manual.trim())} icon={<PlugZap size={16} />}>
          {t('connect.connect')}
        </Button>
      </form>
      <ChannelCheckModal open={channel} address={manual.trim()} onClose={() => setChannel(false)} />
    </div>
  )
}

function HostCard({ h }: { h: DiscoveredHost }) {
  const { t } = useTranslation()
  const full = h.online && h.slotsUsed >= h.maxSlots
  return (
    <motion.button
      layout="position"
      {...listItem}
      className={`card host-card ${h.online ? '' : 'offline'}`}
      onClick={() => h.online && !full && connectOnce(h.address)}
      disabled={!h.online || full}
    >
      <Avatar name={h.name} />
      <div style={{ flex: 1, minWidth: 0, textAlign: 'left' }}>
        <div className="player-name">
          <span className="name-text">{h.name}</span>
        </div>
        <div className="faint" style={{ fontSize: 'var(--fs-sm)' }}>
          {h.address}
          {h.source === 'recent' && ` · ${t('connect.recent')}`}
        </div>
      </div>
      {h.online ? (
        <span className={`pill ${full ? 'pill-warning' : 'pill-success'}`}>
          <span className="dot" />
          {full ? t('connect.full') : t('connect.slots', { used: h.slotsUsed, max: h.maxSlots })}
        </span>
      ) : (
        <span className="pill">{t('common.offline')}</span>
      )}
      {/* Вся карточка — кнопка; «Подключиться» на ней показывает, что произойдёт. */}
      {h.online && !full && (
        <span className="btn btn-primary">
          <PlugZap size={16} />
          {t('connect.connect')}
        </span>
      )}
    </motion.button>
  )
}

function Progress({ client }: { client: ClientState }) {
  const { t } = useTranslation()
  const steps: ClientState['phase'][] = ['connecting', 'waitingApproval', 'pairing', 'launching']
  const current = steps.indexOf(client.phase)
  const name = client.host?.name ?? client.host?.address ?? ''
  return (
    <div className="card card-pad center-card">
      <div className="connect-hero">
        <div className="pulse-ring" />
        <Avatar name={name} size={64} />
      </div>
      <h2 className="card-title name-title">{name}</h2>
      <div className="steps">
        {steps.map((s, i) => {
          const state = i < current ? 'done' : i === current ? 'active' : 'todo'
          return (
            <div key={s} className={`step step-${state}`}>
              <span className="step-icon">{state === 'done' ? <Check size={14} /> : state === 'active' ? <span className="spinner" style={{ width: 14, height: 14, borderWidth: 2 }} /> : i + 1}</span>
              {t(`connect.steps.${s}`)}
            </div>
          )
        })}
      </div>
      {/* Место под подсказку занято всегда: карточка и кнопка «Отмена» не прыгают от этапа к этапу. */}
      <p className="muted progress-hint">
        {client.phase === 'waitingApproval'
          ? t('connect.approvalHint')
          : client.measuring
            ? t('connect.measuring')
            : client.phase === 'pairing' || client.phase === 'launching'
              ? t('connect.firewallHint')
              : null}
      </p>
      <Button size="lg" icon={<X size={18} />} onClick={() => void api().client.cancel()}>
        {t('common.cancel')}
      </Button>
    </div>
  )
}

/** Время в игре. Отдельно, чтобы раз в секунду перерисовывалось только оно. */
function Elapsed({ since }: { since?: number }) {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(id)
  }, [])
  if (!since) return <>0:00</>
  const s = Math.max(0, Math.floor((now - since) / 1000))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const sec = String(s % 60).padStart(2, '0')
  return <>{h ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`}</>
}

function Streaming({ client }: { client: ClientState }) {
  const { t } = useTranslation()
  const menuKey = useApp((s) => s.settings!.hotkeys.clientMenu || s.settings!.hotkeys.clientMenuAlt)
  return (
    <div className="card card-pad center-card stream-card">
      <div className="setup-orb success">
        <MonitorPlay size={28} />
      </div>
      <h2 className="card-title">{t('connect.streamingTitle')}</h2>
      <div className="pill pill-danger" style={{ margin: '0 auto 12px' }}>
        <span className="dot pulse" />
        {client.host?.name} · <Clock size={12} /> <Elapsed since={client.startedAt} />
      </div>
      <div className="stream-facts">
        {client.rttMs !== undefined && <span className="pill">{t('connect.latency', { ms: client.rttMs })}</span>}
        {client.jitterMs !== undefined && client.jitterMs >= 10 && <span className="pill pill-warning">{t('connect.jitter', { ms: client.jitterMs })}</span>}
        {client.policy?.hostAudio && <span className="pill">{t('connect.hostAudio')}</span>}
        {!!client.policy?.maxBitrateKbps && <span className="pill">{t('connect.bitrateCap', { mbps: Math.round(client.policy.maxBitrateKbps / 1000) })}</span>}
      </div>
      <div className="kbd-hint">
        <kbd className="kbd">{showKey(menuKey) || '—'}</kbd>
        <span>{t('connect.overlayHint')}</span>
      </div>
      {/* Главная кнопка экрана — сразу на виду, а не под статистикой и настройками. */}
      <Button variant="danger-solid" size="lg" className="wide" icon={<Unplug size={18} />} onClick={() => void api().client.cancel()}>
        {t('connect.disconnect')}
      </Button>
      <StreamStats withMoonlight />
      <StreamControls />
    </div>
  )
}

function Result({ client }: { client: ClientState }) {
  const { t } = useTranslation()
  const ended = client.phase === 'ended'
  const [channel, setChannel] = useState(false)
  const address = client.host?.address
  const canRetry = address && client.error !== 'kicked' && client.error !== 'denied' && client.error !== 'moonlight_missing'
  if (!ended) {
    return (
      <ErrorCard
        code={client.error ?? 'unknown'}
        detail={[
          client.host && client.host.name !== client.host.address ? `${client.host.name} (${client.host.address})` : client.host?.address,
          client.errorDetail
        ]
          .filter(Boolean)
          .join('\n')}
        actions={
          <>
            <Button onClick={() => void api().client.reset()}>{t('connect.toHosts')}</Button>
            {address && NETWORK_ERRORS.has(client.error ?? 'unknown') && (
              <Button icon={<Stethoscope size={16} />} onClick={() => useApp.getState().openDiag({ mode: 'client', address })}>
                {t('connect.check')}
              </Button>
            )}
            {canRetry && (
              <Button variant="primary" icon={<RefreshCw size={16} />} onClick={() => void api().client.connect(address)}>
                {t('common.retry')}
              </Button>
            )}
          </>
        }
      />
    )
  }
  return (
    <div className="card card-pad center-card">
      <div className="setup-orb">
        <Check size={28} />
      </div>
      <h2 className="card-title">{t('connect.endedTitle')}</h2>
      <p className="muted">{t('connect.endedText')}</p>
      <div className="error-actions">
        <Button onClick={() => void api().client.reset()}>{t('connect.toHosts')}</Button>
        {/* После игры с рывками — сразу проверить, где скачет пинг. */}
        {address && (
          <Button icon={<Activity size={16} />} onClick={() => setChannel(true)}>
            {t('settings.channel')}
          </Button>
        )}
        {address && (
          <Button variant="primary" icon={<RefreshCw size={16} />} onClick={() => void api().client.connect(address)}>
            {t('connect.again')}
          </Button>
        )}
      </div>
      {address && <ChannelCheckModal open={channel} address={address} onClose={() => setChannel(false)} />}
    </div>
  )
}
