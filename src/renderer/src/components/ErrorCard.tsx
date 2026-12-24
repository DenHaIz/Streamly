import { ChevronDown, ClipboardCopy, FolderOpen, TriangleAlert } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import type { ErrorCode } from '@shared/types'
import { api } from '@/lib/bridge'
import { useApp } from '@/store/app'
import { Button, Collapse } from './ui'

/**
 * Карточка ошибки: что случилось, что делать, технические подробности и кнопки диагностики.
 * Подсказки лежат в i18n (errorHints.<код>).
 */
export function ErrorCard({ code, detail, actions }: { code: ErrorCode; detail?: string; actions?: ReactNode }) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const toast = useApp((s) => s.toast)
  return (
    <div className="card card-pad center-card error-card">
      <div className="setup-orb danger">
        <TriangleAlert size={28} />
      </div>
      <h2 className="card-title">{t(`errors.${code}`)}</h2>
      <p className="muted error-hint">{t(`errorHints.${code}`)}</p>

      {detail && (
        <div className="error-details">
          <button type="button" className="error-details-toggle" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
            {t('diag.details')}
            <ChevronDown size={15} className="chevron" />
          </button>
          <Collapse open={open}>
            <pre className="error-detail">{detail}</pre>
          </Collapse>
        </div>
      )}

      <div className="error-actions">{actions}</div>
      <div className="error-diag">
        <Button
          size="sm"
          variant="ghost"
          icon={<ClipboardCopy size={14} />}
          onClick={() => {
            void api().copyDiagnostics()
            toast({ tone: 'success', text: t('diag.reportCopied') }, 2500)
          }}
        >
          {t('diag.copyReport')}
        </Button>
        <Button size="sm" variant="ghost" icon={<FolderOpen size={14} />} onClick={() => void api().openLogs()}>
          {t('diag.openLogs')}
        </Button>
      </div>
    </div>
  )
}
