import { ArrowDownToLine, ChevronDown, RefreshCw, RotateCcw, Sparkles } from 'lucide-react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { UpdateState } from '@shared/types'
import { useApp } from '@/store/app'
import { api } from '@/lib/bridge'
import { Button, Collapse } from '@/components/ui'

/** Идёт хостинг или трансляция: установка обновления их прервёт. */
function useBusy(): boolean {
  return useApp((s) => s.host?.phase === 'running' || ['connecting', 'waitingApproval', 'pairing', 'launching', 'streaming'].includes(s.client.phase))
}

function mb(bytes?: number): string {
  return bytes ? (bytes / 1e6).toFixed(1) : '0'
}

/** Кнопки и прогресс для найденного обновления (баннер на главной и раздел «О программе»). */
function UpdateActions({ u }: { u: UpdateState }) {
  const { t } = useTranslation()
  const busy = useBusy()
  if (u.status === 'downloading') {
    return (
      <div className="update-progress" role="progressbar" aria-valuenow={u.percent ?? 0} aria-valuemin={0} aria-valuemax={100} aria-label={t('update.downloading')}>
        <div className="update-progress-bar">
          <div className="update-progress-fill" style={{ transform: `scaleX(${(u.percent ?? 0) / 100})` }} />
        </div>
        <span className="faint">
          {t('update.downloadingPct', { pct: u.percent ?? 0 })}
          {u.bytesPerSecond ? ` · ${t('update.speed', { mb: mb(u.bytesPerSecond) })}` : ''}
        </span>
      </div>
    )
  }
  if (u.status === 'ready') {
    return (
      <div className="update-actions">
        <Button variant="primary" icon={<RotateCcw size={16} />} loading={u.installing} disabled={u.installing} onClick={() => void api().update.install()}>
          {u.installing ? t('update.installing') : t('update.install')}
        </Button>
        <span className={`faint ${busy ? 'warn-text' : ''}`}>{busy ? t('update.busyWarn') : t('update.onQuit')}</span>
      </div>
    )
  }
  return (
    <div className="update-actions">
      <Button variant="primary" icon={<ArrowDownToLine size={16} />} onClick={() => void api().update.download()}>
        {u.status === 'error' ? t('common.retry') : t('update.download')}
      </Button>
      {u.status === 'error' && <span className="faint warn-text">{t(`update.errors.${u.error ?? 'other'}`)}</span>}
    </div>
  )
}

function Notes({ notes }: { notes?: string }) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  if (!notes) return null
  return (
    <>
      <button className="link-btn" onClick={() => setOpen(!open)} aria-expanded={open}>
        {t('update.whatsNew')}
        <ChevronDown size={14} className="chevron" />
      </button>
      <Collapse open={open}>
        <div className="update-notes">{notes}</div>
      </Collapse>
    </>
  )
}

/** Баннер на главной: новая версия найдена (не пропущена и не отложена). */
export function UpdateBanner() {
  const { t } = useTranslation()
  const u = useApp((s) => s.update)
  const skipped = useApp((s) => s.settings?.updates.skipped)
  const dismissed = useApp((s) => s.updateDismissed)
  const dismiss = useApp((s) => s.dismissUpdate)
  const show =
    !!u?.version &&
    (u.status === 'downloading' || u.status === 'ready' || ((u.status === 'available' || u.status === 'error') && !dismissed && u.version !== skipped))
  return (
    <Collapse open={show}>
      {u && (
        <div className="update-banner card">
          <div className="update-banner-inner">
            <span className="update-icon">
              <Sparkles size={18} />
            </span>
            <div className="update-text">
              <div style={{ fontWeight: 650 }}>{u.status === 'ready' ? t('update.readyTitle', { version: u.version }) : t('update.availableTitle', { version: u.version })}</div>
              <div className="faint">{t('update.optional')}</div>
              <Notes notes={u.notes} />
            </div>
            <div className="update-side">
              <UpdateActions u={u} />
              {(u.status === 'available' || u.status === 'error') && (
                <div className="update-later">
                  <Button size="sm" variant="ghost" onClick={() => void api().update.skip(u.version!)}>
                    {t('update.skip')}
                  </Button>
                  <Button size="sm" onClick={dismiss}>
                    {t('update.later')}
                  </Button>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </Collapse>
  )
}

/** Раздел «Обновления» в настройках. */
export function UpdatePanel() {
  const { t, i18n } = useTranslation()
  const u = useApp((s) => s.update)
  if (!u) return null
  const checking = u.status === 'checking'
  const found = !!u.version && (u.status === 'available' || u.status === 'downloading' || u.status === 'ready' || (u.status === 'error' && !!u.version))
  const fmt = new Intl.DateTimeFormat(i18n.language, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
  const line =
    u.status === 'unsupported'
      ? t('update.unsupported')
      : checking
        ? t('update.checking')
        : found
          ? u.status === 'ready'
            ? t('update.readyTitle', { version: u.version })
            : t('update.availableTitle', { version: u.version })
          : u.status === 'error'
            ? t(`update.errors.${u.error ?? 'other'}`)
            : u.status === 'latest'
              ? t('update.latest')
              : t('update.notChecked')
  return (
    <div className="update-panel">
      <div className="row">
        <div className="row-text">
          <div className="row-title">{line}</div>
          {u.checkedAt && !checking && <div className="row-hint">{t('update.checkedAt', { date: fmt.format(u.checkedAt) })}</div>}
        </div>
        <Button icon={<RefreshCw size={16} className={checking ? 'spin' : ''} />} disabled={checking || u.status === 'unsupported' || u.status === 'downloading'} onClick={() => void api().update.check()}>
          {t('update.check')}
        </Button>
      </div>
      <Collapse open={found}>
        <div className="update-found">
          <Notes notes={u.notes} />
          <UpdateActions u={u} />
        </div>
      </Collapse>
    </div>
  )
}
