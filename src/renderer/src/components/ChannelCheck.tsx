import { AnimatePresence, motion } from 'framer-motion'
import { Activity, CheckCircle2, Globe, RotateCcw, Server, TriangleAlert, Wifi } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { ChannelReport, ChannelVerdict, PingStats } from '@shared/types'
import { api } from '@/lib/bridge'
import { Button, Modal } from '@/components/ui'

/** Длительность проверки в основном процессе (80 пингов по 250 мс). */
const CHECK_SECONDS = 20

const TONE: Record<ChannelVerdict, 'success' | 'warning' | 'danger'> = {
  ok: 'success',
  wifi: 'warning',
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
  const run = useRef(0)

  const start = useCallback(() => {
    const id = ++run.current
    setReport(null)
    setLeft(CHECK_SECONDS)
    const began = Date.now()
    const tick = window.setInterval(() => setLeft(Math.max(0, CHECK_SECONDS - Math.floor((Date.now() - began) / 1000))), 500)
    void api()
      .client.channelCheck(address)
      .then((r) => id === run.current && setReport(r))
      .catch(() => id === run.current && setReport({ wifi: false, verdict: 'no_internet', alternatives: [], at: Date.now() }))
      .finally(() => window.clearInterval(tick))
  }, [address])

  useEffect(() => {
    if (open) start()
    // Закрыли во время проверки: её результат больше не нужен.
    else run.current++
  }, [open, start])

  const running = !report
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
                  <motion.div className="progress-bar" initial={{ width: '0%' }} animate={{ width: '100%' }} transition={{ duration: CHECK_SECONDS, ease: 'linear' }} />
                </div>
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
            <StatsCard icon={<Globe size={16} />} title={t('channel.net')} s={report.internet} />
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
          <Button variant="ghost" icon={<RotateCcw size={16} />} disabled={running} onClick={start}>
            {t('channel.again')}
          </Button>
          <div className="spacer" />
          <Button variant="primary" onClick={onClose}>
            {t('channel.close')}
          </Button>
        </div>
      </div>
    </Modal>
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
