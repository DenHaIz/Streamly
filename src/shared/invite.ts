import type { HostState, Lang, VpnKind } from './types'

/** Как называется сеть в сообщении для друга. */
const NET_NAMES: Record<VpnKind, string> = { radmin: 'Radmin VPN', netbird: 'NetBird', tailscale: 'Tailscale', zerotier: 'ZeroTier', other: 'VPN' }

export interface InviteParams {
  name: string
  address: string
  link: string
  /** Сеть основного адреса. */
  net: string
  /** Адреса хоста в остальных сетях. */
  others: { net: string; address: string }[]
}

/** Сообщение-приглашение для Discord: одинаковое из окна хоста и из меню в трее. */
export function inviteMessage(lang: Lang, p: InviteParams): string {
  return lang === 'ru'
    ? [
        'Заходи ко мне в Streamly!',
        p.link,
        'Скопируй это сообщение и открой Streamly — он сам предложит подключиться (ссылка действует 12 часов).',
        `Нет ссылки? ${p.net}: наша общая сеть → Streamly → «Подключиться» → «${p.name}» или адрес ${p.address}.`,
        ...p.others.map((o) => `Через ${o.net} — адрес ${o.address}.`),
        'Нет Streamly: https://github.com/DenHaIz/Streamly/releases/latest'
      ].join('\n')
    : [
        'Join me in Streamly!',
        p.link,
        'Copy this message and open Streamly — it will offer to connect (the link works for 12 hours).',
        `No link? ${p.net}: our shared network → Streamly → "Connect" → "${p.name}" or address ${p.address}.`,
        ...p.others.map((o) => `Over ${o.net} — address ${o.address}.`),
        'No Streamly yet: https://github.com/DenHaIz/Streamly/releases/latest'
      ].join('\n')
}

/** Параметры приглашения из состояния хоста. */
export function inviteParams(host: Pick<HostState, 'address' | 'addresses' | 'hostName'>, link: string): InviteParams {
  const all = host.addresses ?? []
  const main = all.find((a) => a.ip === host.address)
  return {
    name: host.hostName,
    address: host.address ?? '',
    link,
    net: NET_NAMES[main?.kind ?? 'radmin'],
    others: all.filter((a) => a.ip !== host.address).map((a) => ({ net: NET_NAMES[a.kind], address: a.ip }))
  }
}
