import { AnimatePresence, motion } from 'framer-motion'
import { CircleHelp } from 'lucide-react'
import {
  Activity,
  createContext,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type FocusEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent,
  type ReactNode,
  type CSSProperties
} from 'react'
import { createPortal } from 'react-dom'

/** Заголовок строки настроек: переключатели и списки внутри берут его как подпись для экранного диктора. */
const RowLabel = createContext<string | undefined>(undefined)

/** Единые скорости: появление и сдвиг карточек в списках, раскрытие блоков. Без пружинного «перелёта». */
export const EASE = [0.22, 1, 0.36, 1] as const
export const move = { duration: 0.24, ease: EASE } as const

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: 'default' | 'primary' | 'ghost' | 'danger' | 'danger-solid' | 'success'
  size?: 'sm' | 'md' | 'lg'
  icon?: ReactNode
  loading?: boolean
}

/** Наведение и нажатие — на CSS (theme.css, .btn): без JavaScript на каждом кадре. */
export function Button({ variant = 'default', size = 'md', icon, loading, children, className = '', disabled, type = 'button', ...rest }: ButtonProps) {
  const cls = ['btn', variant !== 'default' && `btn-${variant}`, size !== 'md' && `btn-${size}`, className].filter(Boolean).join(' ')
  return (
    <button type={type} className={cls} disabled={disabled || loading} {...rest}>
      {loading ? <span className="spinner" style={{ width: 16, height: 16 }} /> : icon}
      {children}
    </button>
  )
}

export function Switch({ checked, onChange, disabled, label }: { checked: boolean; onChange: (v: boolean) => void; disabled?: boolean; label?: string }) {
  const rowLabel = useContext(RowLabel)
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label ?? rowLabel}
      disabled={disabled}
      className={`switch ${checked ? 'on' : ''}`}
      onClick={() => onChange(!checked)}
    >
      <span className="switch-knob" />
    </button>
  )
}

/** Ползунок: заполненная часть подсвечена акцентом (CSS-переменная --fill). */
export function Slider({
  value,
  onChange,
  min = 0,
  max = 100,
  step = 1,
  label,
  disabled
}: {
  value: number
  onChange: (v: number) => void
  min?: number
  max?: number
  step?: number
  label?: string
  disabled?: boolean
}) {
  const rowLabel = useContext(RowLabel)
  const fill = ((value - min) / (max - min)) * 100
  return (
    <input
      type="range"
      className="slider"
      min={min}
      max={max}
      step={step}
      value={value}
      disabled={disabled}
      aria-label={label ?? rowLabel}
      style={{ ['--fill' as string]: `${fill}%` }}
      onChange={(e) => onChange(Number(e.target.value))}
    />
  )
}

/**
 * Подсказка при наведении (и при фокусе с клавиатуры): короткое пояснение, что меняет настройка.
 * Рисуется поверх всего (портал в body), поэтому не обрезается карточками и раскрывающимися блоками.
 */
export function useTip(content?: ReactNode): {
  props: {
    onMouseEnter?: (e: MouseEvent<HTMLElement>) => void
    onMouseLeave?: () => void
    onFocus?: (e: FocusEvent<HTMLElement>) => void
    onBlur?: () => void
    'aria-describedby'?: string
  }
  node: ReactNode
} {
  const [pos, setPos] = useState<{ x: number; y: number; below: boolean } | null>(null)
  const timer = useRef<number | undefined>(undefined)
  const id = useId()
  useEffect(() => () => window.clearTimeout(timer.current), [])
  useEffect(() => {
    if (!pos) return
    // Прокрутка уводит элемент из-под подсказки: прячем.
    const hide = (): void => setPos(null)
    window.addEventListener('scroll', hide, true)
    return () => window.removeEventListener('scroll', hide, true)
  }, [pos])
  if (!content) return { props: {}, node: null }
  const show = (el: HTMLElement, delay: number): void => {
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => {
      const r = el.getBoundingClientRect()
      const below = r.top < 110
      // Подсказка шириной до 300 px не должна вылезать за край окна.
      const x = Math.min(Math.max(r.left + r.width / 2, 160), window.innerWidth - 160)
      setPos({ x, y: below ? r.bottom + 8 : r.top - 8, below })
    }, delay)
  }
  const hide = (): void => {
    window.clearTimeout(timer.current)
    setPos(null)
  }
  return {
    props: {
      onMouseEnter: (e) => show(e.currentTarget, 350),
      onMouseLeave: hide,
      // С клавиатуры — только когда фокус виден (Tab), а не после щелчка мышью.
      onFocus: (e) => e.currentTarget.matches(':focus-visible') && show(e.currentTarget, 0),
      onBlur: hide,
      'aria-describedby': pos ? id : undefined
    },
    // Портал — только пока подсказка видна: на вкладке их десятки, и пустые заметно замедляли её открытие.
    // Внешний блок ставит подсказку над элементом (или под ним), внутренний — анимируется.
    node: pos
      ? createPortal(
          <div className={`tooltip-pos ${pos.below ? 'below' : ''}`} style={{ left: pos.x, top: pos.y }}>
            <div id={id} role="tooltip" className="tooltip">
              {content}
            </div>
          </div>,
          document.body
        )
      : null
  }
}

/** Обёртка с подсказкой для любого содержимого. */
export function Tip({ content, children, className }: { content?: ReactNode; children: ReactNode; className?: string }) {
  const tip = useTip(content)
  return (
    <span className={`tip-anchor ${className ?? ''}`} {...tip.props}>
      {children}
      {tip.node}
    </span>
  )
}

type SegOption<T> = { value: T; label: ReactNode; tip?: ReactNode }

function SegButton<T extends string>({
  o,
  active,
  disabled,
  onSelect,
  onKeyDown
}: {
  o: SegOption<T>
  active: boolean
  disabled?: boolean
  onSelect: () => void
  onKeyDown: (e: ReactKeyboardEvent<HTMLButtonElement>) => void
}) {
  const tip = useTip(o.tip)
  return (
    <button
      type="button"
      role="radio"
      aria-checked={active}
      tabIndex={active ? 0 : -1}
      disabled={disabled}
      className={active ? 'active' : ''}
      onClick={onSelect}
      onKeyDown={onKeyDown}
      {...tip.props}
    >
      {o.label}
      {tip.node}
    </button>
  )
}

export function Segmented<T extends string>({
  value,
  options,
  onChange,
  disabled
}: {
  value: T
  options: SegOption<T>[]
  onChange: (v: T) => void
  disabled?: boolean
}) {
  const rowLabel = useContext(RowLabel)
  return (
    <div className={`segmented ${disabled ? 'disabled' : ''}`} role="radiogroup" aria-label={rowLabel} aria-disabled={disabled || undefined}>
      {options.map((o) => (
        <SegButton
          key={o.value}
          o={o}
          active={o.value === value}
          disabled={disabled}
          onSelect={() => onChange(o.value)}
          onKeyDown={(e) => {
            // Стрелки — как у обычной группы переключателей.
            const dir = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0
            if (!dir) return
            e.preventDefault()
            const i = options.findIndex((x) => x.value === value)
            const next = options[(i + dir + options.length) % options.length]
            onChange(next.value)
            const btns = (e.currentTarget.parentElement?.querySelectorAll('button') ?? []) as NodeListOf<HTMLButtonElement>
            btns[(i + dir + options.length) % options.length]?.focus()
          }}
        />
      ))}
      {/* Подложка выбранного пункта: место берёт из CSS (anchor), поэтому не отстаёт от него при сдвиге страницы. */}
      {options.some((o) => o.value === value) && <span className="seg-pill" aria-hidden />}
    </div>
  )
}

export function Select<T extends string | number>({
  value,
  options,
  onChange
}: {
  value: T
  options: { value: T; label: string }[]
  onChange: (v: T) => void
}) {
  const rowLabel = useContext(RowLabel)
  return (
    <select
      className="select"
      aria-label={rowLabel}
      value={String(value)}
      onChange={(e) => {
        const opt = options.find((o) => String(o.value) === e.target.value)
        if (opt) onChange(opt.value)
      }}
    >
      {options.map((o) => (
        <option key={String(o.value)} value={String(o.value)}>
          {o.label}
        </option>
      ))}
    </select>
  )
}

/**
 * Плавно раскрывающийся блок: высота анимируется с обрезкой содержимого, чтобы соседние строки
 * не наезжали друг на друга. Отступы и рамки — у содержимого, а не у самого блока: иначе в конце закрытия
 * оставшиеся отступы пропадали бы рывком. Раскрытый блок не обрезает тени и обводку фокуса.
 */
export function Collapse({ open, children, className }: { open: boolean; children: ReactNode; className?: string }) {
  return (
    <AnimatePresence initial={false}>
      {open && (
        <CollapseItem key="c" className={className}>
          {children}
        </CollapseItem>
      )}
    </AnimatePresence>
  )
}

/** То же для элемента списка внутри <AnimatePresence>. */
export function CollapseItem({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <motion.div
      className={`collapse ${className ?? ''}`}
      initial={{ height: 0, opacity: 0, overflow: 'hidden' }}
      animate={{ height: 'auto', opacity: 1, transitionEnd: { overflow: 'visible' } }}
      exit={{ height: 0, opacity: 0, overflow: 'hidden' }}
      transition={move}
    >
      {children}
    </motion.div>
  )
}

/** Сколько прошлое содержимое уходит (см. .view-out и .page-out в theme.css). */
const LEAVE_MS = 120

/**
 * Прошлый ключ, пока его содержимое уходит, и была ли уже смена (при первом показе ничего не анимируется).
 * Прошлое и новое на экране одновременно: одно тает, другое проступает. Поэтому нет ни пустого кадра, ни скачка.
 */
export function useLeaving<K extends string>(k: K): { from: K | null; moved: boolean } {
  const [s, setS] = useState<{ k: K; from: K | null; moved: boolean }>({ k, from: null, moved: false })
  if (s.k !== k) setS({ k, from: s.k, moved: true })
  useEffect(() => {
    if (!s.from) return
    const id = window.setTimeout(() => setS((x) => ({ ...x, from: null })), LEAVE_MS)
    return () => window.clearTimeout(id)
  }, [s.k, s.from])
  return s
}

/** Смена содержимого на том же месте (этап подключения, состояние хоста). */
export function Swap({ k, children }: { k: string; children: ReactNode }) {
  const { from, moved } = useLeaving(k)
  // Уходящее показывает то, что было на экране последним.
  const nodes = useRef<Record<string, ReactNode>>({})
  nodes.current[k] = children
  return (
    <div className="panes" data-moving={from ? '' : undefined}>
      {from && from !== k && (
        <div key={from} className="view-out" inert aria-hidden>
          {nodes.current[from]}
        </div>
      )}
      <div key={k} className={moved ? 'view-in' : undefined}>
        {children}
      </div>
    </div>
  )
}

/**
 * Вкладки: все собраны заранее (невидимые — в свободное время, <Activity>), поэтому открываются без задержки
 * и помнят своё состояние. Новая едет с той стороны, где её кнопка в списке; offset — на сколько была прокручена прошлая.
 */
export function TabPanels<K extends string>({ active, tabs, offset }: { active: K; tabs: { id: K; node: ReactNode }[]; offset: number }) {
  const { from, moved } = useLeaving(active)
  const at = (id: K | null): number => tabs.findIndex((x) => x.id === id)
  const dir = from && at(active) < at(from) ? -1 : 1
  return (
    <div className="panes" data-moving={from ? '' : undefined} style={{ '--dir': dir } as CSSProperties}>
      {tabs.map(({ id, node }) => {
        const leaving = id === from && id !== active
        return (
          <Activity key={id} mode={id === active || leaving ? 'visible' : 'hidden'}>
            <div className={leaving ? 'view-out' : moved && id === active ? 'view-in' : undefined} style={leaving ? { top: -offset } : undefined} inert={leaving} aria-hidden={leaving || undefined}>
              {node}
            </div>
          </Activity>
        )
      })}
    </div>
  )
}

/** Последнее непустое значение: модальное окно показывает содержимое и во время анимации закрытия. */
export function useLastNonNull<T>(value: T | null | undefined): T | null | undefined {
  const ref = useRef(value)
  if (value) ref.current = value
  return value ?? ref.current
}

/**
 * Строка настроек: короткое название, подсказка при наведении (tip) и, если нужно, постоянная строка под ним (hint) —
 * только для того, что важно видеть сразу (предупреждения, текущее состояние).
 */
export function Row({
  title,
  hint,
  tip,
  children,
  disabled,
  stacked
}: {
  title: ReactNode
  hint?: ReactNode
  tip?: ReactNode
  children: ReactNode
  disabled?: boolean
  /** Название сверху, управление на всю ширину (длинные переключатели режимов). */
  stacked?: boolean
}) {
  const t = useTip(tip)
  return (
    <div className={['row', disabled && 'row-disabled', stacked && 'row-stacked'].filter(Boolean).join(' ')} role="group" aria-label={typeof title === 'string' ? title : undefined}>
      <div className="row-text" {...t.props}>
        <div className="row-title">
          {title}
          {tip && <CircleHelp size={13} className="row-help" aria-hidden />}
        </div>
        {hint && <div className="row-hint">{hint}</div>}
        {t.node}
      </div>
      <RowLabel.Provider value={typeof title === 'string' ? title : undefined}>{children}</RowLabel.Provider>
    </div>
  )
}

/** Аватар с цветом, стабильно вычисленным из ника. */
export function Avatar({ name, size = 42 }: { name: string; size?: number }) {
  let h = 0
  for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) % 360
  const initials = name
    .split(/\s+/)
    // Первый символ целиком: у эмодзи в нике он занимает два элемента строки.
    .map((w) => [...w][0] ?? '')
    .filter(Boolean)
    .slice(0, 2)
    .join('')
    .toUpperCase()
  return (
    <div
      className="avatar"
      style={{
        width: size,
        height: size,
        flexBasis: size,
        fontSize: Math.max(13, size * 0.38),
        background: `linear-gradient(135deg, hsl(${h} 75% 60%), hsl(${(h + 40) % 360} 70% 50%))`
      }}
    >
      {initials || '?'}
    </div>
  )
}

/** Закрытое окно остаётся на экране ещё ms: идёт анимация исчезновения (CSS, [data-closing]). */
export function usePresence(open: boolean, ms: number): boolean {
  const [mounted, setMounted] = useState(open)
  if (open && !mounted) setMounted(true)
  useEffect(() => {
    if (open || !mounted) return
    const id = window.setTimeout(() => setMounted(false), ms)
    return () => window.clearTimeout(id)
  }, [open, mounted, ms])
  return mounted
}
const MODAL_CLOSE_MS = 140

export function Modal({ open, onClose, children }: { open: boolean; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)
  const titleId = useId()
  const mounted = usePresence(open, MODAL_CLOSE_MS)
  const closeRef = useRef(onClose)
  closeRef.current = onClose
  // Содержимое во время закрытия — последнее открытое: оно не должно меняться на глазах.
  const last = useRef(children)
  if (open) last.current = children
  // Esc закрывает, фокус переходит внутрь окна и возвращается обратно после закрытия.
  useEffect(() => {
    if (!open) return
    const prev = document.activeElement as HTMLElement | null
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') return closeRef.current()
      // Tab не уходит за пределы окна на страницу под затемнением.
      if (e.key !== 'Tab' || !ref.current) return
      const items = [...ref.current.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), select:not(:disabled), [tabindex]:not([tabindex="-1"])')]
      if (!items.length) return e.preventDefault()
      const first = items[0]
      const last = items[items.length - 1]
      const cur = document.activeElement
      if (e.shiftKey ? cur === first || cur === ref.current : cur === last) {
        e.preventDefault()
        ;(e.shiftKey ? last : first).focus()
      } else if (!ref.current.contains(cur)) {
        e.preventDefault()
        first.focus()
      }
    }
    window.addEventListener('keydown', onKey)
    const box = ref.current
    if (box) {
      // Имя окна для экранного диктора — его заголовок.
      const title = box.querySelector('h2, h3')
      if (title) {
        title.id ||= titleId
        box.setAttribute('aria-labelledby', title.id)
      }
      // На само окно, а не на первую кнопку: она бывает внизу, и длинное окно открывалось уже прокрученным.
      box.focus({ preventScroll: true })
    }
    return () => {
      window.removeEventListener('keydown', onKey)
      prev?.focus?.({ preventScroll: true })
    }
  }, [open, titleId])
  if (!mounted) return null
  // В body, а не на месте вызова: внутри анимируемой страницы или окна «Ещё настройки» (transform, overflow)
  // position: fixed считается от них, и окно обрезалось.
  return createPortal(
    <div className="backdrop" data-closing={open ? undefined : ''} onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={ref} role="dialog" aria-modal="true" className="modal" tabIndex={-1}>
        {open ? children : last.current}
      </div>
    </div>,
    document.body
  )
}

/** Карточка в списке (<AnimatePresence>): появляется и уходит одинаково на всех экранах. */
export const listItem = {
  initial: { opacity: 0, scale: 0.97 },
  animate: { opacity: 1, scale: 1 },
  exit: { opacity: 0, scale: 0.97, transition: { duration: 0.14 } },
  transition: move
} as const
