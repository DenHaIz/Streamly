import { useEffect, useState } from 'react'
import { useApp } from '@/store/app'
import { api } from './bridge'

const media = (): MediaQueryList => window.matchMedia('(prefers-color-scheme: dark)')

/** Применяет тему к <html data-theme> и цвет системных кнопок окна. */
export function useResolvedTheme(): 'light' | 'dark' {
  const pref = useApp((s) => s.settings?.theme ?? 'system')
  const [systemDark, setSystemDark] = useState(() => media().matches)

  useEffect(() => {
    const m = media()
    const on = (e: MediaQueryListEvent): void => setSystemDark(e.matches)
    m.addEventListener('change', on)
    return () => m.removeEventListener('change', on)
  }, [])

  const resolved = pref === 'system' ? (systemDark ? 'dark' : 'light') : pref
  useEffect(() => {
    const root = document.documentElement
    // Перекрашивается всё сразу: собственная плавная смена цвета у кнопок отставала бы от карточек и текста.
    const paint = (): void => {
      root.dataset.repaint = ''
      root.dataset.theme = resolved
      void getComputedStyle(document.body).color
      requestAnimationFrame(() => delete root.dataset.repaint)
      void api().setTitleBar(resolved === 'dark')
    }
    // Первый показ, скрытое окно, меню поверх игры или выключенные анимации — сразу. Иначе старый вид окна
    // растворяется в новом: из тёмного в белое за один кадр бьёт по глазам.
    const smooth =
      root.dataset.theme && root.dataset.theme !== resolved && !document.hidden && !location.hash && !matchMedia('(prefers-reduced-motion: reduce)').matches
    // Тему сменили снова, не дождавшись конца, — прошлая смена прерывается, это не ошибка.
    if (smooth) document.startViewTransition(paint).ready.catch(() => undefined)
    else paint()
  }, [resolved])
  return resolved
}
