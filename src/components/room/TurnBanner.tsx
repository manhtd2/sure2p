import { Hourglass, UserRound } from 'lucide-react'
import { useLang } from '@/i18n'
import type { Turn } from '@/lib/turn'

/** One sentence above the actions: it is your move, or you are waiting for someone, and for what. */
export function TurnBanner({ turn }: { turn: Turn | null }) {
  const { tr } = useLang()
  if (!turn) return null
  return (
    <section
      className={`card flex items-start gap-3 ${turn.mine ? '!border-[var(--ink)]' : ''}`}
      aria-live="polite"
      aria-label={tr('Bước hiện tại', 'Current step')}
    >
      <span className={`mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-full ${turn.mine ? 'bg-[var(--accent)] text-white' : 'bg-[var(--soft)] text-[var(--muted)]'}`}>
        {turn.mine ? <UserRound className="size-4" aria-hidden /> : <Hourglass className="size-4" aria-hidden />}
      </span>
      <div className="min-w-0">
        <p className="eyebrow !mb-0.5">{turn.mine ? tr('Đến lượt bạn', 'Your turn') : tr('Đang chờ', 'Waiting')}</p>
        <p className="display text-lg font-semibold">{turn.verb}</p>
        {turn.detail && <p className="mt-0.5 text-sm text-[var(--muted)]">{turn.detail}</p>}
      </div>
    </section>
  )
}
