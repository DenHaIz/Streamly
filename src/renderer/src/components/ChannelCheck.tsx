import { AnimatePresence, motion } from 'framer-motion'
import { Activity, CheckCircle2, Globe, Info, Router, RotateCcw, Server, Timer, TriangleAlert, Wifi, Wrench } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { ChannelFinding, ChannelReport, ChannelVerdict, PingStats } from '@shared/types'
import { api } from '@/lib/bridge'
import { Button, Modal } from '@/components/ui'

/** Длительность проверки в основном процессе (80 пингов по 250 мс; долгая — 480). */
const CHECK_SECONDS = 20
const LONG_SECONDS = 120

const TONE: Record<ChannelVerdict, 'success' | 'warning' | 'danger'> = {
  ok: 'success',
  wifi: 'warning',
  home: 'warning',
  line: 'warning',
  route: 'warning',
  relay: 'warning',
  far: 'warning',
  host_down: 'danger',
  no_internet: 'danger'
}

/** Окно «Проверки канала»: 20 с пингов до хоста и до интернета одновременно и вывод, где проблема. */
export function ChannelCheckModal({ open, address, onClose }: { open: boolean; address?: string; onClose: () => void }) {
  const { t } = useTranslation()
  const [report, setReport] = useState<ChannelReport | null>(null)
  const [left, setLeft] = useState(0)
  const [seconds, setSeconds] = useState(CHECK_SECONDS)
  /** Проверка не выполнилась (это не вывод о канале). */
  const [failed, setFailed] = useState(false)
  const run = useRef(0)
  const tick = useRef<number | undefined>(undefined)

  const start = useCallback(
    (long = false) => {
      const id = ++run.current
      const total = long ? LONG_SECONDS : CHECK_SECONDS
      setReport(null)
      setFailed(false)
      setSeconds(total)
      setLeft(total)
      const began = Date.now()
      window.clearInterval(tick.current)
      tick.current = window.setInterval(() => setLeft(Math.max(0, total - Math.floor((Date.now() - began) / 1000))), 500)
      void api()
        .client.channelCheck(address, long)
        .then((r) => id === run.current && setReport(r))
        .catch(() => id === run.current && setFailed(true))
        .finally(() => id === run.current && window.clearInterval(tick.current))
    },
    [address]
  )

  useEffect(() => {
    if (!open) return
    start()
    return () => {
      // Закрыли во время проверки: её результат больше не нужен.
      run.current++
      window.clearInterval(tick.current)
    }
  }, [open, start])

  const running = !report && !failed
  const [title, text] = report ? (t(`channel.verdicts.${report.verdict}`, { returnObjects: true }) as [string, string]) : ['', '']
  const tone = report ? TONE[report.verdict] : 'accent'
  const names = (list: string[]): string => list.map((k) => t(`settings.netNames.${k}`)).join(', ')

  return (
    <Modal open={open} onClose={onClose}>
      <div className="channel">
        <h3 className="modal-title">{t('channel.title')}</h3>
        {address && <div className="modal-sub">{address}</div>}

        <AnimatePresence mode="wait" initial={false}>
          {running ? (
            <motion.div key="run" className="channel-verdict accent" initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -6 }}>
              <span className="spinner" style={{ width: 18, height: 18, borderWidth: 2 }} />
              <div>
                <div className="channel-verdict-title">{t('channel.running', { target: address ?? t('channel.internet'), left })}</div>
                <div className="progress">
                  <motion.div className="progress-bar" initial={{ width: '0%' }} animate={{ width: '100%' }} transition={{ duration: seconds, ease: 'linear' }} />
                </div>
              </div>
            </motion.div>
          ) : !report ? (
            <motion.div key="failed" className="channel-verdict warning" initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -6 }}>
              <TriangleAlert size={22} />
              <div>
                <div className="channel-verdict-title">{t('channel.failed')}</div>
                <div className="channel-verdict-text">{t('channel.failedText')}</div>
              </div>
            </motion.div>
          ) : (
            <motion.div key="done" className={`channel-verdict ${tone}`} initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -6 }}>
              {tone === 'success' ? <CheckCircle2 size={22} /> : <TriangleAlert size={22} />}
              <div>
                <div className="channel-verdict-title">{title}</div>
                <div className="channel-verdict-text">{text}</div>
                {report.alternatives.length > 0 && report.verdict !== 'ok' && <div className="channel-verdict-text">{t('channel.alt', { list: names(report.alternatives) })}</div>}
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        {report && (
          <div className="channel-grid">
            {address && <StatsCard icon={<Server size={16} />} title={t('channel.host')} s={report.host} />}
            {report.gateway && <StatsCard icon={<Router size={16} />} title={t('channel.router')} s={report.gateway} />}
            <StatsCard icon={<Globe size={16} />} title={t('channel.net')} s={report.internet} />
          </div>
        )}

        {report && !!report.findings?.length && (
          <div className="channel-findings">
            {report.findings.map((f) => (
              <FindingRow key={f.id} f={f} />
            ))}
          </div>
        )}

        {report && (
          <div className="channel-tags">
            <span className="pill">
              <Wifi size={14} />
              {report.wifi ? (report.signal !== undefined ? t('channel.wifiSignal', { value: report.signal }) : t('channel.wifi')) : t('channel.cable')}
            </span>
            {report.kind && (
              <span className="pill">
                <Activity size={14} />
                {t('channel.via', { name: t(`settings.netNames.${report.kind}`) })}
              </span>
            )}
            {report.direct !== undefined && <span className={`pill ${report.direct ? 'pill-success' : 'pill-warning'}`}>{report.direct ? t('channel.direct') : t('channel.relayed')}</span>}
          </div>
        )}

        <div className="modal-actions">
          <Button variant="ghost" icon={<RotateCcw size={16} />} disabled={running} onClick={() => start(false)}>
            {t('channel.again')}
          </Button>
          {report?.wifi && !report.long && (
            <Button variant="ghost" icon={<Timer size={16} />} title={t('channel.longTip')} onClick={() => start(true)}>
              {t('channel.long')}
            </Button>
          )}
          <div className="spacer" />
          <Button variant="primary" onClick={onClose}>
            {t('channel.close')}
          </Button>
        </div>
      </div>
    </Modal>
  )
}

/** Строка «что ещё нашлось»: перехватчики трафика, VPN, энергосбережение, обрывы; у некоторых — кнопка исправления. */
function FindingRow({ f }: { f: ChannelFinding }) {
  const { t } = useTranslation()
  const [fix, setFix] = useState<'idle' | 'busy' | 'done' | 'failed'>('idle')
  const warn = f.id !== 'dpi' && f.id !== 'booster'
  const apply = (): void => {
    setFix('busy')
    void api()
      .client.fixWifiPower()
      .then((ok) => setFix(ok ? 'done' : 'failed'))
      .catch(() => setFix('failed'))
  }
  return (
    <div className={`channel-finding ${warn ? 'warn' : ''}`}>
      {warn ? <TriangleAlert size={16} /> : <Info size={16} />}
      <div className="channel-finding-text">
        <div className="channel-finding-title">{t(`channel.findings.${f.id}.title`, { value: f.value })}</div>
        <div className="channel-finding-sub">{fix === 'done' ? t('channel.fixed') : fix === 'failed' ? t('channel.fixFailed') : t(`channel.findings.${f.id}.text`, { value: f.value })}</div>
      </div>
      {f.fix && fix !== 'done' && (
        <Button size="sm" variant="ghost" icon={<Wrench size={14} />} disabled={fix === 'busy'} onClick={apply}>
          {t('channel.fix')}
        </Button>
      )}
    </div>
  )
}

function StatsCard({ icon, title, s }: { icon: React.ReactNode; title: string; s?: PingStats }) {
  const { t } = useTranslation()
  const ms = (v: number): string => t('channel.ms', { value: Math.round(v) })
  const loss = s && s.sent ? Math.round((s.lost / s.sent) * 100) : 100
  return (
    <div className="channel-card">
      <div className="channel-card-title">
        {icon}
        {title}
      </div>
      {s && s.lost < s.sent ? (
        <dl className="channel-stats">
          <dt>{t('channel.median')}</dt>
          <dd>{ms(s.medianMs)}</dd>
          <dt>{t('channel.p95')}</dt>
          <dd>{ms(s.p95Ms)}</dd>
          <dt>{t('channel.max')}</dt>
          <dd className={s.maxMs - s.medianMs > 150 ? 'bad' : ''}>{ms(s.maxMs)}</dd>
          <dt>{t('channel.loss')}</dt>
          <dd className={loss >= 5 ? 'bad' : ''}>{loss}%</dd>
          <dt>{t('channel.spikes')}</dt>
          <dd className={s.spikes >= 2 ? 'bad' : ''}>{s.spikes}</dd>
        </dl>
      ) : (
        <div className="channel-none">—</div>
      )}
    </div>
  )
}
