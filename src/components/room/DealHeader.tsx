import type { ReactNode } from 'react'

/** Name, reference, your role and one status label. Nothing else. */
export function DealHeader({ title, reference, role, status }: { title: string; reference: string; role: ReactNode; status: ReactNode }) {
  return (
    <header className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        {status}
        {role}
        <span className="chip mono">{reference}</span>
      </div>
      <h1 className="display text-balance text-3xl font-bold tracking-tight sm:text-4xl">{title}</h1>
    </header>
  )
}
