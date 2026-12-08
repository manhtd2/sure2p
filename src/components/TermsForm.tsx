import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { FileUp, Loader2, X } from 'lucide-react'
import { useLang } from '@/i18n'
import { parseUsdc } from '@/onchain-money'
import { dealTermsSchema, handoverDeadlineError } from '@/shared/validation'
import { DEFAULT_INSPECTION_SECONDS, DEFAULT_RESPONSE_SECONDS, type AttachmentRef, type DealTerms } from '@/shared/protocol'
import { ATTACHMENT_MAX_BYTES, ATTACHMENT_MAX_FILES, FILE_ACCEPT, mimeForFilename } from '@/shared/files'
import { formatBytes, refForFile } from '@/lib/attachments'
import { fromLocalInput, toLocalInput, usdc } from '@/lib/format'
import { AmountBreakdown } from './AmountBreakdown'

interface Props {
  initial?: DealTerms
  submitLabel: string
  busy?: boolean
  /** `files` are new description files the caller must upload after saving. */
  onSubmit: (terms: DealTerms, files: File[]) => void
  leading?: ReactNode
  /** Only the Buyer may attach description files. Without it, existing attachments are kept as they are. */
  canAttach?: boolean
  /** Reports the parsed price so a page can show a live summary next to the form. */
  onPriceUnits?: (units: bigint) => void
  /** Hide the built-in split when the page already shows one. */
  hideBreakdown?: boolean
}

function safeParseUsdc(value: string): bigint {
  try {
    return value.trim() === '' ? 0n : parseUsdc(value)
  } catch {
    return 0n
  }
}

/** Friendly per-field messages, so a failed submit points at the exact field instead of a generic "fill everything" line. */
function fieldMessage(field: string, tr: (vi: string, en: string) => string): string {
  switch (field) {
    case 'title':
      return tr('Tên hàng cần ít nhất 3 ký tự.', 'Title needs at least 3 characters.')
    case 'description':
      return tr('Mô tả cần ít nhất 10 ký tự.', 'Description needs at least 10 characters.')
    case 'quantity':
      return tr('Nhập số lượng.', 'Enter a quantity.')
    case 'acceptanceCriteria':
      return tr('Tiêu chí cần ít nhất 5 ký tự.', 'Criteria need at least 5 characters.')
    case 'deliveryChannel':
      return tr('Kênh giao hàng cần ít nhất 2 ký tự.', 'Delivery channel needs at least 2 characters.')
    case 'priceUnits':
      return tr('Giá phải lớn hơn 0.', 'Price must be greater than zero.')
    case 'handoverDeadline':
      return tr('Hạn bàn giao không hợp lệ.', 'Handover deadline is invalid.')
    case 'buyerResponseSeconds':
      return tr('Thời gian phản hồi phải từ 1 giờ đến 30 ngày.', 'Response time must be between 1 hour and 30 days.')
    case 'inspectionSeconds':
      return tr('Thời gian kiểm tra phải từ 1 giờ đến 30 ngày.', 'Inspection time must be between 1 hour and 30 days.')
    default:
      return tr('Trường này chưa hợp lệ.', 'This field is invalid.')
  }
}

/** Zod field name -> form field key used for the inline error display. */
const FIELD_KEY: Record<string, string> = {
  title: 'title',
  description: 'description',
  quantity: 'quantity',
  acceptanceCriteria: 'criteria',
  deliveryChannel: 'channel',
  priceUnits: 'price',
  handoverDeadline: 'deadline',
  buyerResponseSeconds: 'responseH',
  inspectionSeconds: 'inspectH',
}

export function TermsForm({ initial, submitLabel, busy, onSubmit, leading, canAttach = false, onPriceUnits, hideBreakdown = false }: Props) {
  const { tr } = useLang()
  const [title, setTitle] = useState(initial?.title ?? '')
  const [description, setDescription] = useState(initial?.description ?? '')
  const [quantity, setQuantity] = useState(initial?.quantity ?? '1')
  const [criteria, setCriteria] = useState(initial?.acceptanceCriteria ?? '')
  const [channel, setChannel] = useState(initial?.deliveryChannel ?? '')
  const [price, setPrice] = useState(initial ? usdc(initial.priceUnits) : '')
  const [deadline, setDeadline] = useState(() => toLocalInput(initial?.handoverDeadline ?? Math.floor(Date.now() / 1000) + 7 * 86400))
  const [responseH, setResponseH] = useState(String((initial?.buyerResponseSeconds ?? DEFAULT_RESPONSE_SECONDS) / 3600))
  const [inspectH, setInspectH] = useState(String((initial?.inspectionSeconds ?? DEFAULT_INSPECTION_SECONDS) / 3600))
  const [keptRefs, setKeptRefs] = useState<AttachmentRef[]>(initial?.attachments ?? [])
  const [newFiles, setNewFiles] = useState<File[]>([])
  const [fileError, setFileError] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({})

  const priceUnits = useMemo(() => safeParseUsdc(price), [price])
  const priceInvalid = price.trim() !== '' && priceUnits === 0n
  useEffect(() => {
    onPriceUnits?.(priceUnits)
  }, [priceUnits, onPriceUnits])

  function clearField(key: string) {
    setFieldErrors((prev) => {
      if (!(key in prev)) return prev
      const next = { ...prev }
      delete next[key]
      return next
    })
  }

  function addFiles(list: FileList | null) {
    if (!list) return
    setFileError(null)
    const next = [...newFiles]
    for (const f of Array.from(list)) {
      if (!mimeForFilename(f.name)) {
        setFileError(tr(`Không nhận định dạng của "${f.name}". Dùng Excel, Word, PDF, TXT, CSV hoặc ảnh.`, `"${f.name}" is not an accepted type. Use Excel, Word, PDF, TXT, CSV or an image.`))
        continue
      }
      if (f.size === 0 || f.size > ATTACHMENT_MAX_BYTES) {
        setFileError(tr(`"${f.name}" phải nhỏ hơn ${formatBytes(ATTACHMENT_MAX_BYTES)}.`, `"${f.name}" must be smaller than ${formatBytes(ATTACHMENT_MAX_BYTES)}.`))
        continue
      }
      if (keptRefs.length + next.length >= ATTACHMENT_MAX_FILES) {
        setFileError(tr(`Tối đa ${ATTACHMENT_MAX_FILES} file.`, `At most ${ATTACHMENT_MAX_FILES} files.`))
        break
      }
      next.push(f)
    }
    setNewFiles(next)
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    setError(null)
    setFieldErrors({})
    const handoverDeadline = fromLocalInput(deadline)
    // Hash the new files in the browser. The hashes go into the terms both sides sign.
    const chosen = canAttach ? newFiles : []
    const newRefs: AttachmentRef[] = []
    for (const f of chosen) {
      const ref = await refForFile(f)
      if (ref) newRefs.push(ref)
    }
    const attachments = canAttach ? [...keptRefs, ...newRefs] : (initial?.attachments ?? [])
    if (new Set(attachments.map((a) => a.sha256)).size !== attachments.length) {
      setFileError(tr('Có file bị chọn trùng nhau.', 'The same file was selected twice.'))
      return
    }
    const candidate = {
      title,
      description,
      quantity,
      acceptanceCriteria: criteria,
      deliveryChannel: channel,
      priceUnits: priceUnits.toString(),
      handoverDeadline,
      buyerResponseSeconds: Math.round(Number(responseH) * 3600),
      inspectionSeconds: Math.round(Number(inspectH) * 3600),
      ...(attachments.length > 0 ? { attachments } : {}),
    }
    const parsed = dealTermsSchema.safeParse(candidate)
    if (!parsed.success) {
      const errs: Record<string, string> = {}
      for (const issue of parsed.error.issues) {
        const zodField = String(issue.path[0] ?? '')
        const key = FIELD_KEY[zodField] ?? zodField
        if (key && !errs[key]) errs[key] = fieldMessage(zodField, tr)
      }
      setFieldErrors(errs)
      setError(tr('Kiểm tra các trường tô đỏ bên dưới.', 'Check the highlighted fields below.'))
      return
    }
    if (handoverDeadlineError(handoverDeadline, Math.floor(Date.now() / 1000))) {
      setFieldErrors({ deadline: tr('Hạn bàn giao phải cách hiện tại ít nhất 25 giờ vì escrow cần 24 giờ để nạp tiền.', 'The handover deadline must be at least 25 hours away because funding takes up to 24 hours.') })
      setError(tr('Kiểm tra các trường tô đỏ bên dưới.', 'Check the highlighted fields below.'))
      return
    }
    onSubmit(parsed.data, chosen)
  }

  const err = (key: string) => fieldErrors[key]
  const fieldClass = (key: string) => `field ${err(key) ? '!border-[var(--danger)]' : ''}`

  return (
    <form onSubmit={(e) => void submit(e)} className="space-y-4">
      {leading}
      <fieldset className="inner space-y-4 !p-4 sm:!p-5">
        <legend className="eyebrow !mb-0 px-1">1. {tr('Hàng hóa', 'Goods')}</legend>
        <p className="-mt-2 text-xs text-[var(--muted)]">{tr('Tên, mô tả và số lượng hàng hóa hoặc dịch vụ.', 'Name, description and quantity of the goods or service.')}</p>
      <div>
        <label className="label" htmlFor="t-title">{tr('Tên hàng hóa hoặc dịch vụ', 'Goods or service title')}</label>
        <input id="t-title" className={fieldClass('title')} maxLength={120} minLength={3} required value={title} onChange={(e) => { setTitle(e.target.value); clearField('title') }} placeholder={tr('Ví dụ: Bộ file thiết kế logo', 'e.g. Logo design file set')} />
        {err('title') && <p className="mt-1 text-xs text-[var(--danger)]">{err('title')}</p>}
      </div>
      <div>
        <label className="label" htmlFor="t-desc">{tr('Mô tả chi tiết', 'Detailed description')}</label>
        <textarea id="t-desc" className={`${fieldClass('description')} min-h-24`} maxLength={2000} minLength={10} required value={description} onChange={(e) => { setDescription(e.target.value); clearField('description') }} />
        {err('description') && <p className="mt-1 text-xs text-[var(--danger)]">{err('description')}</p>}
        <p className="mt-1 text-xs text-[var(--subtle)]">{tr('Không ghi mật khẩu, khóa bản quyền hay thông tin truy cập bí mật vào đây.', 'Never put passwords, license keys or secret access details here.')}</p>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label className="label" htmlFor="t-qty">{tr('Số lượng', 'Quantity')}</label>
          <input id="t-qty" className={fieldClass('quantity')} maxLength={40} required value={quantity} onChange={(e) => { setQuantity(e.target.value); clearField('quantity') }} />
          {err('quantity') && <p className="mt-1 text-xs text-[var(--danger)]">{err('quantity')}</p>}
        </div>
      </div>
      {(canAttach || keptRefs.length > 0) && (
        <div className="space-y-2">
          <div className="label">{tr('Tài liệu mô tả hàng cần mua (tùy chọn)', 'Description files for the goods (optional)')}</div>
          <p className="text-xs text-[var(--subtle)]">
            {tr(`Excel, Word, PDF, TXT, CSV hoặc ảnh, tối đa ${ATTACHMENT_MAX_FILES} file, mỗi file dưới ${formatBytes(ATTACHMENT_MAX_BYTES)}. Sau khi hai bên ký và nạp tiền, các file này bị khóa làm bằng chứng đối chiếu khi có tranh chấp. Đừng đưa thông tin bí mật vào.`, `Excel, Word, PDF, TXT, CSV or images, up to ${ATTACHMENT_MAX_FILES} files under ${formatBytes(ATTACHMENT_MAX_BYTES)} each. Once both sides sign and fund, these files are locked as evidence for any dispute. Do not include secrets.`)}
          </p>
          <ul className="space-y-1.5">
            {keptRefs.map((r) => (
              <li key={r.sha256} className="inner flex items-center justify-between gap-2 p-2 text-sm">
                <span className="truncate">{r.name} <span className="text-xs text-[var(--muted)]">{formatBytes(r.size)}</span></span>
                {canAttach && (
                  <button type="button" className="btn btn-ghost !min-h-8 !px-2" aria-label={tr('Bỏ file', 'Remove file')} onClick={() => setKeptRefs((prev) => prev.filter((x) => x.sha256 !== r.sha256))}><X className="size-3.5" /></button>
                )}
              </li>
            ))}
            {newFiles.map((f, i) => (
              <li key={`${f.name}-${f.size}-${i}`} className="inner flex items-center justify-between gap-2 p-2 text-sm">
                <span className="truncate">{f.name} <span className="text-xs text-[var(--muted)]">{formatBytes(f.size)}</span></span>
                <button type="button" className="btn btn-ghost !min-h-8 !px-2" aria-label={tr('Bỏ file', 'Remove file')} onClick={() => setNewFiles((prev) => prev.filter((_, j) => j !== i))}><X className="size-3.5" /></button>
              </li>
            ))}
          </ul>
          {canAttach && (
            <label className="btn btn-ghost w-full cursor-pointer">
              <FileUp className="size-4" /> {tr('Chọn file', 'Choose files')}
              <input type="file" className="sr-only" multiple accept={FILE_ACCEPT} onChange={(e) => { addFiles(e.target.files); e.target.value = '' }} />
            </label>
          )}
          {fileError && <p className="text-xs text-[var(--danger)]" role="alert">{fileError}</p>}
        </div>
      )}
      </fieldset>
      <fieldset className="inner space-y-4 !p-4 sm:!p-5">
        <legend className="eyebrow !mb-0 px-1">2. {tr('Tiêu chí nghiệm thu', 'Acceptance criteria')}</legend>
        <p className="-mt-2 text-xs text-[var(--muted)]">{tr('Thế nào là giao đạt yêu cầu. Người mua dựa vào đây để chấp nhận hoặc mở tranh chấp.', 'What counts as delivered correctly. The buyer accepts or disputes against this.')}</p>
      <div>
        <label className="label" htmlFor="t-criteria">{tr('Tiêu chí chất lượng và nghiệm thu', 'Quality and acceptance criteria')}</label>
        <textarea id="t-criteria" className={`${fieldClass('criteria')} min-h-20`} maxLength={1000} minLength={5} required value={criteria} onChange={(e) => { setCriteria(e.target.value); clearField('criteria') }} />
        {err('criteria') && <p className="mt-1 text-xs text-[var(--danger)]">{err('criteria')}</p>}
      </div>
      </fieldset>
      <fieldset className="inner space-y-4 !p-4 sm:!p-5">
        <legend className="eyebrow !mb-0 px-1">3. {tr('Kênh bàn giao', 'Handover channel')}</legend>
        <p className="-mt-2 text-xs text-[var(--muted)]">{tr('Hàng được giao ngoài sure2p. Mô tả kênh hai bên đã thống nhất.', 'Goods are delivered outside sure2p. Describe the channel you both agreed on.')}</p>
      <div>
          <label className="label" htmlFor="t-channel">{tr('Kênh giao hàng (mô tả)', 'Delivery channel (description)')}</label>
          <input id="t-channel" className={fieldClass('channel')} maxLength={200} minLength={2} required value={channel} onChange={(e) => { setChannel(e.target.value); clearField('channel') }} placeholder={tr('Email, tin nhắn, tải xuống...', 'Email, message, download...')} />
          {err('channel') && <p className="mt-1 text-xs text-[var(--danger)]">{err('channel')}</p>}
      </div>
      </fieldset>
      <fieldset className="inner space-y-4 !p-4 sm:!p-5">
        <legend className="eyebrow !mb-0 px-1">4. {tr('Giá', 'Price')}</legend>
        <p className="-mt-2 text-xs text-[var(--muted)]">{tr('Chỉ nhập giá hàng. Cọc 25% mỗi bên được tính tự động và hiện ở khung tóm tắt.', 'Enter the goods price only. The 25% deposit for each side is computed for you.')}</p>
        <label className="label" htmlFor="t-price">{tr('Giá thỏa thuận (USDC)', 'Agreed price (USDC)')}</label>
        <input id="t-price" className={`${fieldClass('price')} display !text-2xl font-bold tabular-nums`} inputMode="decimal" required value={price} onChange={(e) => { const v = e.target.value.replace(/[^0-9.]/g, ''); if (/^\d*\.?\d{0,6}$/.test(v)) setPrice(v); clearField('price') }} placeholder="0.00" />
        {priceInvalid && <p className="mt-1 text-xs text-[var(--danger)]">{tr('Nhập số hợp lệ, tối đa 6 chữ số thập phân.', 'Enter a valid number with at most 6 decimals.')}</p>}
        {err('price') && <p className="mt-1 text-xs text-[var(--danger)]">{err('price')}</p>}
        {!hideBreakdown && <div className="mt-3"><AmountBreakdown priceUnits={priceUnits} /></div>}
      
      </fieldset>
      <fieldset className="inner space-y-4 !p-4 sm:!p-5">
        <legend className="eyebrow !mb-0 px-1">5. {tr('Thời hạn', 'Deadlines')}</legend>
        <p className="-mt-2 text-xs text-[var(--muted)]">{tr('Quá các mốc này giao dịch bị khóa, không tự động trả tiền.', 'Passing these deadlines locks the deal; it never pays out automatically.')}</p>
      <div className="grid gap-4 sm:grid-cols-3">
        <div className="sm:col-span-1">
          <label className="label" htmlFor="t-deadline">{tr('Hạn bàn giao', 'Handover deadline')}</label>
          <input id="t-deadline" type="datetime-local" className={fieldClass('deadline')} required value={deadline} onChange={(e) => { setDeadline(e.target.value); clearField('deadline') }} />
          {err('deadline') && <p className="mt-1 text-xs text-[var(--danger)]">{err('deadline')}</p>}
        </div>
        <div>
          <label className="label" htmlFor="t-resp">{tr('Người mua phản hồi (giờ)', 'Buyer response (hours)')}</label>
          <input id="t-resp" className={fieldClass('responseH')} tabular-nums inputMode="decimal" required value={responseH} onChange={(e) => { setResponseH(e.target.value.replace(/[^0-9.]/g, '')); clearField('responseH') }} />
          {err('responseH') && <p className="mt-1 text-xs text-[var(--danger)]">{err('responseH')}</p>}
        </div>
        <div>
          <label className="label" htmlFor="t-insp">{tr('Thời gian kiểm tra (giờ)', 'Inspection (hours)')}</label>
          <input id="t-insp" className={fieldClass('inspectH')} tabular-nums inputMode="decimal" required value={inspectH} onChange={(e) => { setInspectH(e.target.value.replace(/[^0-9.]/g, '')); clearField('inspectH') }} />
          {err('inspectH') && <p className="mt-1 text-xs text-[var(--danger)]">{err('inspectH')}</p>}
        </div>
      </div>
      <p className="text-xs text-[var(--subtle)]">
        {tr('Giờ hiển thị theo múi giờ của trình duyệt. Quá các mốc này giao dịch bị khóa, không tự động trả tiền.', "Times use your browser's timezone. Passing these deadlines locks the deal; it never pays out automatically.")}
      </p>
      </fieldset>
      {error && <p className="text-sm text-[var(--danger)]" role="alert">{error}</p>}
      <button type="submit" className="btn btn-primary w-full" disabled={busy}>
        {busy ? <Loader2 className="size-4 animate-spin" /> : submitLabel}
      </button>
    </form>
  )
}
