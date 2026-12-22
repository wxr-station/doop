import { useId, useState } from 'react'
import { adminApi, ApiError } from '../lib/api'
import { useT, type PlainMessageKey } from '../lib/i18n'
import {
  AGENT_FEEDBACK_CLOSE_REASONS,
  MAX_AGENT_FEEDBACK_NOTE_CHARS,
  type AgentFeedbackCloseReason,
} from '../../shared/agentFeedback'
import { Button } from './ui/button'
import { Field } from './ui/field'
import { Modal, ModalActions, ModalLede, ModalTitle } from './ui/modal'
import { Textarea } from './ui/textarea'
import { ToggleChipGroup, ToggleChipItem } from './ui/toggle-chip'

export const CLOSE_REASON_LABEL = {
  fixed: 'admin.feedbackFixed',
  already_fixed: 'admin.feedbackAlreadyFixed',
  not_a_bug: 'admin.feedbackNotABug',
  wont_do: 'admin.feedbackWontDo',
} as const satisfies Record<AgentFeedbackCloseReason, PlainMessageKey>

/** Close one agent report: why, and a note if there is more to say. */
export function CloseFeedbackModal({
  reportId,
  onClose,
  onClosed,
  onStale,
}: {
  reportId: string
  onClose: () => void
  onClosed: () => void
  /** another admin closed it first, so the list behind is out of date */
  onStale: () => void
}) {
  const t = useT()
  const noteId = useId()
  const [reason, setReason] = useState<AgentFeedbackCloseReason | null>(null)
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function submit() {
    if (!reason || busy) return
    setBusy(true)
    setError(null)
    try {
      await adminApi.closeAgentFeedback(reportId, { reason, note: note.trim() || undefined })
      onClosed()
    } catch (e) {
      const alreadyClosed = e instanceof ApiError && e.status === 409
      setError(t(alreadyClosed ? 'admin.feedbackCloseAlready' : 'admin.feedbackCloseFailed'))
      if (alreadyClosed) onStale()
      setBusy(false)
    }
  }

  return (
    <Modal onClose={onClose} size="sm">
      <ModalTitle>{t('admin.feedbackCloseTitle')}</ModalTitle>
      <ModalLede>{t('admin.feedbackCloseLede')}</ModalLede>
      <form
        className="mt-5 flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault()
          void submit()
        }}
      >
        <Field label={t('admin.feedbackCloseReason')}>
          <ToggleChipGroup
            className="gap-1.5"
            aria-label={t('admin.feedbackCloseReason')}
            value={reason ?? ''}
            disabled={busy}
            onValueChange={(next) => setReason(next as AgentFeedbackCloseReason)}
          >
            {AGENT_FEEDBACK_CLOSE_REASONS.map((r) => (
              <ToggleChipItem key={r} value={r}>
                {t(CLOSE_REASON_LABEL[r])}
              </ToggleChipItem>
            ))}
          </ToggleChipGroup>
        </Field>
        <Field label={t('admin.feedbackCloseNote')} htmlFor={noteId}>
          <Textarea
            id={noteId}
            variant="well"
            rows={3}
            value={note}
            maxLength={MAX_AGENT_FEEDBACK_NOTE_CHARS}
            disabled={busy}
            onChange={(e) => setNote(e.target.value)}
          />
        </Field>
        {error && <p className="text-body text-accent-ink">{error}</p>}
        <ModalActions className="mt-2">
          <Button type="button" variant="bare" disabled={busy} onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button type="submit" variant="primary" disabled={busy || !reason}>
            {t('admin.feedbackClose')}
          </Button>
        </ModalActions>
      </form>
    </Modal>
  )
}
