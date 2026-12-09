import { useLang } from '@/i18n'
import type { ListItem } from '@/lib/types'

const DRAFT_LABEL: Record<string, [string, string]> = {
  draft: ['Bản nháp', 'Draft'],
  invited: ['Đã mời, chờ đối tác', 'Invited, waiting'],
  negotiating: ['Đang đàm phán', 'Negotiating'],
  ready: ['Đã ký, chờ tạo escrow', 'Signed, create escrow'],
  submitted: ['Đang lập chỉ mục', 'Awaiting indexing'],
  escrow_created: ['Đã tạo escrow', 'Escrow created'],
  cancelled: ['Đã hủy theo thỏa thuận', 'Cancelled by agreement'],
}

const STAGE_LABEL: Record<string, [string, string]> = {
  funding: ['Đang nạp tiền', 'Funding'],
  active: ['Đang hoạt động', 'Active'],
  overdue: ['Quá hạn, đã khóa', 'Overdue, locked'],
  disputed: ['Tranh chấp, đã khóa', 'Disputed, locked'],
  preliminary_ruling: ['Phán quyết sơ bộ, chờ kháng cáo', 'Preliminary ruling, appeal open'],
  appealed: ['Đang xét kháng cáo', 'Appeal under review'],
  ruled: ['Đã phán quyết', 'Ruled'],
  completed: ['Hoàn tất', 'Completed'],
  settled: ['Đã dàn xếp', 'Settled'],
  expired_unfunded: ['Hết hạn nạp tiền', 'Expired unfunded'],
  cancelled: ['Đã hủy theo thỏa thuận', 'Cancelled by agreement'],
}

const TONE: Record<string, string> = {
  funding: '!bg-[var(--info-bg)] !text-[var(--info)]',
  active: '!bg-[var(--success-bg)] !text-[var(--success)]',
  completed: '!bg-[var(--success-bg)] !text-[var(--success)]',
  settled: '!bg-[var(--success-bg)] !text-[var(--success)]',
  ruled: '!bg-[var(--success-bg)] !text-[var(--success)]',
  preliminary_ruling: '!bg-[var(--warn-bg)] !text-[var(--warn)]',
  appealed: '!bg-[var(--danger-bg)] !text-[var(--danger)]',
  overdue: '!bg-[var(--warn-bg)] !text-[var(--warn)]',
  disputed: '!bg-[var(--danger-bg)] !text-[var(--danger)]',
}

export function StageChip({ item }: { item: ListItem }) {
  const { tr } = useLang()
  const key = item.cancelled ? 'cancelled' : item.kind === 'draft' ? item.status : item.stage
  const labels = (item.kind === 'draft' ? DRAFT_LABEL : STAGE_LABEL)[key]
  return <span className={`chip ${TONE[key] ?? ''}`}>{labels ? tr(labels[0], labels[1]) : key}</span>
}

export function StageLabel({ stage }: { stage: string }) {
  const { tr } = useLang()
  const labels = STAGE_LABEL[stage]
  return <span className={`chip ${TONE[stage] ?? ''}`}>{labels ? tr(labels[0], labels[1]) : stage}</span>
}

export function DraftLabel({ status }: { status: string }) {
  const { tr } = useLang()
  const labels = DRAFT_LABEL[status]
  return <span className="chip">{labels ? tr(labels[0], labels[1]) : status}</span>
}
