import { AnimatePresence, motion, useAnimate } from 'framer-motion'
import {
  ArrowLeftRight,
  Check,
  ListOrdered,
  MoreHorizontal,
  Tv,
  Copy,
  Download,
  Cpu,
  Gamepad2,
  Hand,
  Headphones,
  Info,
  Keyboard,
  LogIn,
  Mouse,
  Power,
  RefreshCcw,
  RotateCw,
  Send,
  Server,
  ShieldCheck,
  Stethoscope,
  Upload,
  TriangleAlert,
  UserMinus,
  Radio,
  UserPlus,
  Users,
  WifiOff,
  X
} from 'lucide-react'
import { memo, useEffect, useRef, useState, type ReactNode, type Ref } from 'react'
import { inviteMessage, inviteParams } from '@shared/invite'
import { useTranslation } from 'react-i18next'
import type { InputPerms } from '@shared/perms'
import type { HostState, JoinRequestView, PlayerView } from '@shared/types'
import { useApp } from '@/store/app'
import { autoBitrateCap } from '@shared/quality'
import { HOST_TUNING } from '@shared/modes'
import { showKey } from '@/components/Hotkeys'
import { api } from '@/lib/bridge'
import { Avatar, Button, Collapse, listItem, Modal, Swap } from '@/components/ui'
import { RadminHelp } from '@/components/RadminBadge'
import { ErrorCard } from '@/components/ErrorCard'

const VIGEM_URL = 'https://github.com/nefarius/ViGEmBus/releases'

export function Host() {
  const host = useApp((s) => s.host)
  // Хватает любой сети: Radmin или ZeroTier.
  const online = useApp((s) => s.net.links.length > 0)
  // true, пока запуск запрошен, а хост ещё не ушёл из 'idle' (чтобы не мигала карточка «остановлен»).
  const [starting, setStarting] = useState(false)
  const { t } = useTranslation()

  const start = (): void => {
    setStarting(true)
    void api()
      .host.start()
      .catch(() => useApp.getState().toast({ tone: 'danger', text: t('errors.unknown') }))
      .finally(() => setStarting(false))
  }

  // Заходя на экран (или когда появилась сеть Radmin или ZeroTier), сразу запускаем хост: пользователь уже нажал «Я хост».
  // Только при входе: после «Остановить» экран не должен перезапускать хост сам.
  const firstStart = useRef(true)
  useEffect(() => {
    if (host?.phase === 'running') firstStart.current = false
  }, [host?.phase])
  useEffect(() => {
    if (!online) return
    const h = useApp.getState().host
    const waitingForNet = h?.phase === 'error' && h.error === 'no_radmin'
    // Остановленный хостинг возвращение сети не запускает.
    if (waitingForNet || (firstStart.current && (!h || h.phase === 'idle'))) start()
    firstStart.current = false
  }, [online])

  const view =
    !online && host?.phase !== 'running'
      ? 'net'
      : host?.phase === 'idle' && !starting
        ? 'stopped'
        : !host || ['idle', 'checking', 'configuring', 'installing'].includes(host.phase)
          ? 'progress'
          : host.phase === 'needsInstall'
            ? 'install'
            : host.phase === 'needsCredentials'
              ? 'creds'
              : host.phase === 'error'
                ? 'error'
                : 'dash'
  return (
    <div className="page-inner">
      <Swap k={view}>
        {view === 'net' && (
          <div className="card card-pad center-card net-card">
            <RadminHelp />
          </div>
        )}
        {view === 'stopped' && <Stopped onStart={start} />}
        {view === 'progress' && <SetupProgress phase={host?.phase ?? 'checking'} />}
        {view === 'install' && <NeedsInstall error={host?.error} />}
        {view === 'creds' && <Credentials />}
        {view === 'error' && (
          <ErrorCard
            code={host?.error ?? 'unknown'}
            detail={host?.errorDetail}
            actions={
              <Button variant="primary" size="lg" icon={<RotateCw size={18} />} onClick={start} loading={starting}>
                {t('common.retry')}
              </Button>
            }
          />
        )}
        {view === 'dash' && host && <Dashboard host={host} />}
      </Swap>
    </div>
  )
}

function Stopped({ onStart }: { onStart: () => void }) {
  const { t } = useTranslation()
  return (
    <div className="card card-pad center-card">
      <div className="setup-orb">
        <Power size={28} />
      </div>
      <h2 className="card-title">{t('host.stoppedTitle')}</h2>
      <p className="muted">{t('host.stoppedText')}</p>
      <Button variant="primary" size="lg" icon={<Radio size={18} />} onClick={onStart}>
        {t('host.start')}
      </Button>
    </div>
  )
}

function SetupProgress({ phase }: { phase: HostState['phase'] }) {
  const { t } = useTranslation()
  const steps: { key: HostState['phase']; label: string }[] = [
    { key: 'checking', label: t('host.checking') },
    ...(phase === 'installing' ? [{ key: 'installing' as const, label: t('host.installing') }] : []),
    { key: 'configuring', label: t('host.configuring') }
  ]
  const current = Math.max(0, steps.findIndex((s) => s.key === phase))
  return (
    <div className="card card-pad center-card">
      <div className="setup-orb">
        <div className="setup-orb-ring" />
        <Server size={28} />
      </div>
      <div className="steps">
        {steps.map((s, i) => {
          const state = i < current ? 'done' : i === current ? 'active' : 'todo'
          return (
            <div key={s.key} className={`step step-${state}`}>
              <span className="step-icon">{state === 'done' ? <Check size={14} /> : state === 'active' ? <span className="spinner" style={{ width: 14, height: 14, borderWidth: 2 }} /> : i + 1}</span>
              {s.label}
            </div>
          )
        })}
      </div>
      {phase === 'installing' && <p className="muted">{t('host.installHint')}</p>}
      {phase !== 'installing' && (
        <Button
          size="lg"
          icon={<X size={18} />}
          onClick={() => {
            useApp.getState().go('home')
            void api().host.stop()
          }}
        >
          {t('common.cancel')}
        </Button>
      )}
    </div>
  )
}

function NeedsInstall({ error }: { error?: string }) {
  const { t } = useTranslation()
  return (
    <div className="card card-pad center-card">
      <div className="setup-orb">
        <Download size={28} />
      </div>
      <h2 className="card-title">{t('host.needsInstallTitle')}</h2>
      <p className="muted">{t('host.needsInstallText')}</p>
      {error && <div className="pill pill-warning" style={{ marginBottom: 14 }}>{t(`errors.${error}`)}</div>}
      <Button variant="primary" size="lg" icon={<ShieldCheck size={18} />} onClick={() => void api().host.install()}>
        {t('host.install')}
      </Button>
    </div>
  )
}

function Credentials() {
  const { t } = useTranslation()
  const [user, setUser] = useState('')
  const [pass, setPass] = useState('')
  /** wrong — Apollo не принял пароль, silent — Apollo не ответил. */
  const [bad, setBad] = useState<'wrong' | 'silent' | null>(null)
  const [busy, setBusy] = useState(false)
  const [scope, animate] = useAnimate<HTMLInputElement>()
  const shake = (): void => {
    if (!scope.current) return
    void animate(scope.current, { x: [0, -8, 8, -5, 5, 0] }, { duration: 0.4 })
    scope.current.focus()
    scope.current.select()
  }
  const submit = async (): Promise<void> => {
    if (busy) return
    setBusy(true)
    try {
      const ok = await api().host.submitCredentials(user, pass)
      setBad(ok ? null : 'wrong')
      if (!ok) shake()
    } catch {
      setBad('silent')
    } finally {
      setBusy(false)
    }
  }
  return (
    <form
      className="card card-pad center-card"
      onSubmit={(e) => {
        e.preventDefault()
        void submit()
      }}
    >
      <div className="setup-orb">
        <LogIn size={26} />
      </div>
      <h2 className="card-title">{t('host.credentialsTitle')}</h2>
      <p className="muted">{t('host.credentialsText')}</p>
      <div style={{ display: 'grid', gap: 12, textAlign: 'left', margin: '6px 0 18px' }}>
        <input className={`input ${bad === 'wrong' ? 'invalid' : ''}`} placeholder={t('host.username')} aria-label={t('host.username')} autoComplete="username" value={user} onChange={(e) => setUser(e.target.value)} autoFocus />
        <input
          ref={scope}
          className={`input ${bad === 'wrong' ? 'invalid' : ''}`}
          type="password"
          placeholder={t('host.password')}
          aria-label={t('host.password')}
          autoComplete="current-password"
          value={pass}
          onChange={(e) => setPass(e.target.value)}
        />
        {bad && <div className="form-error">{t(bad === 'wrong' ? 'host.wrongCredentials' : 'host.apolloSilent')}</div>}
      </div>
      <Button type="submit" variant="primary" size="lg" loading={busy} disabled={!user || !pass}>
        {t('host.signIn')}
      </Button>
    </form>
  )
}

function CopyAddress({ address }: { address: string }) {
  const { t } = useTranslation()
  const [copied, setCopied] = useState(false)
  return (
    <button
      className="address"
      onClick={() => {
        void api().copyText(address)
        setCopied(true)
        setTimeout(() => setCopied(false), 1600)
      }}
      title={t('common.copy')}
    >
      <span className="address-ip">{address}</span>
      <span className={`address-icon ${copied ? 'ok' : ''}`}>{copied ? <Check size={18} /> : <Copy size={18} />}</span>
    </button>
  )
}

function SlotMeter({ used, max }: { used: number; max: number }) {
  return (
    <div className="slots">
      {Array.from({ length: max }, (_, i) => (
        <span key={i} className={`slot ${i < used ? 'on' : ''}`} />
      ))}
    </div>
  )
}

function Dashboard({ host }: { host: HostState }) {
  const { t, i18n } = useTranslation()
  const go = useApp((s) => s.go)
  const [confirmStop, setConfirmStop] = useState(false)
  const [confirmKickAll, setConfirmKickAll] = useState(false)
  const [stopping, setStopping] = useState(false)
  const capKbps = useApp((s) => s.settings?.host.maxBitrateKbps ?? 0)
  const mode = useApp((s) => s.settings?.host.mode ?? 'balanced')
  const pauseKey = useApp((s) => showKey(s.settings?.hotkeys.hostPause ?? ''))
  const toast = useApp((s) => s.toast)
  // Готовый текст-приглашение: что сделать другу, чтобы подключиться.
  const invite = async (): Promise<void> => {
    try {
      const inv = await api().host.createInvite()
      if (!inv) throw new Error('no invite')
      await api().copyText(inviteMessage(i18n.language === 'en' ? 'en' : 'ru', inviteParams(host, inv.link)))
      toast({ tone: 'success', text: t('host.inviteCopied') }, 6000)
    } catch {
      toast({ tone: 'danger', text: t('hostMenu.inviteFailed') })
    }
  }
  const stop = (): void => {
    if (stopping) return
    setStopping(true)
    setConfirmStop(false)
    // Сначала уходим с экрана, иначе он успел бы показать промежуточное состояние остановки.
    go('home')
    void api().host.stop()
  }
  return (
    <div>
      <div className="page-header">
        <h1 className="page-title">{t('host.title')}</h1>
        <span className="pill pill-danger">
          <span className="dot pulse" />
          {t('host.live')}
        </span>
        <div className="spacer" />
        <Button variant="ghost" size="lg" icon={<Stethoscope size={18} />} onClick={() => useApp.getState().openDiag({ mode: 'host' })}>
          {t('host.selfCheck')}
        </Button>
        <Button variant="primary" size="lg" icon={<Send size={18} />} onClick={() => void invite()}>
          {t('host.invite')}
        </Button>
        <Button variant="danger-solid" size="lg" icon={<Power size={18} />} loading={stopping} onClick={() => (host.players.length ? setConfirmStop(true) : stop())}>
          {t('host.stop')}
        </Button>
      </div>

      <div className="host-grid">
        <div className="card card-pad address-card">
          <div className="section-title">{t('host.yourAddress')}</div>
          {host.addresses && host.addresses.length > 1 ? (
            // Хост в нескольких сетях: друг берёт адрес той сети, в которой он сам.
            <div style={{ display: 'grid', gap: 8 }}>
              {host.addresses.map((a) => (
                <div key={a.ip}>
                  <div className="faint" style={{ fontSize: 'var(--fs-xs)', marginBottom: 4 }}>
                    {t(`settings.netNames.${a.kind}`)}
                  </div>
                  <CopyAddress address={a.ip} />
                </div>
              ))}
            </div>
          ) : (
            host.address && <CopyAddress address={host.address} />
          )}
          <p className="faint" style={{ margin: '10px 0 0', fontSize: 'var(--fs-sm)' }}>
            {t('host.addressHint')}
          </p>
        </div>
        <div className="card card-pad slots-card">
          <div className="section-title">
            <Users size={14} />
            {t('host.players')}
          </div>
          <div className="slots-count">{t('host.slots', { used: host.players.length, max: host.maxPlayers })}</div>
          <SlotMeter used={host.players.length} max={host.maxPlayers} />
          {host.players.length > 0 && (host.uploadMbps !== undefined || capKbps !== 0) && (
            <div className="upload-note" title={t('host.uploadHint')}>
              <Upload size={13} />
              {host.uploadMbps !== undefined
                ? t('host.uploadNow', { mbps: host.uploadMbps })
                : t('host.upload', { mbps: Math.round((host.players.length * (capKbps === -1 ? autoBitrateCap(host.players.length) * HOST_TUNING[mode].capFactor : capKbps)) / 1000) })}
            </div>
          )}
          {host.encoder && (
            <div className={`upload-note ${host.encoder.vendor === 'software' ? 'warn' : ''}`} title={t('host.encoderHint')}>
              <Cpu size={13} />
              {t('host.encoder', {
                name: t(`host.encoders.${host.encoder.vendor}`),
                codecs: ['H.264', host.encoder.hevc && 'HEVC', host.encoder.av1 && 'AV1'].filter(Boolean).join(', ')
              })}
            </div>
          )}
        </div>
      </div>

      {/* XInput в Windows видит не больше 4 Xbox-геймпадов: один обычно у самого хоста. */}
      <Notice show={host.players.filter((p) => p.perms.gamepad).length + 1 > 4} icon={<Gamepad2 size={18} />}>
        {t('host.padLimit')}
      </Notice>
      <Notice
        show={!host.gamepadDriver}
        icon={<TriangleAlert size={18} />}
        actions={
          <>
            <Button size="sm" variant="ghost" onClick={() => void api().openExternal(VIGEM_URL)}>
              {t('host.getDriver')}
            </Button>
            <GamepadDriverButton />
          </>
        }
      >
        {t('host.noGamepadDriver')}
      </Notice>
      <Notice
        show={host.inputPaused}
        icon={<Hand size={18} />}
        actions={
          <Button size="sm" variant="primary" onClick={() => void api().host.setInputPaused(false)}>
            {t('host.resumeInput')}
          </Button>
        }
      >
        {t('host.pausedBanner', { key: pauseKey ? ` (${pauseKey})` : '' })}
      </Notice>
      <Notice show={!!host.apolloDown} icon={<span className="spinner" />}>
        {t('host.apolloDown')}
      </Notice>
      <Notice show={!!host.wrongGpu || host.encoder?.vendor === 'software'} icon={<Cpu size={18} />}>
        {host.wrongGpu ? t('host.wrongGpu', { gpu: host.wrongGpu.better, encoder: t(`host.encoders.${host.wrongGpu.encoderVendor}`) }) : t('host.softwareEncoder')}
      </Notice>
      <AudioBanner host={host} />
      <Notice show={!!host.pendingRestart} info icon={<Info size={18} />}>
        {t('host.pendingRestart')}
      </Notice>

      <Collapse open={host.requests.length > 0}>
        <div className="section-head">
          <div className="section-title">
            <UserPlus size={14} />
            {t('host.requests')}
          </div>
        </div>
        <div className="list">
          <AnimatePresence initial={false}>
            {host.requests.map((r) => (
              <RequestCard key={r.id} r={r} />
            ))}
          </AnimatePresence>
        </div>
      </Collapse>

      {/* Управление всеми сразу — у списка игроков, а не в общей шапке: там кнопки не помещались. */}
      <div className="section-head">
        <div className="section-title">{t('host.players')}</div>
        <div className="spacer" />
        {host.players.length > 0 && (
          <Button
            size="sm"
            variant={host.inputPaused ? 'primary' : 'default'}
            icon={<Hand size={16} />}
            title={pauseKey || undefined}
            onClick={() => void api().host.setInputPaused(!host.inputPaused)}
          >
            {host.inputPaused ? t('host.resumeInput') : t('host.pauseInput')}
          </Button>
        )}
        {host.players.length > 1 && (
          <Button size="sm" variant="danger" icon={<UserMinus size={16} />} onClick={() => setConfirmKickAll(true)}>
            {t('host.kickAll')}
          </Button>
        )}
      </div>
      <div className="players">
        <AnimatePresence initial={false} mode="popLayout">
          {host.players.length === 0 ? (
            <motion.div key="empty" className="card empty" {...listItem}>
              <div className="empty-icon">
                <Users size={26} />
              </div>
              <div style={{ fontWeight: 600 }}>{t('host.noPlayers')}</div>
              <div className="faint">{t('host.noPlayersHint')}</div>
            </motion.div>
          ) : (
            host.players.map((p) => <PlayerCard key={p.deviceId} p={p} />)
          )}
        </AnimatePresence>
      </div>

      <Modal open={confirmStop} onClose={() => setConfirmStop(false)}>
        <h3 style={{ marginTop: 0 }}>{t('host.stopTitle')}</h3>
        <p className="muted">{t('host.stopConfirm')}</p>
        <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end' }}>
          <Button onClick={() => setConfirmStop(false)}>{t('common.cancel')}</Button>
          <Button variant="danger-solid" icon={<Power size={16} />} onClick={stop}>
            {t('host.stop')}
          </Button>
        </div>
      </Modal>

      <Modal open={confirmKickAll} onClose={() => setConfirmKickAll(false)}>
        <h3 style={{ marginTop: 0 }}>{t('host.kickAllTitle')}</h3>
        <p className="muted">{t('host.kickAllConfirm')}</p>
        <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end' }}>
          <Button onClick={() => setConfirmKickAll(false)}>{t('common.cancel')}</Button>
          <Button
            variant="danger-solid"
            icon={<UserMinus size={16} />}
            onClick={() => {
              setConfirmKickAll(false)
              void api().host.kickAll()
            }}
          >
            {t('host.kickAll')}
          </Button>
        </div>
      </Modal>
    </div>
  )
}

/** Полоса-предупреждение на экране хоста: раскрывается и сворачивается, не дёргая карточки под ней. */
function Notice({ show, info, icon, actions, children }: { show: boolean; info?: boolean; icon: ReactNode; actions?: ReactNode; children: ReactNode }) {
  // Пока полоса сворачивается, на ней прежний текст.
  const last = useRef({ info, icon, actions, children })
  if (show) last.current = { info, icon, actions, children }
  const c = last.current
  return (
    <Collapse open={show}>
      <div className={`card warn-card ${c.info ? 'info' : ''}`}>
        {c.icon}
        <div className="warn-text-main">{c.children}</div>
        {c.actions}
      </div>
    </Collapse>
  )
}

/** Карточки перерисовываются только при изменении своих данных (состояние хоста приходит каждые 2–5 с). */
const sameJson = <T,>(a: T, b: T): boolean => JSON.stringify(a) === JSON.stringify(b)

export const RequestCard = memo(function RequestCard({ r }: { r: JoinRequestView }) {
  const { t } = useTranslation()
  const [busy, setBusy] = useState(false)
  const respond = (d: 'allow' | 'trust' | 'deny' | 'spectate'): void => {
    if (busy) return
    setBusy(true)
    void api().host.respond(r.id, d)
  }
  return (
    <motion.div
      layout="position"
      className="card request"
      {...listItem}
    >
      <div className="request-ring">
        <Avatar name={r.nickname} />
      </div>
      <div className="request-info">
        <div className="player-name">
          <span className="name-text">{r.nickname}</span>
        </div>
        <div className="request-from">
          {r.address}
          {!r.known && (
            <span className="pill pill-warning tag" title={t('host.newDeviceHint')}>
              {t('host.newDevice')}
            </span>
          )}
        </div>
      </div>
      <div className="request-actions">
        <Button variant="danger" icon={<X size={17} />} disabled={busy} onClick={() => respond('deny')} title={t('host.deny')} aria-label={t('host.deny')}>
          <span className="collapsible">{t('host.deny')}</span>
        </Button>
        <Button icon={<Tv size={17} />} disabled={busy} onClick={() => respond('spectate')} title={t('host.spectateHint')} aria-label={t('host.spectate')}>
          <span className="collapsible">{t('host.spectate')}</span>
        </Button>
        <Button icon={<ShieldCheck size={17} />} disabled={busy} onClick={() => respond('trust')} title={t('host.trust')} aria-label={t('host.trust')}>
          <span className="collapsible">{t('host.trust')}</span>
        </Button>
        <Button variant="success" icon={<Check size={17} />} disabled={busy} onClick={() => respond('allow')}>
          {t('host.allow')}
        </Button>
      </div>
    </motion.div>
  )
}, (a, b) => sameJson(a.r, b.r))

function PermToggle({ on, selfOff, icon, label, onClick }: { on: boolean; selfOff?: boolean; icon: ReactNode; label: string; onClick: () => void }) {
  const { t } = useTranslation()
  return (
    <button
      className={`perm ${on ? 'on' : ''} ${on && selfOff ? 'self-off' : ''}`}
      onClick={onClick}
      aria-pressed={on}
      title={on && selfOff ? t('host.selfOffHint', { what: label.toLowerCase() }) : label}
    >
      <span className="perm-icon">{icon}</span>
      <span>{label}</span>
      <span className="perm-led" />
    </button>
  )
}

/**
 * Меню действий игрока: передать управление, зритель, геймпад.
 * Открывается поверх всего окна (popover) и само выбирает, вниз или вверх: внутри карточки оно удлиняло бы страницу
 * и та прыгала бы при открытии и закрытии.
 */
function PlayerMenu({ p }: { p: PlayerView }) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  // Самый маленький номер геймпада среди игроков (первый — обычно геймпад самого хоста).
  const firstPad = useApp((s) => Math.min(99, ...(s.host?.players ?? []).map((x) => x.padSlot ?? 99)))
  useEffect(() => {
    const pop = menu.current
    if (!open || !pop) return
    pop.showPopover()
    // Фокус на первый пункт: меню доступно с клавиатуры.
    pop.querySelector<HTMLButtonElement>('.menu-item')?.focus({ preventScroll: true })
    const onDown = (e: MouseEvent): void => {
      if (!root.current?.contains(e.target as Node)) setOpen(false)
    }
    const onKey = (e: KeyboardEvent): void => {
      const items = [...(root.current?.querySelectorAll<HTMLButtonElement>('.menu-item') ?? [])]
      const i = items.indexOf(document.activeElement as HTMLButtonElement)
      if (e.key === 'Escape') {
        // Esc закрывает только это меню, а не меню хоста целиком.
        e.preventDefault()
        e.stopPropagation()
        setOpen(false)
        trigger.current?.focus()
      } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault()
        items[(i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus()
      } else if (e.key === 'Home' || e.key === 'End') {
        e.preventDefault()
        items[e.key === 'Home' ? 0 : items.length - 1]?.focus()
      }
    }
    const onFocusOut = (e: FocusEvent): void => {
      if (!root.current?.contains(e.relatedTarget as Node)) setOpen(false)
    }
    const el = root.current
    window.addEventListener('mousedown', onDown)
    window.addEventListener('keydown', onKey, true)
    el?.addEventListener('focusout', onFocusOut)
    return () => {
      window.removeEventListener('mousedown', onDown)
      window.removeEventListener('keydown', onKey, true)
      el?.removeEventListener('focusout', onFocusOut)
      if (pop.isConnected) pop.hidePopover()
    }
  }, [open])
  const spectator = !p.perms.keyboard && !p.perms.mouse && !p.perms.gamepad
  const playing = p.status === 'streaming'
  const toast = useApp.getState().toast
  const items: { icon: ReactNode; label: string; hint?: string; run: () => void; hidden?: boolean }[] = [
    {
      icon: <ArrowLeftRight size={15} />,
      label: t('host.passControl'),
      hint: t('host.passControlHint'),
      run: () => {
        void api().host.passControl(p.deviceId)
        toast({ tone: 'info', text: t('host.passControlDone', { name: p.nickname }) })
      }
    },
    {
      icon: <Tv size={15} />,
      label: spectator ? t('host.unspectate') : t('host.makeSpectator'),
      hint: spectator ? undefined : t('host.spectateHint'),
      run: () => void api().host.setSpectator(p.deviceId, !spectator)
    },
    {
      icon: <RefreshCcw size={15} />,
      label: t('host.resetGamepad'),
      hidden: !playing || !p.perms.gamepad,
      run: () => {
        void api().host.resetGamepad(p.deviceId)
        toast({ tone: 'info', text: t('host.resetGamepadDone', { name: p.nickname }) })
      }
    },
    {
      icon: <ListOrdered size={15} />,
      label: t('host.makePadFirst'),
      hint: t('host.makePadFirstHint'),
      hidden: !playing || !p.perms.gamepad || p.padSlot === undefined || p.padSlot <= firstPad,
      run: () => {
        void api().host.makePadFirst(p.deviceId)
        toast({ tone: 'info', text: t('host.makePadFirstDone', { name: p.nickname }) })
      }
    }
  ]
  return (
    <div className="player-menu" ref={root}>
      <button
        ref={trigger}
        className="btn icon-btn"
        onClick={() => setOpen(!open)}
        title={t('host.playerActions')}
        aria-label={t('host.playerActions')}
        aria-expanded={open}
        aria-haspopup="menu"
      >
        <MoreHorizontal size={18} />
      </button>
      <div ref={menu} popover="manual" className="menu-popover card" role="menu">
        {items
          .filter((i) => !i.hidden)
          .map((i) => (
            <button
              key={i.label}
              role="menuitem"
              className="menu-item"
              title={i.hint}
              onClick={() => {
                setOpen(false)
                i.run()
              }}
            >
              {i.icon}
              <span>{i.label}</span>
            </button>
          ))}
      </div>
    </div>
  )
}

export const PlayerCard = memo(function PlayerCard({ p, ref }: { p: PlayerView; ref?: Ref<HTMLDivElement> }) {
  const { t } = useTranslation()
  const toggle = (key: keyof InputPerms): void => void api().host.setPerms(p.deviceId, { [key]: !p.perms[key] })
  const tone = p.status === 'streaming' ? 'pill-success' : p.status === 'reconnecting' ? 'pill-warning' : p.status === 'pairing' || p.status === 'connecting' ? 'pill-accent' : ''
  const spectator = !p.perms.keyboard && !p.perms.mouse && !p.perms.gamepad
  return (
    <motion.div
      ref={ref}
      layout="position"
      className="card player"
      {...listItem}
    >
      <div className="player-head">
        <Avatar name={p.nickname} />
        <div style={{ flex: 1, minWidth: 0 }}>
          <div className="player-name">
            <span className="name-text">{p.nickname}</span>
            {p.trusted && <ShieldCheck size={14} className="trusted-icon" aria-label={t('host.trusted')} />}
          </div>
          <div className="player-status">
            <span className={`pill tag ${tone}`}>
              {(p.status === 'pairing' || p.status === 'connecting' || p.status === 'reconnecting') && <span className="spinner" style={{ width: 10, height: 10, borderWidth: 2 }} />}
              {p.status === 'streaming' && <span className="dot pulse" />}
              {t(`host.status.${p.status}`)}
            </span>
            {p.rttMs !== undefined && <RttBadge ms={p.rttMs} />}
          </div>
        </div>
        <PlayerMenu p={p} />
        <button className="btn btn-danger icon-btn" onClick={() => void api().host.kick(p.deviceId)} title={t('host.kick')} aria-label={t('host.kick')}>
          <UserMinus size={18} />
        </button>
      </div>
      {/* Метки — строкой на всю ширину карточки: в узкой колонке рядом с кнопками они вставали столбиком. */}
      <div className="player-tags">
        <>
          {p.padSlot !== undefined && (
            <span className="pill pill-accent tag" title={t('host.padSlotHint')}>
              <Gamepad2 size={11} />
              {t('host.padSlot', { n: p.padSlot })}
            </span>
          )}
          {spectator && (
            <span className="pill tag">
              <Tv size={11} />
              {t('host.spectator')}
            </span>
          )}
          {p.poorNetwork && p.status !== 'reconnecting' && (
            <span className="pill pill-warning tag" title={t('host.poorNetworkHint')}>
              <WifiOff size={11} />
              {t('host.poorNetwork')}
            </span>
          )}
          {p.muteChat && (
            <span className="pill tag" title={t('host.muteChatHint')}>
              <Headphones size={11} />
              {t('host.muteChat')}
            </span>
          )}
        </>
      </div>
      <Collapse open={!!p.inputRequest}>
        <div className="input-request">
          <Hand size={16} />
          <span style={{ flex: 1 }}>
            {t('host.asksFor', {
              what: (['keyboard', 'mouse', 'gamepad'] as const)
                .filter((k) => p.inputRequest?.[k])
                .map((k) => t(`host.${k}`).toLowerCase())
                .join(', ')
            })}
          </span>
          <Button size="sm" variant="danger" onClick={() => void api().host.respondInput(p.deviceId, false)}>
            {t('host.deny')}
          </Button>
          <Button size="sm" variant="success" onClick={() => void api().host.respondInput(p.deviceId, true)}>
            {t('host.give')}
          </Button>
        </div>
      </Collapse>
      <div className="perms">
        <PermToggle on={p.perms.keyboard} selfOff={p.selfOff.keyboard} icon={<Keyboard size={17} />} label={t('host.keyboard')} onClick={() => toggle('keyboard')} />
        <PermToggle on={p.perms.mouse} selfOff={p.selfOff.mouse} icon={<Mouse size={17} />} label={t('host.mouse')} onClick={() => toggle('mouse')} />
        <PermToggle on={p.perms.gamepad} selfOff={p.selfOff.gamepad} icon={<Gamepad2 size={17} />} label={t('host.gamepad')} onClick={() => toggle('gamepad')} />
      </div>
    </motion.div>
  )
}, (a, b) => a.ref === b.ref && sameJson(a.p, b.p))

/**
 * Звук хоста: Discord убран из трансляции, или игроки просят убрать, но это невозможно (и почему).
 */
function AudioBanner({ host }: { host: HostState }) {
  const { t } = useTranslation()
  const a = host.audio
  const asked = host.players.some((p) => p.muteChat)
  let tone: 'ok' | 'warn' | null = null
  let text = ''
  if (a.error && a.chatControl) {
    tone = 'warn'
    text = t('host.audioError', { error: a.error })
  } else if (a.chatControl && a.chatExcluded) {
    tone = 'ok'
    text = a.monitoring ? t('host.chatExcludedMonitor') : t('host.chatExcluded')
  } else if (asked && !a.chatControl && a.unavailable) {
    tone = 'warn'
    text = t(`host.chatUnavailable.${a.unavailable}`)
  }
  return (
    <Notice show={!!tone} info={tone === 'ok'} icon={<Headphones size={18} />}>
      {text}
    </Notice>
  )
}

/** Задержка до игрока: зелёная до 40 мс, жёлтая до 80 мс, дальше красная (вероятно, ретранслятор Radmin). */
export function RttBadge({ ms }: { ms: number }) {
  const { t } = useTranslation()
  const tone = ms <= 40 ? 'good' : ms <= 80 ? 'mid' : 'bad'
  return <span className={`rtt ${tone} faint`} style={{ fontSize: 'var(--fs-xs)' }}>{t('host.latency', { ms })}</span>
}

/** Установка ViGEmBus в одно нажатие (скрипт Apollo с правами администратора). */
function GamepadDriverButton() {
  const { t } = useTranslation()
  const toast = useApp((s) => s.toast)
  const [busy, setBusy] = useState(false)
  const install = async (): Promise<void> => {
    if (busy) return
    setBusy(true)
    try {
      const r = await api().host.installGamepad()
      if (r.ok) toast({ tone: 'success', text: t('host.driverInstalled') })
      else if (r.cancelled) toast({ tone: 'warning', text: t('errors.install_cancelled') })
      else toast({ tone: 'danger', text: t('host.driverFailed') }, 8000)
    } finally {
      setBusy(false)
    }
  }
  return (
    <Button size="sm" variant="primary" loading={busy} onClick={() => void install()}>
      {t('host.installDriver')}
    </Button>
  )
}
