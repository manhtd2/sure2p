/**
 * Tidying your own list. A draft nobody joined can really be deleted. A finished or cancelled deal lives onchain and
 * cannot be deleted, so it is only hidden from YOUR list (and can be brought back). A deal that still has money waiting
 * for you to claim is never hidden. Everything is decided here from the real state; the browser only names what it wants.
 */
import { z } from 'zod'
import { dbAll, dbRun, nowSec } from '../db.js'
import { env } from '../env.js'
import { HttpError, callRoute, rateLimit, requireSession, route, type Ctx } from '../http.js'
import { cancelledRefs } from '../lib/cancel.js'
import { escrowAbi } from '../../src/shared/escrowAbi.js'
import { publicClient } from '../indexer/index.js'
import type { EscrowRow } from './transactions.js'

export type Category = 'drafts_unjoined' | 'completed' | 'closed' | 'stale_drafts'
type Scope = 'draft' | 'escrow'
interface Candidate {
  scope: Scope
  ref: string
  category: Category
  action: 'delete' | 'hide'
  /** Why it must stay for now, when it must. */
  blocked?: 'funds_waiting'
}

const STALE_AFTER = 7 * 86400

interface DraftLite {
  id: string
  creator_account: string
  counterparty_account: string | null
  status: string
  updated_at: number
}

export async function hiddenRefs(accountId: string): Promise<{ draft: Set<string>; escrow: Set<string> }> {
  const rows = await dbAll<{ scope: Scope; ref: string }>('SELECT scope, ref FROM hidden_items WHERE account_id = ?', accountId)
  return { draft: new Set(rows.filter((r) => r.scope === 'draft').map((r) => r.ref)), escrow: new Set(rows.filter((r) => r.scope === 'escrow').map((r) => r.ref)) }
}

async function myWallets(accountId: string): Promise<string[]> {
  return (await dbAll<{ address: string }>('SELECT address FROM wallet_links WHERE account_id = ?', accountId)).map((w) => w.address)
}

async function fundsWaiting(row: EscrowRow, wallets: string[]): Promise<boolean> {
  const mine = wallets.filter((w) => w.toLowerCase() === row.buyer_wallet.toLowerCase() || w.toLowerCase() === row.seller_wallet.toLowerCase())
  for (const w of mine) {
    const owed = await publicClient.readContract({ address: env.escrow, abi: escrowAbi, functionName: 'claimable', args: [BigInt(row.on_chain_id), w as `0x${string}`] })
    if (owed > 0n) return true
  }
  return false
}

/** Everything this account could tidy right now, with the action that applies to each. Hidden items are not offered again. */
export async function collectCandidates(accountId: string): Promise<Candidate[]> {
  const out: Candidate[] = []
  const hidden = await hiddenRefs(accountId)
  const now = nowSec()
  const cancelledDrafts = await cancelledRefs('draft')

  const drafts = await dbAll<DraftLite>(
    'SELECT id, creator_account, counterparty_account, status, updated_at FROM drafts WHERE creator_account = ? OR counterparty_account = ?',
    accountId,
    accountId,
  )
  for (const d of drafts) {
    if (hidden.draft.has(d.id) || d.status === 'submitted') continue
    const linked = await dbAll<{ n: number }>('SELECT COUNT(*) AS n FROM escrows e JOIN agreement_versions av ON av.agreement_hash = e.agreement_hash WHERE av.draft_id = ? AND e.orphaned = 0', d.id)
    if ((linked[0]?.n ?? 0) > 0) continue // it lives on as an escrow
    if (!d.counterparty_account && d.creator_account === accountId) out.push({ scope: 'draft', ref: d.id, category: 'drafts_unjoined', action: 'delete' })
    else if (cancelledDrafts.has(d.id)) out.push({ scope: 'draft', ref: d.id, category: 'closed', action: 'hide' })
    else if (d.counterparty_account && d.status !== 'ready' && d.updated_at < now - STALE_AFTER) out.push({ scope: 'draft', ref: d.id, category: 'stale_drafts', action: 'hide' })
  }

  const wallets = await myWallets(accountId)
  if (wallets.length > 0) {
    const marks = wallets.map(() => '?').join(',')
    const rows = await dbAll<EscrowRow>(
      `SELECT * FROM escrows WHERE orphaned = 0 AND chain_id = ? AND contract = ?
       AND stage IN ('completed','settled','ruled','expired_unfunded','cancelled')
       AND (buyer_wallet IN (${marks}) OR seller_wallet IN (${marks}))`,
      env.chainId,
      env.escrow,
      ...wallets,
      ...wallets,
    )
    for (const r of rows) {
      if (hidden.escrow.has(r.public_id)) continue
      const category: Category = r.stage === 'expired_unfunded' || r.stage === 'cancelled' ? 'closed' : 'completed'
      const waiting = await fundsWaiting(r, wallets)
      out.push({ scope: 'escrow', ref: r.public_id, category, action: 'hide', ...(waiting ? { blocked: 'funds_waiting' as const } : {}) })
    }
  }
  return out
}

route('GET', '/cleanup', async (ctx) => {
  const s = requireSession(ctx)
  const all = await collectCandidates(s.accountId)
  const categories: Record<Category, { count: number; blocked: number }> = {
    drafts_unjoined: { count: 0, blocked: 0 },
    completed: { count: 0, blocked: 0 },
    closed: { count: 0, blocked: 0 },
    stale_drafts: { count: 0, blocked: 0 },
  }
  for (const c of all) {
    if (c.blocked) categories[c.category].blocked++
    else categories[c.category].count++
  }
  const hidden = await hiddenRefs(s.accountId)
  return { categories, hiddenCount: hidden.draft.size + hidden.escrow.size, items: all.map((c) => ({ scope: c.scope, ref: c.ref, category: c.category, action: c.action, blocked: c.blocked ?? null })) }
})

const itemSchema = z.object({ scope: z.enum(['draft', 'escrow']), ref: z.string().min(1).max(64) })
const bodySchema = z.union([
  z.object({ action: z.literal('run'), category: z.enum(['drafts_unjoined', 'completed', 'closed', 'stale_drafts']) }),
  z.object({ action: z.enum(['hide', 'delete']), items: z.array(itemSchema).min(1).max(200) }),
  z.object({ action: z.literal('restore'), items: z.array(itemSchema).min(1).max(200) }),
  z.object({ action: z.literal('restore_all') }),
])

async function apply(ctx: Ctx, accountId: string, c: Candidate): Promise<void> {
  if (c.action === 'delete') {
    await callRoute(ctx, 'POST', `/drafts/${c.ref}?action=delete`, {})
    return
  }
  await dbRun('INSERT OR IGNORE INTO hidden_items (account_id, scope, ref, at) VALUES (?, ?, ?, ?)', accountId, c.scope, c.ref, nowSec())
}

route('POST', '/cleanup', async (ctx) => {
  const s = requireSession(ctx)
  rateLimit(`cleanup:${s.accountId}`, 30, 600)
  const body = await ctx.body(bodySchema)

  if (body.action === 'restore_all') {
    await dbRun('DELETE FROM hidden_items WHERE account_id = ?', s.accountId)
    return { done: 0, skipped: 0 }
  }
  if (body.action === 'restore') {
    for (const i of body.items) await dbRun('DELETE FROM hidden_items WHERE account_id = ? AND scope = ? AND ref = ?', s.accountId, i.scope, i.ref)
    return { done: body.items.length, skipped: 0 }
  }

  const all = await collectCandidates(s.accountId)
  const wanted =
    body.action === 'run'
      ? all.filter((c) => c.category === body.category)
      : body.items.map((i) => {
          const hit = all.find((c) => c.scope === i.scope && c.ref === i.ref && c.action === body.action)
          if (!hit) throw new HttpError(409, 'not_eligible', 'This item cannot be removed right now.')
          return hit
        })
  let done = 0
  let skipped = 0
  for (const c of wanted) {
    if (c.blocked) {
      skipped++
      if (body.action !== 'run') throw new HttpError(409, c.blocked, 'There is still money waiting for you to claim on this deal.')
      continue
    }
    await apply(ctx, s.accountId, c)
    done++
  }
  return { done, skipped }
})
