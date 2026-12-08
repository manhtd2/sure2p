import { Link } from 'react-router-dom'
import { ArrowRight, ArrowUpRight, PlusCircle, Rows3, Scale } from 'lucide-react'
import { useLang } from '@/i18n'
import { useSession } from '@/hooks/useSession'

export default function Landing() {
  const { tr } = useLang()
  const { signedIn } = useSession()

  const tiles = [
    { to: signedIn ? '/transactions/new' : '/sign-in', icon: PlusCircle, title: tr('Tạo giao dịch', 'Create a deal'), body: tr('Bắt đầu một thỏa thuận', 'Start a deal') },
    { to: '/join', icon: ArrowUpRight, title: tr('Tham gia', 'Join'), body: tr('Mở lời mời', 'Open an invitation') },
    { to: signedIn ? '/transactions' : '/sign-in', icon: Rows3, title: tr('Giao dịch của tôi', 'My deals'), body: tr('Quản lý ký quỹ', 'Manage escrow') },
  ]
  const steps: Array<[string, string]> = [
    [tr('1. Thỏa thuận', '1. Agree'), tr('Tạo đề xuất, mời đối tác bằng liên kết, mã hoặc QR. Hai bên ký cùng một phiên bản thỏa thuận.', 'Create a proposal and invite the other side by link, code or QR. Both sign the same version of the agreement.')],
    [tr('2. Ký quỹ', '2. Escrow'), tr('Người mua nạp giá hàng cộng cọc 25%, người bán nạp cọc 25%. Giao dịch chỉ bắt đầu khi cả hai đã nạp đủ.', 'The buyer funds the price plus a 25% deposit, the seller funds a 25% deposit. The deal starts only when both are fully in.')],
    [tr('3. Bàn giao', '3. Handover'), tr('Người bán giao hàng ngoài sure2p rồi khai báo. Người mua xác nhận đã nhận, kiểm tra, rồi chấp nhận hàng đúng thỏa thuận.', 'The seller hands over outside sure2p and declares it. The buyer confirms receipt, inspects, then accepts goods that match the agreement.')],
    [tr('4. Nhận tiền', '4. Claim'), tr('Người bán nhận đủ giá, hai bên nhận lại cọc. Mỗi bên tự nhận tiền về ví của mình.', 'The seller gets the full price and both get their deposits back. Each side claims to its own wallet.')],
  ]

  return (
    <div className="space-y-5">
      <section className="hero2 py-3">
        <p className="eyebrow">{tr('SURE2P / TRUNG GIAN GIAO DỊCH', 'SURE2P / P2P ESCROW')}</p>
        <h1 className="display text-balance font-bold">
          {tr('Thỏa thuận rõ ràng.', 'Clear agreements.')}
          <br />
          {tr('Ký quỹ minh bạch.', 'Transparent escrow.')}
        </h1>
        <p className="mt-3 max-w-xl text-pretty text-[var(--muted)]">
          {tr(
            'Thiết lập điều khoản, ký quỹ thông minh và hoàn tất giao dịch trên nền tảng minh bạch.',
            'Set the terms, escrow funds with a smart contract, and settle on a transparent platform.',
          )}
        </p>
      </section>

      <section className="grid gap-3.5 sm:grid-cols-3">
        {tiles.map((t) => (
          <Link key={t.title} to={t.to} className="card actiontile">
            <t.icon className="mb-5 size-7" aria-hidden />
            <h2 className="display text-xl font-semibold">{t.title}</h2>
            <small className="text-[var(--muted)]">{t.body}</small>
          </Link>
        ))}
      </section>

      <section aria-label={tr('Các bước', 'The steps')} className="grid gap-3.5 sm:grid-cols-2 lg:grid-cols-4">
        {steps.map(([t, b]) => (
          <div key={t} className="card">
            <h3 className="display text-base font-semibold">{t}</h3>
            <small className="mt-1 block text-[var(--muted)]">{b}</small>
          </div>
        ))}
      </section>

      <section className="card flex flex-col gap-3 sm:flex-row sm:items-start">
        <Scale className="mt-1 size-5 shrink-0" aria-hidden />
        <div className="text-sm text-[var(--ink-2)]">
          <h2 className="display text-base font-semibold text-[var(--ink)]">{tr('Trước khi ký', 'Before you sign')}</h2>
          <p className="mt-1">
            {tr(
              'Quá hạn hoặc tranh chấp khóa tiền. Không có khoản nào tự động được giải phóng. Mỗi vụ có một vòng kháng nghị trong 72 giờ. Mất khóa ví có thể mất quyền nhận tiền. sure2p không giao hay xác minh hàng hóa.',
              'Overdue or disputed deals lock the funds. Nothing is released automatically. Each case has one 72-hour appeal round. Losing your wallet key can mean losing the right to claim. sure2p does not deliver or verify goods.',
            )}
          </p>
          <Link to="/risk-disclosure" className="mt-2 inline-flex items-center gap-1 font-semibold underline">
            {tr('Cảnh báo rủi ro', 'Risk disclosure')} <ArrowRight className="size-3.5" />
          </Link>
        </div>
      </section>
    </div>
  )
}
