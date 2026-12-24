import { ArrowRight, Cast, Radio, Settings as Gear, Users } from 'lucide-react'
import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { useApp } from '@/store/app'
import { Button, Collapse } from '@/components/ui'
import { UpdateBanner } from '@/components/Update'

/** Главное действие: вся карточка — кнопка, внизу крупно написано, что произойдёт. */
function BigAction({ icon, title, text, cta, onClick, tone }: { icon: ReactNode; title: string; text: string; cta: string; onClick: () => void; tone: 'violet' | 'cyan' }) {
  return (
    <button className={`big-action card tone-${tone}`} onClick={onClick}>
      <div className="big-action-glow" />
      <div className="big-action-icon">{icon}</div>
      <div className="big-action-title">{title}</div>
      <div className="big-action-text">{text}</div>
      <div className="big-action-cta">
        {cta}
        <ArrowRight size={20} />
      </div>
    </button>
  )
}

export function Home() {
  const { t } = useTranslation()
  const go = useApp((s) => s.go)
  // Только нужные поля: задержка и поток обновляются каждые несколько секунд и не должны перерисовывать главную.
  const hosting = useApp((s) => s.host?.phase === 'running')
  const playerCount = useApp((s) => s.host?.players.length ?? 0)
  const phase = useApp((s) => s.client.phase)
  const hostName = useApp((s) => s.client.host?.name ?? s.client.host?.address ?? '')
  const streaming = phase === 'streaming'
  const inSession = streaming || ['launching', 'pairing', 'waitingApproval', 'connecting'].includes(phase)

  return (
    <div className="page-inner home">
      <div className="page-header">
        <div>
          <h1 className="page-title">Streamly</h1>
          <div className="muted">{t('app.tagline')}</div>
        </div>
        <div className="spacer" />
        <Button size="lg" className="settings-btn" icon={<Gear size={20} />} onClick={() => go('settings')}>
          {t('common.settings')}
        </Button>
      </div>

      <UpdateBanner />

      <Collapse open={hosting || inSession}>
        <button className="banner card" onClick={() => go(hosting ? 'host' : 'connect')}>
          {hosting || streaming ? (
            <span className="pill pill-danger">
              <span className="dot pulse" />
              {t('host.live')}
            </span>
          ) : (
            <span className="pill pill-accent">
              <span className="spinner" style={{ width: 11, height: 11, borderWidth: 2 }} />
            </span>
          )}
          <span className="banner-text">
            {hosting
              ? t('home.hostRunning', { count: playerCount })
              : streaming
                ? t('home.streaming', { name: hostName })
                : t('home.connectingTo', { name: hostName })}
          </span>
          <span className="spacer" />
          <span className="btn btn-primary btn-sm">
            {t('home.open')} <ArrowRight size={15} />
          </span>
        </button>
      </Collapse>

      <div className="big-actions">
        <BigAction tone="violet" icon={hosting ? <Radio size={30} /> : <Cast size={30} />} title={t('home.hostTitle')} text={t('home.hostText')} cta={hosting ? t('home.open') : t('home.hostCta')} onClick={() => go('host')} />
        <BigAction tone="cyan" icon={<Users size={30} />} title={t('home.connectTitle')} text={t('home.connectText')} cta={inSession ? t('home.open') : t('home.connectCta')} onClick={() => go('connect')} />
      </div>

      <div className="how" aria-label={t('home.howTitle')}>
        {[t('home.how1'), t('home.how2'), t('home.how3')].map((text, i) => (
          <div key={i} className="how-step card">
            <span className="how-num">{i + 1}</span>
            {text}
          </div>
        ))}
      </div>
    </div>
  )
}
