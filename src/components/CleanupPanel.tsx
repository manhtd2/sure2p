import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Eye, EyeOff, Loader2, Trash2 } from 'lucide-react'
import { useLang } from '@/i18n'
import { api, errorText } from '@/lib/api'

type Category = 'drafts_unjoined' | 'completed' | 'closed' | 'stale_drafts'

export interface CleanupItem {
  scope: 'draft' | 'escrow'
  ref: string
  category: Category
  action: 'delete' | 'hide'
  blocked: 'funds_waiting' | null
}

interface CleanupInfo {
  categories: Record<Category, { count: number; blocked: number }>
  hiddenCount: number
  items: CleanupItem[]
}

/** The tidy-up data: what can go, and per item how. Shared by the panel and the buttons on each card. */
export function useCleanup() {
  return useQuery({ queryKey: ['cleanup'], queryFn: () => api<CleanupInfo>('/cleanup'), staleTime: 15_000 })
}

function useRefreshAfter() {
  const qc = useQueryClient()
  return () => Promise.all([qc.invalidateQueries({ queryKey: ['transactions'] }), qc.invalidateQueries({ queryKey: ['cleanup'] }), qc.invalidateQueries({ queryKey: ['notifications'] })])
}

/** One card: hide it from your list, or bring a hidden one back. Onchain data is never touched. */
export function HideButton({ scope, refId, restore }: { scope: 'draft' | 'escrow'; refId: string; restore?: boolean }) {
  const { tr } = useLang()
  const refresh = useRefreshAfter()
  const send = useMutation({
    mutationFn: () => api('/cleanup', { method: 'POST', body: { action: restore ? 'restore' : 'hide', items: [{ scope, ref: refId }] } }),
    onSuccess: refresh,
  })
  return (
    <span className="inline-flex items-center gap-2">
      <button type="button" className="btn btn-ghost !min-h-8 !px-3 text-xs" disabled={send.isPending} onClick={() => send.mutate()}>
        {send.isPending ? <Loader2 className="size-3.5 animate-spin" /> : restore ? <Eye className="size-3.5" /> : <EyeOff className="size-3.5" />}
        {restore ? tr('Khôi phục', 'Restore') : tr('Ẩn khỏi danh sách', 'Hide from my list')}
      </button>
      {send.error && <span className="text-xs text-[var(--danger)]" role="alert">{errorText(send.error, tr)}</span>}
    </span>
  )
}

/** Bulk tidy-up of your own list. Drafts nobody joined are deleted; finished and closed deals are only hidden. */
export function CleanupPanel({ showHidden, onToggleHidden }: { showHidden: boolean; onToggleHidden: () => void }) {
  const { tr } = useLang()
  const info = useCleanup()
  const refresh = useRefreshAfter()
  const [confirming, setConfirming] = useState<Category | null>(null)
  const run = useMutation({
    mutationFn: (category: Category) => api<{ done: number; skipped: number }>('/cleanup', { method: 'POST', body: { action: 'run', category } }),
    onSuccess: async () => {
      setConfirming(null)
      await refresh()
    },
  })
  const restoreAll = useMutation({ mutationFn: () => api('/cleanup', { method: 'POST', body: { action: 'restore_all' } }), onSuccess: refresh })

  const rows: Array<{ id: Category; title: string; hint: string; verb: string }> = [
    { id: 'drafts_unjoined', title: tr('Lời mời nháp chưa ai tham gia', 'Draft invitations nobody joined'), hint: tr('Xóa hẳn. Link và mã đã gửi sẽ không còn dùng được.', 'Deleted for good. Links and codes already sent stop working.'), verb: tr('Xóa', 'Delete') },
    { id: 'completed', title: tr('Giao dịch đã hoàn tất', 'Completed deals'), hint: tr('Chỉ ẩn khỏi danh sách của bạn. Dữ liệu trên chuỗi vẫn còn và mở lại được bằng liên kết.', 'Only hidden from your list. The onchain record stays and the link still opens it.'), verb: tr('Ẩn', 'Hide') },
    { id: 'closed', title: tr('Giao dịch đã hủy hoặc hết hạn', 'Cancelled or expired deals'), hint: tr('Chỉ ẩn khỏi danh sách của bạn.', 'Only hidden from your list.'), verb: tr('Ẩn', 'Hide') },
    { id: 'stale_drafts', title: tr('Bản nháp bỏ dở quá 7 ngày', 'Drafts left alone for over 7 days'), hint: tr('Chỉ ẩn khỏi danh sách của bạn; bên kia vẫn giữ bản của họ.', 'Only hidden from your list; the other side keeps theirs.'), verb: tr('Ẩn', 'Hide') },
  ]
  const data = info.data
  const total = data ? Object.values(data.categories).reduce((a, c) => a + c.count, 0) : 0

  return (
    <details className="card" open={total > 0 || showHidden}>
      <summary className="flex cursor-pointer items-center gap-2 font-semibold">
        <Trash2 className="size-4" /> {tr('Dọn dẹp danh sách', 'Tidy up my list')}
        {total > 0 && <span className="chip">{total}</span>}
      </summary>
      <div className="mt-4 space-y-3">
        {rows.map((r) => {
          const c = data?.categories[r.id]
          if (!c || (c.count === 0 && c.blocked === 0)) return null
          return (
            <div key={r.id} className="inner flex flex-wrap items-center justify-between gap-3 p-3">
              <div className="min-w-0">
                <p className="text-sm font-semibold">{r.title} <span className="tabular-nums text-[var(--muted)]">({c.count})</span></p>
                <p className="text-xs text-[var(--muted)]">{r.hint}</p>
                {c.blocked > 0 && <p className="text-xs text-[var(--warn)]">{tr(`${c.blocked} giao dịch còn tiền chờ bạn nhận nên chưa ẩn được.`, `${c.blocked} deal(s) still have money waiting for you to claim, so they stay.`)}</p>}
              </div>
              {c.count > 0 &&
                (confirming === r.id ? (
                  <span className="flex items-center gap-2">
                    <button type="button" className="btn btn-danger !min-h-9 text-xs" disabled={run.isPending} onClick={() => run.mutate(r.id)}>
                      {run.isPending && <Loader2 className="size-3.5 animate-spin" />} {tr(`Xác nhận ${r.verb.toLowerCase()} ${c.count}`, `Confirm: ${r.verb.toLowerCase()} ${c.count}`)}
                    </button>
                    <button type="button" className="btn btn-ghost !min-h-9 text-xs" onClick={() => setConfirming(null)}>{tr('Hủy', 'Cancel')}</button>
                  </span>
                ) : (
                  <button type="button" className="btn btn-ghost !min-h-9 text-xs" onClick={() => setConfirming(r.id)}>{r.verb} {c.count}</button>
                ))}
            </div>
          )
        })}
        {total === 0 && !data?.hiddenCount && <p className="text-sm text-[var(--muted)]">{tr('Không có gì cần dọn.', 'Nothing to tidy up.')}</p>}
        {run.error && <p className="text-xs text-[var(--danger)]" role="alert">{errorText(run.error, tr)}</p>}
        {(data?.hiddenCount ?? 0) > 0 && (
          <div className="flex flex-wrap items-center gap-2 border-t border-[var(--border)] pt-3">
            <button type="button" className="btn btn-ghost !min-h-9 text-xs" onClick={onToggleHidden} aria-pressed={showHidden}>
              {showHidden ? <EyeOff className="size-3.5" /> : <Eye className="size-3.5" />}
              {showHidden ? tr('Quay lại danh sách chính', 'Back to the main list') : tr(`Xem mục đã ẩn (${data?.hiddenCount})`, `Show hidden items (${data?.hiddenCount})`)}
            </button>
            {showHidden && (
              <button type="button" className="btn btn-ghost !min-h-9 text-xs" disabled={restoreAll.isPending} onClick={() => restoreAll.mutate()}>
                {tr('Khôi phục tất cả', 'Restore all')}
              </button>
            )}
          </div>
        )}
      </div>
    </details>
  )
}
