import { Check, Download, Network, RefreshCw } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import type { NetStatus, VpnKind } from '@shared/types'
import { useApp } from '@/store/app'
import { api } from '@/lib/bridge'
import { Button, Modal } from './ui'

export const RADMIN_URL = 'https://www.radmin-vpn.com/'
export const ZEROTIER_URL = 'https://www.zerotier.com/download/'
export const NETBIRD_URL = 'https://netbird.io/download'

type T = ReturnType<typeof useTranslation>['t']

/** Подпись сети: «Radmin VPN · 26.x», «NetBird · 100.x», несколько — «Radmin VPN · 26.x + NetBird». */
export function netLabel(net: NetStatus, t: T): string {
  const order: VpnKind[] = ['radmin', 'netbird', 'tailscale', 'zerotier', 'other']
  const kinds = order.filter((k) => net.links.some((l) => l.kind === k))
  if (kinds.length) {
    const first = net.links.find((l) => l.kind === kinds[0])!
    const rest = kinds.slice(1).map((k) => t(`settings.netNames.${k}`))
    const head = `${kinds[0] === 'other' ? first.adapterName : t(`settings.netNames.${kinds[0]}`)} · ${first.ip}`
    return rest.length ? `${head} + ${rest.join(' + ')}` : head
  }
  const installed = (['radmin', 'netbird', 'tailscale', 'zerotier'] as const).find((k) => net[k].installed && !net[k].disabled)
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
      <button className={`pill ${tone} net-badge no-drag`} onClick={() => setOpen(true)}>
        <span className={`dot ${online ? 'pulse' : ''}`} />
        {text}
      </button>
      <Modal open={open} onClose={() => setOpen(false)}>
        <RadminHelp onDone={() => setOpen(false)} />
      </Modal>
    </>
  )
}

/** Способ попасть в общую сеть: что сделать и кнопка «Скачать» (если программа ещё не стоит). */
function NetWay({ title, best, installed, download, onDownload, children }: { title: string; best?: boolean; installed: boolean; download: string; onDownload: () => void; children: ReactNode }) {
  const { t } = useTranslation()
  return (
    <div className={`net-alt ${best ? 'best' : ''}`}>
      <div className="net-alt-head">
        <span className="net-alt-title">{title}</span>
        {best && <span className="pill pill-accent tag">{t('radmin.best')}</span>}
        <span className="spacer" />
        {installed ? (
          <span className="pill pill-success tag">
            <Check size={13} />
            {t('radmin.installed')}
          </span>
        ) : (
          <Button size="sm" variant={best ? 'primary' : 'default'} icon={<Download size={15} />} onClick={onDownload} aria-label={download}>
            {t('radmin.get')}
          </Button>
        )}
      </div>
      <div className="muted net-alt-text">{children}</div>
    </div>
  )
}

/** Короткая инструкция: Radmin VPN (основная), NetBird и ZeroTier, у каждой — своя кнопка «Скачать». */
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
  const online = net.links.length > 0
  return (
    <div className="net-help">
      {!compact && (
        <div className="net-help-head">
          <div className={`net-help-icon ${online ? 'ok' : ''}`}>
            <Network size={20} />
          </div>
          <h3 className="modal-title">{t(online ? 'radmin.onlineTitle' : 'radmin.helpTitle')}</h3>
          {online && <span className="pill pill-success">{netLabel(net, t)}</span>}
        </div>
      )}
      <p className="muted net-help-text">{t(online ? 'radmin.onlineText' : 'radmin.helpText')}</p>
      <NetWay best title="Radmin VPN" installed={net.radmin.installed} download={t('radmin.download')} onDownload={() => void api().openExternal(RADMIN_URL)}>
        {t('radmin.text')}
      </NetWay>
      <NetWay title="NetBird" installed={net.netbird.installed} download={t('netBadge.nbDownload')} onDownload={() => void api().openExternal(NETBIRD_URL)}>
        {t('netBadge.nbText')}
      </NetWay>
      <NetWay title="ZeroTier" installed={net.zerotier.installed} download={t('zerotier.download')} onDownload={() => void api().openExternal(ZEROTIER_URL)}>
        {t('zerotier.text')}
      </NetWay>
      <Button className="wide" icon={online ? <Check size={16} /> : <RefreshCw size={16} />} loading={checking} onClick={() => void recheck()}>
        {t('radmin.recheck')}
      </Button>
    </div>
  )
}
