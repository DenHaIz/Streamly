import { ArrowRight, Monitor, Moon, Sun } from 'lucide-react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { Lang, ThemePref } from '@shared/types'
import { useApp } from '@/store/app'
import { Button, Segmented } from '@/components/ui'
import { netLabel, RadminHelp } from '@/components/RadminBadge'
import { PixelLogo } from '@/components/PixelLogo'

export function Onboarding() {
  const { t } = useTranslation()
  const settings = useApp((s) => s.settings)!
  const net = useApp((s) => s.net)
  const update = useApp((s) => s.updateSettings)
  const go = useApp((s) => s.go)
  const [nick, setNick] = useState(settings.nickname)
  const [busy, setBusy] = useState(false)

  const finish = async (): Promise<void> => {
    if (busy) return
    setBusy(true)
    try {
      await update({ nickname: nick.trim(), onboarded: true })
      go('home')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="page-inner onboarding">
      <div className="onboarding-grid">
        <div className="onboarding-hero">
          <div className="hero-logo">
            <PixelLogo size={56} />
          </div>
          <h1 className="hero-title">{t('onboarding.welcome')}</h1>
          <p className="muted hero-sub">{t('onboarding.subtitle')}</p>
        </div>

        <div className="card card-pad onboarding-form">
          <div className="onboarding-row">
            <div className="field">
              <span className="field-label">{t('onboarding.language')}</span>
              <Segmented<Lang>
                value={settings.language}
                onChange={(v) => void update({ language: v })}
                options={[
                  { value: 'ru', label: 'Русский' },
                  { value: 'en', label: 'English' }
                ]}
              />
          </div>
          <div className="field">
            <span className="field-label">{t('onboarding.theme')}</span>
            <Segmented<ThemePref>
              value={settings.theme}
              onChange={(v) => void update({ theme: v })}
              options={[
                { value: 'system', label: <><Monitor size={14} />{t('settings.themes.system')}</> },
                { value: 'light', label: <><Sun size={14} />{t('settings.themes.light')}</> },
                { value: 'dark', label: <><Moon size={14} />{t('settings.themes.dark')}</> }
              ]}
            />
          </div>
          </div>
          <label className="field">
            <span className="field-label">{t('onboarding.nickname')}</span>
            <input className="input" value={nick} maxLength={24} onChange={(e) => setNick(e.target.value)} />
            <span className="field-hint">{t('onboarding.nicknameHint')}</span>
          </label>
        </div>

        <div className="card card-pad">
          <div className="section-title">{t('onboarding.network')}</div>
          {net.links.length > 0 ? (
            <div className="pill pill-success" style={{ height: 34, padding: '0 14px' }}>
              <span className="dot pulse" />
              {netLabel(net, t)}
            </div>
          ) : (
            <RadminHelp compact />
          )}
        </div>

        <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
          <Button variant="primary" size="lg" disabled={!nick.trim()} loading={busy} onClick={() => void finish()}>
            {t('onboarding.start')}
            <ArrowRight size={18} />
          </Button>
        </div>
      </div>
    </div>
  )
}
