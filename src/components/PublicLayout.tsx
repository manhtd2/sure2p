import { Link, NavLink, Outlet, useLocation } from 'react-router-dom'
import { useEffect } from 'react'
import { useLang } from '@/i18n'
import { useSession } from '@/hooks/useSession'
import { MockBanner } from './MockBanner'
import { BrandMark } from './shell/BrandMark'
import { HeaderTools } from './shell/HeaderTools'
import { MobileBar } from './shell/MobileBar'
import { SiteFooter } from './shell/SiteFooter'
import { NetworkChip } from './shell/NetworkChip'

/** Shell for the public, no-login pages: how it works, trust, docs, policies, status. */
export function PublicLayout() {
  const { tr } = useLang()
  const { me, signedIn } = useSession()
  const { pathname } = useLocation()
  useEffect(() => {
    window.scrollTo(0, 0)
  }, [pathname])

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
          <nav className="hidden items-center gap-1 md:flex" aria-label={tr('Điều hướng chính', 'Main')}>
            <NavLink to="/how-it-works" className={link}>{tr('Cách hoạt động', 'How it works')}</NavLink>
            <NavLink to="/trust" className={link}>{tr('Tin cậy', 'Trust')}</NavLink>
            <NavLink to="/docs" className={link}>{tr('Tài liệu', 'Docs')}</NavLink>
            <NavLink to="/faq" className={link}>{tr('Trợ giúp', 'Help')}</NavLink>
          </nav>
          <div className="flex items-center gap-1.5">
            <NetworkChip />
            <HeaderTools signedIn={signedIn} />
            <Link to={signedIn ? '/transactions' : '/sign-in'} className="btn btn-primary !min-h-9 !px-4 text-xs">
              {tr('Mở ứng dụng', 'Open app')}
            </Link>
          </div>
        </div>
        <nav className="flex items-center justify-center gap-1 border-t border-[var(--border)] px-2 py-1 md:hidden" aria-label={tr('Điều hướng', 'Navigate')}>
          <NavLink to="/how-it-works" className={link}>{tr('Cách hoạt động', 'How it works')}</NavLink>
          <NavLink to="/trust" className={link}>{tr('Tin cậy', 'Trust')}</NavLink>
          <NavLink to="/docs" className={link}>{tr('Tài liệu', 'Docs')}</NavLink>
          <NavLink to="/faq" className={link}>{tr('Trợ giúp', 'Help')}</NavLink>
        </nav>
      </header>
      <main id="main" tabIndex={-1} className="mx-auto w-full max-w-[1160px] flex-1 px-3.5 pb-24 pt-6 sm:px-[18px] sm:pb-14 sm:pt-10">
        <Outlet />
      </main>
      <SiteFooter />
      <MobileBar />
    </div>
  )
}
