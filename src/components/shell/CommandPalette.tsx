import { useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { Search, X } from 'lucide-react'
import { DOCS, docHref, localize } from '@/content/docs'
import { useLang } from '@/i18n'
import { api } from '@/lib/api'
import type { ListItem } from '@/lib/types'

interface Entry {
  to: string
  label: string
  hint?: string
}

/** Quick search over pages, docs and your own deals. Ctrl or Cmd + K opens it from anywhere. */
export function CommandPalette({ open, onClose, signedIn }: { open: boolean; onClose: () => void; signedIn: boolean }) {
  const { tr, lang } = useLang()
  const ref = useRef<HTMLDialogElement>(null)
  const [q, setQ] = useState('')
  const deals = useQuery({
    queryKey: ['transactions'],
    queryFn: () => api<{ items: ListItem[] }>('/transactions'),
    enabled: signedIn && open,
    staleTime: 30_000,
  })

  useEffect(() => {
    const d = ref.current
    if (!d) return
    if (open && !d.open) {
      setQ('')
      d.showModal()
    }
    if (!open && d.open) d.close()
  }, [open])

  const entries = useMemo<Entry[]>(() => {
    const pages: Array<[string, string, string]> = [
      ['/', 'Trang chủ', 'Home'],
      ['/transactions', 'Giao dịch của tôi', 'My deals'],
      ['/transactions/new', 'Tạo giao dịch', 'Create a deal'],
      ['/join', 'Tham gia giao dịch', 'Join a deal'],
      ['/account', 'Tài khoản', 'Account'],
      ['/notifications', 'Thông báo', 'Notifications'],
      ['/how-it-works', 'Cách hoạt động', 'How it works'],
      ['/trust', 'Tin cậy', 'Trust'],
      ['/status', 'Trạng thái dịch vụ', 'Service status'],
      ['/faq', 'Hỏi đáp', 'FAQ'],
      ['/fees', 'Phí', 'Fees'],
      ['/contact', 'Liên hệ', 'Contact'],
      ['/changelog', 'Nhật ký thay đổi', 'Changelog'],
      ['/risk-disclosure', 'Cảnh báo rủi ro', 'Risk disclosure'],
    ]
    const docs = DOCS.map((d) => ({ to: docHref(d), label: localize(d, lang).title, hint: tr('Tài liệu', 'Docs') }))
    const mine = (deals.data?.items ?? []).map((i) => {
      const ref = i.kind === 'draft' ? i.ref : i.publicId
      const title = i.kind === 'draft' ? i.title : (i.title ?? ref)
      return { to: `/transactions/${ref}`, label: String(title), hint: ref }
    })
    return [...pages.map(([to, vi, en]) => ({ to, label: tr(vi, en) })), ...mine, ...docs]
  }, [deals.data, lang, tr])

  const results = entries.filter((e) => `${e.label} ${e.hint ?? ''}`.toLowerCase().includes(q.trim().toLowerCase())).slice(0, 18)

  return (
    <dialog ref={ref} className="cmd" onClose={onClose} onClick={(e) => e.target === ref.current && onClose()} aria-label={tr('Tìm nhanh', 'Quick search')}>
      <div className="flex items-center justify-between gap-2">
        <h2 className="display text-lg font-semibold">{tr('Tìm nhanh', 'Quick search')}</h2>
        <button type="button" className="btn btn-ghost !min-h-9 !px-2.5" onClick={onClose} aria-label={tr('Đóng', 'Close')}>
          <X className="size-4" />
        </button>
      </div>
      <div className="relative mt-3">
        <Search className="pointer-events-none absolute left-3 top-3 size-4 text-[var(--subtle)]" aria-hidden />
        <input autoFocus className="field !pl-9" value={q} onChange={(e) => setQ(e.target.value)} placeholder={tr('Tìm trang, tài liệu hoặc giao dịch...', 'Search pages, docs or deals...')} aria-label={tr('Tìm kiếm', 'Search')} />
      </div>
      <ul className="mt-2">
        {results.map((r) => (
          <li key={r.to + r.label}>
            <Link to={r.to} onClick={onClose}>
              <span>{r.label}</span>
              {r.hint && <span className="mono truncate text-xs text-[var(--subtle)]">{r.hint}</span>}
            </Link>
          </li>
        ))}
        {results.length === 0 && <li className="p-3 text-sm text-[var(--muted)]">{tr('Không tìm thấy', 'No results')}</li>}
      </ul>
    </dialog>
  )
}
