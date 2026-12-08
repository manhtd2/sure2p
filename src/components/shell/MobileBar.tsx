import { NavLink } from 'react-router-dom'
import { ArrowUpRight, CircleUser, Home, PlusCircle, Rows3 } from 'lucide-react'
import { useLang } from '@/i18n'

/** The five places that matter, within thumb reach. Shown on phones only. */
export function MobileBar() {
  const { tr } = useLang()
  const items = [
    { to: '/', icon: Home, vi: 'Trang chủ', en: 'Home', end: true },
    { to: '/transactions/new', icon: PlusCircle, vi: 'Tạo', en: 'Create', end: true },
    { to: '/join', icon: ArrowUpRight, vi: 'Tham gia', en: 'Join', end: true },
    { to: '/transactions', icon: Rows3, vi: 'Giao dịch', en: 'Deals', end: true },
    { to: '/account', icon: CircleUser, vi: 'Tài khoản', en: 'Account', end: true },
  ]
  return (
    <nav className="mobilebar" aria-label={tr('Điều hướng trên điện thoại', 'Mobile navigation')}>
      {items.map(({ to, icon: Icon, vi, en, end }) => (
        <NavLink key={to} to={to} end={end} className={({ isActive }) => (isActive ? 'active' : '')}>
          <Icon className="size-5" aria-hidden />
          {tr(vi, en)}
        </NavLink>
      ))}
    </nav>
  )
}
