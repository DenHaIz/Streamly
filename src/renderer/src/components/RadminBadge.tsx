import { AnimatePresence, motion } from 'framer-motion'
import { Check, Download, Network, RefreshCw } from 'lucide-react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { NetStatus, VpnKind } from '@shared/types'
import { useApp } from '@/store/app'
import { api } from '@/lib/bridge'
import { Button, Modal, spring } from './ui'

export const RADMIN_URL = 'https://www.radmin-vpn.com/'
export const ZEROTIER_URL = 'https://www.zerotier.com/download/'
export const NETBIRD_URL = 'https://netbird.io/download'

type T = ReturnType<typeof useTranslation>['t']

/** Подпись сети: «NetBird · 100.x», «Radmin VPN · 26.x», несколько — «NetBird · 100.x + Radmin VPN». */
export function netLabel(net: NetStatus, t: T): string {
  const order: VpnKind[] = ['netbird', 'radmin', 'tailscale', 'zerotier', 'other']
  const kinds = order.filter((k) => net.links.some((l) => l.kind === k))
  if (kinds.length) {
    const first = net.links.find((l) => l.kind === kinds[0])!
    const rest = kinds.slice(1).map((k) => t(`settings.netNames.${k}`))
    const head = `${kinds[0] === 'other' ? first.adapterName : t(`settings.netNames.${kinds[0]}`)} · ${first.ip}`
    return rest.length ? `${head} + ${rest.join(' + ')}` : head
  }
  const installed = (['netbird', 'radmin', 'tailscale', 'zerotier'] as const).find((k) => net[k].installed && !net[k].disabled)
  if (installed) return t('netBadge.off', { name: t(`settings.netNames.${installed}`) })
  return t('netBadge.missing')
}

export function RadminBadge() {
  const { t } = useTranslation()
  const net = useApp((s) => s.net)
  const [open, setOpen] = useState(false)
  const online = net.links.length > 0
  const tone = online ? 'pill-success' : net.radmin.installed || net.zerotier.installed || net.netbird.installed || net.tailscale.installed ? 'pill-warning' : 'pill-danger'
  const text = netLabel(net, t)
  return (
    <>
      <motion.button
        className={`pill ${tone} no-drag`}
        style={{ cursor: 'pointer' }}
        onClick={() => setOpen(true)}
        whileHover={{ scale: 1.04 }}
        whileTap={{ scale: 0.96 }}
        transition={spring}
      >
        <span className={`dot ${online ? 'pulse' : ''}`} />
        <AnimatePresence mode="wait" initial={false}>
          <motion.span key={text} initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -6 }} transition={{ duration: 0.18 }}>
            {text}
          </motion.span>
        </AnimatePresence>
      </motion.button>
      <Modal open={open} onClose={() => setOpen(false)}>
        <RadminHelp onDone={() => setOpen(false)} />
      </Modal>
    </>
  )
}

/** Короткая инструкция: Radmin VPN (основная сеть) и ZeroTier (запасная), кнопки «Скачать» и «Проверить снова». */
export function RadminHelp({ onDone, compact }: { onDone?: () => void; compact?: boolean }) {
  const { t } = useTranslation()
  const net = useApp((s) => s.net)
  const [checking, setChecking] = useState(false)
  const recheck = async (): Promise<void> => {
    setChecking(true)
    try {
      const n = await api().scanNet()
      useApp.setState({ net: n })
      if (n.links.length > 0) onDone?.()
    } finally {
      setTimeout(() => setChecking(false), 400)
    }
  }
  const steps = [t('radmin.step1'), t('radmin.step2'), t('radmin.step3')]
  const online = net.links.length > 0
  return (
    <div>
      {!compact && (
        <div style={{ display: 'flex', gap: 12, alignItems: 'center', marginBottom: 12 }}>
          <div className="toast-icon" style={{ width: 40, height: 40, flexBasis: 40, background: 'var(--accent-soft)', color: 'var(--accent-text)', borderRadius: 12 }}>
            <Network size={20} />
          </div>
          <h3 style={{ margin: 0, fontSize: 18 }}>{t('radmin.helpTitle')}</h3>
        </div>
      )}
      {online && (
        <p style={{ marginTop: 0 }}>
          <span className="pill pill-success">{netLabel(net, t)}</span>
        </p>
      )}
      <p className="muted" style={{ marginTop: 0 }}>
        {t('radmin.helpText')}
      </p>
      <ol style={{ paddingLeft: 0, listStyle: 'none', display: 'grid', gap: 10, margin: '16px 0 16px' }}>
        {steps.map((s, i) => (
          <motion.li
            key={i}
            initial={{ opacity: 0, x: -10 }}
            animate={{ opacity: 1, x: 0 }}
            transition={{ delay: 0.08 * i + 0.1, ...spring }}
            style={{ display: 'flex', gap: 10, alignItems: 'flex-start' }}
          >
            <span className="pill pill-accent" style={{ height: 22, minWidth: 22, padding: 0, justifyContent: 'center' }}>
              {i + 1}
            </span>
            <span>{s}</span>
          </motion.li>
        ))}
      </ol>
      <div className="net-alt">
        <div className="net-alt-title">{t('netBadge.nbTitle')}</div>
        <div className="muted net-alt-text">{t('netBadge.nbText')}</div>
      </div>
      <div className="net-alt">
        <div className="net-alt-title">{t('zerotier.title')}</div>
        <div className="muted net-alt-text">{t('zerotier.text')}</div>
      </div>
      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
        {!net.radmin.installed && (
          <Button variant="primary" icon={<Download size={16} />} onClick={() => void api().openExternal(RADMIN_URL)}>
            {t('radmin.download')}
          </Button>
        )}
        {!net.netbird.installed && (
          <Button icon={<Download size={16} />} onClick={() => void api().openExternal(NETBIRD_URL)}>
            {t('netBadge.nbDownload')}
          </Button>
        )}
        {!net.zerotier.installed && (
          <Button icon={<Download size={16} />} onClick={() => void api().openExternal(ZEROTIER_URL)}>
            {t('zerotier.download')}
          </Button>
        )}
        <Button icon={online ? <Check size={16} /> : <RefreshCw size={16} className={checking ? 'spin' : ''} />} loading={checking} onClick={() => void recheck()}>
          {t('radmin.recheck')}
        </Button>
      </div>
    </div>
  )
}
