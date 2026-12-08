import { NETWORK } from '@/lib/network'
import { Link } from 'react-router-dom'
import { useLang } from '@/i18n'
import { BrandMark } from './BrandMark'

type Group = { title: [string, string]; links: Array<[string, string, string]> }

const GROUPS: Group[] = [
  { title: ['Sản phẩm', 'Product'], links: [['/how-it-works', 'Cách hoạt động', 'How it works'], ['/fees', 'Phí', 'Fees'], ['/transactions/new', 'Tạo giao dịch', 'Create a deal']] },
  { title: ['Tìm hiểu', 'Learn'], links: [['/docs', 'Tài liệu', 'Docs'], ['/faq', 'Hỏi đáp', 'FAQ'], ['/contact', 'Liên hệ', 'Contact']] },
  { title: ['Minh bạch', 'Transparency'], links: [['/trust', 'Tin cậy', 'Trust'], ['/status', 'Trạng thái', 'Status'], ['/security', 'Bảo mật', 'Security']] },
  {
    title: ['Pháp lý', 'Legal'],
    links: [
      ['/privacy', 'Riêng tư', 'Privacy'],
      ['/terms', 'Điều khoản', 'Terms'],
      ['/risk-disclosure', 'Cảnh báo rủi ro', 'Risk disclosure'],
      ['/dispute-policy', 'Chính sách tranh chấp', 'Dispute policy'],
      ['/evidence-policy', 'Chính sách bằng chứng', 'Evidence policy'],
    ],
  },
  { title: ['Cập nhật', 'Updates'], links: [['/changelog', 'Nhật ký thay đổi', 'Changelog']] },
]

/** The same dark footer on every page, public or signed in. */
export function SiteFooter() {
  const { tr } = useLang()
  return (
    <footer className="bg-[var(--footer-bg)] px-4 pb-24 pt-8 text-[#e2e2e0] sm:pb-10">
      <div className="mx-auto max-w-[1160px]">
        <Link to="/" className="inline-flex items-center gap-2 text-white">
          <BrandMark className="h-6 w-4" />
          <span className="display text-lg font-extrabold tracking-tight">sure2p</span>
        </Link>
        <div className="my-5 grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-5">
          {GROUPS.map((g) => (
            <div key={g.title[0]}>
              <strong className="text-sm text-white">{tr(...g.title)}</strong>
              <ul className="mt-1">
                {g.links.map(([to, vi, en]) => (
                  <li key={to}>
                    <Link to={to} className="block py-1 text-[13px] text-[#b8bdc5] hover:text-white hover:underline">
                      {tr(vi, en)}
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
        <p className="text-xs text-[#b8bdc5]">
          {tr(
            `sure2p đang chạy trên ${NETWORK.name}${NETWORK.isTestnet ? ' (tiền thử nghiệm)' : ''}. Giao hàng diễn ra ngoài sure2p; sure2p không giao, lưu hay xác minh hàng hóa.`,
            `sure2p is running on ${NETWORK.name}${NETWORK.isTestnet ? ' (test money)' : ''}. Goods are exchanged outside sure2p; sure2p does not deliver, store or verify them.`,
          )}
        </p>
      </div>
    </footer>
  )
}
