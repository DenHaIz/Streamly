import { StrictMode, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import './styles/theme.css'
import './styles/screens.css'
import './styles/overlay.css'
import './styles/press.css'
import { App } from './App'
import { Overlay } from './screens/Overlay'
import { HostMenu, HostNotify } from './screens/HostOverlays'
import { initI18n } from './i18n'
import { useApp } from './store/app'
import { api } from './lib/bridge'
import { Boundary } from './components/ErrorBoundary'
import { useTranslation } from 'react-i18next'

/** Главное окно упало при отрисовке: вместо пустого экрана — кнопка перезагрузки (хостинг и трансляция продолжаются). */
function Crashed() {
  const { t } = useTranslation()
  return (
    <div className="crashed">
      <h2>{t('errors.uiCrash')}</h2>
      <p className="muted">{t('errors.uiCrashText')}</p>
      <button className="btn btn-primary" onClick={() => location.reload()}>
        {t('errors.uiReload')}
      </button>
    </div>
  )
}

/** Окно поверх игры: после ошибки закрывается, при следующем открытии собирается заново. */
function TopWindow({ watch, onFail, children }: { watch: () => unknown; onFail?: () => void; children: ReactNode }) {
  return (
    <Boundary onFail={onFail} resetKey={watch()}>
      {children}
    </Boundary>
  )
}
const useOverlayOpen = (): boolean => useApp((s) => s.overlay.open)
const useHostMenuOpen = (): boolean => useApp((s) => s.hostMenuOpen)
const useAsking = (): string => useApp((s) => [...(s.host?.requests ?? []).map((r) => r.id), ...(s.host?.players ?? []).filter((p) => p.inputRequest).map((p) => p.deviceId)].join())

/** Ошибки интерфейса — в журнал Streamly (для разбора по архиву журнала). */
function reportErrors(): void {
  const send = (text: string): void => void api().logError(`${location.hash || '#main'} ${text}`).catch(() => undefined)
  window.addEventListener('error', (e) => {
    // Безобидное предупреждение браузера о ResizeObserver — не ошибка Streamly.
    if (/ResizeObserver loop/.test(e.message)) return
    send(`${e.message} at ${e.filename}:${e.lineno}:${e.colno}${e.error?.stack ? `\n${e.error.stack}` : ''}`)
  })
  window.addEventListener('unhandledrejection', (e) => send(`unhandled rejection: ${e.reason instanceof Error ? (e.reason.stack ?? e.reason.message) : String(e.reason)}`))
}

async function boot(): Promise<void> {
  // В обычном браузере (npm run dev:web) нет Electron: подключаем фейковый API.
  if (!window.streamly && import.meta.env.DEV) await import('./dev/mockBridge')
  if (!window.streamly) {
    document.getElementById('root')!.textContent = 'Streamly: интерфейс не загрузился, переустановите Streamly. / The interface did not load, please reinstall Streamly.'
    return
  }
  reportErrors()
  // Окна поверх игры — то же приложение в прозрачном окне: меню игрока (Alt+Q), меню хоста и плашка запросов.
  const views: Record<string, (() => ReactNode) | undefined> = {
    '#overlay': () => (
      <TopWindow watch={useOverlayOpen} onFail={() => void api().overlay.close()}>
        <Overlay />
      </TopWindow>
    ),
    '#hostmenu': () => (
      <TopWindow watch={useHostMenuOpen} onFail={() => void api().host.closeMenu()}>
        <HostMenu />
      </TopWindow>
    ),
    '#hostnotify': () => (
      <TopWindow watch={useAsking}>
        <HostNotify />
      </TopWindow>
    )
  }
  const view = views[location.hash]
  if (view) document.documentElement.classList.add('overlay-mode')
  if (location.hash === '#hostnotify') document.documentElement.classList.add('notify-mode')
  // Меню игрока: размеры в rem от корневого шрифта, который зависит от размера монитора (styles/overlay.css).
  if (location.hash === '#overlay') document.documentElement.classList.add('player-overlay')
  await useApp.getState().init()
  initI18n(useApp.getState().settings!.language)
  createRoot(document.getElementById('root')!).render(<StrictMode>{view ? view() : <Boundary fallback={<Crashed />}><App /></Boundary>}</StrictMode>)
}

void boot()
