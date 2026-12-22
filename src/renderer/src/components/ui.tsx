import { AnimatePresence, motion, type HTMLMotionProps } from 'framer-motion'
import { CircleHelp } from 'lucide-react'
import { createContext, useContext, useEffect, useId, useRef, useState, type FocusEvent, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'

/** Заголовок строки настроек: переключатели и списки внутри берут его как подпись для экранного диктора. */
const RowLabel = createContext<string | undefined>(undefined)

export const spring = { type: 'spring', stiffness: 520, damping: 34, mass: 0.8 } as const
export const softSpring = { type: 'spring', stiffness: 260, damping: 28 } as const

type ButtonProps = HTMLMotionProps<'button'> & {
  variant?: 'default' | 'primary' | 'ghost' | 'danger' | 'success'
  size?: 'sm' | 'md' | 'lg'
  icon?: ReactNode
  loading?: boolean
}

export function Button({ variant = 'default', size = 'md', icon, loading, children, className = '', disabled, ...rest }: ButtonProps) {
  const cls = ['btn', variant !== 'default' && `btn-${variant}`, size !== 'md' && `btn-${size}`, className].filter(Boolean).join(' ')
  return (
    <motion.button
      className={cls}
      whileHover={disabled ? undefined : { y: -1 }}
      whileTap={disabled ? undefined : { scale: 0.96 }}
      transition={spring}
      disabled={disabled || loading}
      {...rest}
    >
      {loading ? <span className="spinner" style={{ width: 16, height: 16 }} /> : icon}
      {children as ReactNode}
    </motion.button>
  )
}

export function IconButton({ label, children, ...rest }: HTMLMotionProps<'button'> & { label: string }) {
  return (
    <motion.button
      className="btn btn-ghost icon-btn no-drag"
      aria-label={label}
      title={label}
      whileHover={{ scale: 1.06 }}
      whileTap={{ scale: 0.9 }}
      transition={spring}
      {...rest}
    >
      {children as ReactNode}
    </motion.button>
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
      <motion.span className="switch-knob" initial={false} animate={{ x: checked ? 18 : 0 }} transition={spring} />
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
    node: createPortal(
      <AnimatePresence>
        {pos && (
          // Внешний блок ставит подсказку над элементом (или под ним), внутренний — только анимирует:
          // анимация framer-motion переписывает transform и сбила бы сдвиг.
          <div key="tip" className={`tooltip-pos ${pos.below ? 'below' : ''}`} style={{ left: pos.x, top: pos.y }}>
            <motion.div
              id={id}
              role="tooltip"
              className="tooltip"
              initial={{ opacity: 0, y: pos.below ? -4 : 4 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.14 }}
            >
              {content}
            </motion.div>
          </div>
        )}
      </AnimatePresence>,
      document.body
    )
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
  layoutId,
  onSelect,
  onKeyDown
}: {
  o: SegOption<T>
  active: boolean
  disabled?: boolean
  layoutId: string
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
      {active && <motion.span layoutId={layoutId} className="seg-pill" transition={spring} />}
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
  const id = useId()
  const rowLabel = useContext(RowLabel)
  return (
    <div className={`segmented ${disabled ? 'disabled' : ''}`} role="radiogroup" aria-label={rowLabel} aria-disabled={disabled || undefined}>
      {options.map((o) => (
        <SegButton
          key={o.value}
          o={o}
          active={o.value === value}
          disabled={disabled}
          layoutId={`seg-${id}`}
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
 * не наезжали друг на друга. Свёрнутый блок не попадает в порядок Tab.
 */
export function Collapse({ open, children, className }: { open: boolean; children: ReactNode; className?: string }) {
  return (
    <AnimatePresence initial={false}>
      {open && (
        <motion.div
          className={`collapse ${className ?? ''}`}
          initial={{ height: 0, opacity: 0 }}
          animate={{ height: 'auto', opacity: 1 }}
          exit={{ height: 0, opacity: 0 }}
          transition={{ height: { type: 'spring', stiffness: 320, damping: 34 }, opacity: { duration: 0.18 } }}
          style={{ overflow: 'hidden' }}
        >
          {children}
        </motion.div>
      )}
    </AnimatePresence>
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
        fontSize: size * 0.38,
        background: `linear-gradient(135deg, hsl(${h} 75% 60%), hsl(${(h + 40) % 360} 70% 50%))`
      }}
    >
      {initials || '?'}
    </div>
  )
}

export function Modal({ open, onClose, children }: { open: boolean; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)
  const titleId = useId()
  const closeRef = useRef(onClose)
  closeRef.current = onClose
  // Esc закрывает, фокус переходит внутрь окна и возвращается обратно после закрытия.
  useEffect(() => {
    if (!open) return
    const prev = document.activeElement as HTMLElement | null
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') return closeRef.current()
      // Tab не уходит за пределы окна на страницу под затемнением.
      if (e.key !== 'Tab' || !ref.current) return
      const items = [...ref.current.querySelectorAll<HTMLElement>('button:not(:disabled), input, select, [tabindex]:not([tabindex="-1"])')]
      if (!items.length) return
      const first = items[0]
      const last = items[items.length - 1]
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault()
        last.focus()
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault()
        first.focus()
      } else if (!ref.current.contains(document.activeElement)) {
        e.preventDefault()
        first.focus()
      }
    }
    window.addEventListener('keydown', onKey)
    requestAnimationFrame(() => {
      const box = ref.current
      if (!box) return
      // Имя окна для экранного диктора — его заголовок.
      const title = box.querySelector('h2, h3')
      if (title) {
        title.id ||= titleId
        box.setAttribute('aria-labelledby', title.id)
      }
      box.querySelector<HTMLElement>('button:not(:disabled), input:not(:disabled), select, [tabindex]')?.focus()
    })
    return () => {
      window.removeEventListener('keydown', onKey)
      prev?.focus?.()
    }
  }, [open])
  // В body, а не на месте вызова: внутри анимируемой страницы или окна «Ещё настройки» (transform, overflow)
  // position: fixed считается от них, и окно обрезалось.
  return createPortal(
    <AnimatePresence>
      {open && (
        <motion.div className="backdrop" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={onClose}>
          <motion.div
            ref={ref}
            role="dialog"
            aria-modal="true"
            className="modal"
            initial={{ opacity: 0, scale: 0.94, y: 12 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, y: 8 }}
            transition={softSpring}
            onClick={(e) => e.stopPropagation()}
          >
            {children}
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>,
    document.body
  )
}

/** Контейнер для поочерёдного появления дочерних элементов. */
export const stagger = {
  hidden: {},
  show: { transition: { staggerChildren: 0.06, delayChildren: 0.04 } }
}

export const riseIn = {
  hidden: { opacity: 0, y: 14 },
  show: { opacity: 1, y: 0, transition: softSpring }
}
