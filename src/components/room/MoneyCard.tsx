import { useLang } from '@/i18n'
import { usdcWithCommas } from '@/lib/format'
import { roleLabel } from '@/lib/roles'

/** The escrow amounts for one deal: price, both deposits, what each side must fund, and what is really locked. */
export function MoneyCard({
  price,
  buyerDeposit,
  sellerDeposit,
  locked,
  buyerFunded,
  sellerFunded,
  lockedNote,
}: {
  price: bigint
  buyerDeposit: bigint
  sellerDeposit: bigint
  /** What the contract holds for this deal right now. */
  locked: bigint
  buyerFunded?: boolean
  sellerFunded?: boolean
  lockedNote?: string
}) {
  const { tr } = useLang()
  const rows: Array<[string, bigint, string?]> = [
    [tr('Giá hàng', 'Goods price'), price],
    [tr('Cọc người mua (25%, làm tròn lên)', 'Buyer deposit (25%, rounded up)'), buyerDeposit],
    [tr('Cọc người bán (25%, làm tròn lên)', 'Seller deposit (25%, rounded up)'), sellerDeposit],
  ]
  const needs: Array<['buyer' | 'seller', bigint, boolean | undefined]> = [
    ['buyer', price + buyerDeposit, buyerFunded],
    ['seller', sellerDeposit, sellerFunded],
  ]
  const mark = (funded: boolean | undefined) => (funded === undefined ? null : <small className="text-[var(--muted)]">{funded ? tr('đã nạp', 'funded') : tr('chưa nạp', 'not funded')}</small>)
  return (
    <section className="card space-y-3" aria-label={tr('Số tiền ký quỹ', 'Escrow amounts')}>
      <h2 className="display text-lg font-semibold">{tr('Số tiền ký quỹ', 'Escrow amounts')}</h2>
      <dl className="space-y-2 text-sm">
        {rows.map(([label, value]) => (
          <div key={label} className="flex items-baseline justify-between gap-3">
            <dt className="text-[var(--muted)]">{label}</dt>
            <dd className="font-semibold tabular-nums">{usdcWithCommas(value)} USDC</dd>
          </div>
        ))}
      </dl>
      <div className="line" />
      <div className="grid grid-cols-2 gap-3">
        {needs.map(([role, amount, funded]) => (
          <div key={role} className="inner">
            <small className="text-[var(--muted)]">{tr(`${roleLabel(role, tr)} cần nạp`, `${roleLabel(role, tr)} funds`)}</small>
            <div className="amount !text-xl">{usdcWithCommas(amount)}</div>
            {mark(funded)}
          </div>
        ))}
      </div>
      <div className="flex items-baseline justify-between gap-3 border-t border-[var(--border)] pt-3">
        <span className="text-sm font-semibold">{tr('Tiền thực tế đang khóa', 'Actually locked now')}</span>
        <span className="amount !text-xl">{usdcWithCommas(locked)} USDC</span>
      </div>
      {lockedNote && <p className="text-xs text-[var(--muted)]">{lockedNote}</p>}
    </section>
  )
}
