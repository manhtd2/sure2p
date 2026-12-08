import { useEffect, useState } from 'react'
import { Moon, Search, Sun } from 'lucide-react'
import { useLang } from '@/i18n'
import { useTheme } from '@/hooks/useTheme'
import { CommandPalette } from './CommandPalette'

/** Search (Ctrl or Cmd + K), theme and language. The same three controls in both shells. */
export function HeaderTools({ signedIn }: { signedIn: boolean }) {
  const { lang, setLang, tr } = useLang()
  const { theme, toggle } = useTheme()
  const [open, setOpen] = useState(false)

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setOpen(true)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className="btn btn-ghost !min-h-9 !px-2.5 text-xs sm:!px-3" aria-label={tr('Tìm nhanh (Ctrl+K)', 'Quick search (Ctrl+K)')}>
        <Search className="size-4" />
        <span className="hidden sm:inline">{tr('Tìm', 'Search')}</span>
      </button>
      <button type="button" onClick={toggle} className="btn btn-ghost !min-h-9 !px-2.5" aria-label={theme === 'dark' ? tr('Chuyển sang giao diện sáng', 'Switch to light theme') : tr('Chuyển sang giao diện tối', 'Switch to dark theme')} aria-pressed={theme === 'dark'}>
        {theme === 'dark' ? <Sun className="size-4" /> : <Moon className="size-4" />}
      </button>
      <button type="button" onClick={() => setLang(lang === 'vi' ? 'en' : 'vi')} className="btn btn-ghost !min-h-9 !px-2.5 text-xs" aria-label={tr('Đổi ngôn ngữ', 'Switch language')}>
        {lang === 'vi' ? 'EN' : 'VI'}
      </button>
      <CommandPalette open={open} onClose={() => setOpen(false)} signedIn={signedIn} />
    </>
  )
}
