import { Link, NavLink, Outlet, useNavigate } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useDisconnect } from 'wagmi'
import { LogOut } from 'lucide-react'
import { useLang } from '@/i18n'
import { useSession } from '@/hooks/useSession'
import { api } from '@/lib/api'
import { shortAddress } from '@/lib/format'
import { MockBanner } from './MockBanner'
import { NotificationBell } from './NotificationBell'
import { ChatWidget } from './ChatWidget'
import { BrandMark } from './shell/BrandMark'
import { HeaderTools } from './shell/HeaderTools'
import { MobileBar } from './shell/MobileBar'
import { SiteFooter } from './shell/SiteFooter'
import { NetworkChip } from './shell/NetworkChip'

export function Layout() {
  const { tr } = useLang()
  const { me, signedIn } = useSession()
  const qc = useQueryClient()
  const navigate = useNavigate()
  const { disconnect } = useDisconnect()
  // The console link only appears for the wallet that holds a ruling role onchain.
  const adminRole = useQuery({
    queryKey: ['admin-me', me?.wallet ?? null],
    queryFn: () => api<{ role: 'arbiter' | 'reviewer' | null; penaltyWallet: boolean; security: boolean }>('/admin/me'),
    enabled: signedIn && Boolean(me?.wallet),
    staleTime: 30_000,
    retry: false,
  }).data
  const hasAdminAccess = Boolean(adminRole?.role || adminRole?.penaltyWallet || adminRole?.security)

  async function signOut() {
    try {
      await api('/auth/logout', { method: 'POST', body: {} })
    } finally {
      disconnect()
      qc.clear()
      void navigate('/')
    }
  }

  const link = ({ isActive }: { isActive: boolean }) => `topnav-link ${isActive ? 'active' : ''}`

  return (
    <div className="flex min-h-dvh flex-col">
      <a href="#main" className="sr-only focus:not-sr-only focus:absolute focus:left-2 focus:top-2 focus:z-50 focus:rounded-lg focus:bg-[var(--surface)] focus:px-3 focus:py-2">
        {tr('Bỏ qua tới nội dung', 'Skip to content')}
      </a>
      <MockBanner otpProvider={me?.otpProvider} />
      <header className="sticky top-0 z-30 border-b border-[var(--border)] bg-[var(--surface)]">
        <div className="mx-auto flex max-w-[1240px] items-center justify-between gap-3 px-4 py-2.5">
          <Link to="/" className="flex items-center gap-2 text-[var(--ink)]" aria-label="sure2p">
            <BrandMark />
            <span className="display text-2xl font-extrabold tracking-tight">sure2p</span>
          </Link>
          <nav className="hidden items-center gap-1 sm:flex" aria-label={tr('Điều hướng chính', 'Main')}>
            <NavLink to="/transactions" end className={link}>{tr('Giao dịch', 'Transactions')}</NavLink>
            <NavLink to="/transactions/new" className={link}>{tr('Tạo mới', 'Create')}</NavLink>
            <NavLink to="/join" className={link}>{tr('Tham gia', 'Join')}</NavLink>
            {signedIn && <NavLink to="/account" className={link}>{tr('Tài khoản', 'Account')}</NavLink>}
            {hasAdminAccess && <NavLink to="/admin" className={link}>Admin</NavLink>}
          </nav>
          <div className="flex items-center gap-1.5">
            <NetworkChip />
            <HeaderTools signedIn={signedIn} />
            {signedIn && <NotificationBell />}
            {signedIn ? (
              <button type="button" onClick={() => void signOut()} className="btn btn-ghost !min-h-9 !px-3 text-xs" title={tr('Đăng xuất', 'Sign out')}>
                <span className="mono">{shortAddress(me?.wallet) === '-' ? tr('Chưa có ví', 'No wallet') : shortAddress(me?.wallet)}</span>
                <LogOut className="size-3.5" />
              </button>
            ) : (
              <Link to="/sign-in" className="btn btn-primary !min-h-9 !px-4 text-xs">{tr('Đăng nhập', 'Sign in')}</Link>
            )}
          </div>
        </div>
      </header>
      <main id="main" tabIndex={-1} className="mx-auto w-full max-w-[1160px] flex-1 px-3.5 pb-24 pt-6 sm:px-[18px] sm:pb-14 sm:pt-10">
        <Outlet />
        {signedIn && <ChatWidget />}
      </main>
      <SiteFooter />
      <MobileBar />
    </div>
  )
}
