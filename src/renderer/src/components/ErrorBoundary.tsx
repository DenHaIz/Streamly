import { Component, type ReactNode } from 'react'
import { api } from '@/lib/bridge'

interface BoundaryProps {
  children: ReactNode
  onFail?: () => void
  /** Сменилось значение (меню открывают снова) — пробуем отрисовать ещё раз. */
  resetKey?: unknown
  /** Что показать вместо упавшего интерфейса. */
  fallback?: ReactNode
}

/**
 * Ошибка отрисовки в окне поверх игры не должна оставлять невидимое окно с фокусом над игрой:
 * пишем её в журнал и закрываем окно. При следующем открытии меню собирается заново.
 */
export class Boundary extends Component<BoundaryProps, { failed: boolean }> {
  state = { failed: false }

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true }
  }

  componentDidCatch(error: unknown): void {
    void api()
      .logError(`${location.hash} render error: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`)
      .catch(() => undefined)
    this.props.onFail?.()
  }

  componentDidUpdate(prev: BoundaryProps): void {
    if (this.state.failed && prev.resetKey !== this.props.resetKey) this.setState({ failed: false })
  }

  render(): ReactNode {
    return this.state.failed ? (this.props.fallback ?? null) : this.props.children
  }
}
