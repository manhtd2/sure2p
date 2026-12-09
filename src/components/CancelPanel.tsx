import { useState, type ReactNode } from 'react'
import { useMutation } from '@tanstack/react-query'
import { CircleSlash2, Loader2 } from 'lucide-react'
import { useLang } from '@/i18n'
import { api, errorText } from '@/lib/api'
import { roleLabel } from '@/lib/roles'
import { useNow } from '@/hooks/useNow'
import { formatDateTime } from '@/lib/format'
import type { CancelView } from '@/lib/types'

interface Props {
  scope: 'draft' | 'escrow'
  /** Draft id, or the escrow's public id. */
  refId: string
  myRole: 'buyer' | 'seller'
  cancel: CancelView | null
  cancelled: boolean
  /** Whether a request can be filed now (the deal has not started). Answering one is always allowed. */
  canRequest: boolean
  onChanged: () => void
  /** Extra explanation for the deal type, such as what happens to money already funded. */
  note?: ReactNode
}

type Op = 'request' | 'accept' | 'decline' | 'withdraw'

/** Cancel by agreement: one side asks, the other answers. Nothing here moves funds. */
export function CancelPanel({ scope, refId, myRole, cancel, cancelled, canRequest, onChanged, note }: Props) {
  const { tr, lang } = useLang()
  const now = useNow()
  void now
  const [reason, setReason] = useState('')
  const [open, setOpen] = useState(false)
  const path = scope === 'draft' ? `/drafts/${refId}?action=cancel` : `/transactions/${refId}/cancel`
  const send = useMutation({
    mutationFn: (op: Op) => api(path, { method: 'POST', body: op === 'request' ? { op, reason: reason.trim() || undefined } : { op } }),
    onSuccess: () => {
      setOpen(false)
      setReason('')
      onChanged()
    },
  })
  const other = roleLabel(myRole === 'buyer' ? 'seller' : 'buyer', tr, true)
  const who = (r: 'buyer' | 'seller') => roleLabel(r, tr, true)
  const pending = cancel?.status === 'pending' ? cancel : null
  const busy = send.isPending

  if (cancelled) {
    return (
      <section className="card flex items-start gap-3" role="status">
        <CircleSlash2 className="mt-0.5 size-5 shrink-0 text-[var(--muted)]" />
        <div className="space-y-1 text-sm">
          <p className="font-semibold">{tr('Hai bên đã đồng ý hủy giao dịch này', 'Both sides agreed to cancel this deal')}</p>
          {cancel?.decidedAt && <p className="text-xs text-[var(--muted)]">{formatDateTime(cancel.decidedAt, lang)}</p>}
          {note}
        </div>
      </section>
    )
  }

  if (pending && !pending.byMe) {
    return (
      <section className="card space-y-3 !border-[var(--warn-border)] bg-[var(--warn-bg)]" role="alert">
        <h2 className="font-semibold">{tr(`${roleLabel(pending.requestedByRole, tr)} yêu cầu hủy giao dịch`, `The ${who(pending.requestedByRole)} asks to cancel this deal`)}</h2>
        {pending.reason && (
          <p className="inner p-3 text-sm">
            <span className="text-xs text-[var(--muted)]">{tr('Lý do', 'Reason')}: </span>
            {pending.reason}
          </p>
        )}
        <p className="text-sm text-[var(--ink-2)]">{tr('Nếu bạn đồng ý, giao dịch bị hủy cho cả hai bên. Nếu từ chối, giao dịch tiếp tục như cũ.', 'If you agree, the deal is cancelled for both sides. If you decline, it carries on as before.')}</p>
        {note}
        <div className="flex flex-wrap gap-2">
          <button type="button" className="btn btn-primary" disabled={busy} onClick={() => send.mutate('accept')}>
            {busy && <Loader2 className="size-4 animate-spin" />} {tr('Đồng ý hủy giao dịch', 'Agree to cancel')}
          </button>
          <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => send.mutate('decline')}>
            {tr('Từ chối, tiếp tục giao dịch', 'Decline and continue')}
          </button>
        </div>
        {send.error && <p className="text-xs text-[var(--danger)]" role="alert">{errorText(send.error, tr)}</p>}
      </section>
    )
  }

  if (pending && pending.byMe) {
    return (
      <section className="card space-y-3">
        <h2 className="font-semibold">{tr(`Bạn đã yêu cầu hủy giao dịch. Chờ ${other} trả lời`, `You asked to cancel. Waiting for the ${other}`)}</h2>
        {pending.reason && <p className="text-sm text-[var(--ink-2)]">{tr('Lý do bạn nêu', 'Your reason')}: {pending.reason}</p>}
        {note}
        <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => send.mutate('withdraw')}>
          {tr('Rút yêu cầu hủy', 'Withdraw the request')}
        </button>
        {send.error && <p className="text-xs text-[var(--danger)]" role="alert">{errorText(send.error, tr)}</p>}
      </section>
    )
  }

  if (!canRequest) return null
  return (
    <section className="card space-y-3">
      {cancel?.status === 'declined' && (
        <p className="text-xs text-[var(--muted)]">
          {cancel.byMe
            ? tr(`${roleLabel(myRole === 'buyer' ? 'seller' : 'buyer', tr)} đã từ chối yêu cầu hủy của bạn.`, `The ${other} declined your request to cancel.`)
            : tr('Bạn đã từ chối yêu cầu hủy trước đó.', 'You declined the earlier request to cancel.')}
        </p>
      )}
      {!open ? (
        <button type="button" className="btn btn-ghost" onClick={() => setOpen(true)}>
          {tr('Yêu cầu hủy giao dịch', 'Ask to cancel this deal')}
        </button>
      ) : (
        <div className="space-y-3">
          <h2 className="font-semibold">{tr('Yêu cầu hủy giao dịch', 'Ask to cancel this deal')}</h2>
          <p className="text-sm text-[var(--ink-2)]">
            {tr(`Giao dịch chỉ bị hủy khi ${other} đồng ý. Trong lúc chờ, giao dịch vẫn như cũ.`, `The deal is cancelled only if the ${other} agrees. Until then nothing changes.`)}
          </p>
          {note}
          <div>
            <label className="label" htmlFor={`cancel-reason-${refId}`}>{tr('Lý do (không bắt buộc)', 'Reason (optional)')}</label>
            <textarea id={`cancel-reason-${refId}`} className="field min-h-20" maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} />
          </div>
          <div className="flex flex-wrap gap-2">
            <button type="button" className="btn btn-primary" disabled={busy} onClick={() => send.mutate('request')}>
              {busy && <Loader2 className="size-4 animate-spin" />} {tr('Gửi yêu cầu hủy', 'Send cancellation request')}
            </button>
            <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => setOpen(false)}>
              {tr('Không hủy nữa', 'Never mind')}
            </button>
          </div>
          {send.error && <p className="text-xs text-[var(--danger)]" role="alert">{errorText(send.error, tr)}</p>}
        </div>
      )}
    </section>
  )
}
