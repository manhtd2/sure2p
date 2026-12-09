/**
 * Mutual cancellation. Either party may ask to cancel a deal that has not started, and the other side must accept:
 * - a draft (negotiation, nothing onchain): accepting closes it;
 * - an escrow still inside its funding window (none or one side funded): accepting marks it cancelled in the app.
 * The contract has no early cancel, so a side that already funded gets its money back through the existing
 * "expire unfunded" refund once the funding deadline passes. Nothing here moves funds.
 */
import { z } from 'zod'
import { dbGet, dbRun, nowSec } from '../db.js'
import { env } from '../env.js'
import { HttpError, requireSession, route, type Ctx } from '../http.js'
import { audit } from '../db.js'
import { randomToken } from '../lib/crypto.js'
import { cancelFields, latestRow, type CancelStatus, type CancelScope } from '../lib/cancel.js'
import { escrowAbi } from '../../src/shared/escrowAbi.js'
import { publicClient } from '../indexer/index.js'
import { memberEscrow } from './transactions.js'

const bodySchema = z.object({ op: z.enum(['request', 'accept', 'decline', 'withdraw']), reason: z.string().trim().max(500).optional() })

async function escrowOpen(onChainId: string): Promise<boolean> {
  const e = await publicClient.readContract({ address: env.escrow, abi: escrowAbi, functionName: 'getEscrow', args: [BigInt(onChainId)] })
  return Number(e.state) === 1 && BigInt(nowSec()) < e.fundingDeadline
}

interface Target {
  scope: CancelScope
  ref: string
  role: 'buyer' | 'seller'
  /** Throws unless the deal is still in a state that can be cancelled by agreement. */
  open: () => Promise<void>
}

async function run(ctx: Ctx, t: Target) {
  const s = requireSession(ctx)
  const body = await ctx.body(bodySchema)
  const cur = await latestRow(t.scope, t.ref)
  const now = nowSec()
  const reject = (code: string, message: string) => new HttpError(409, code, message)

  if (body.op === 'request') {
    if (cur?.status === 'pending') throw reject('cancel_already_pending', 'A cancellation request is already waiting for an answer.')
    if (cur?.status === 'accepted') throw reject('deal_cancelled', 'This deal is already cancelled.')
    await t.open()
    const id = randomToken(12)
    await dbRun(
      `INSERT INTO cancel_requests (id, scope, ref, requested_by_role, requested_by_account, reason, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 'pending', ?)`,
      id,
      t.scope,
      t.ref,
      t.role,
      s.accountId,
      body.reason || null,
      now,
    )
    await audit(s.accountId, 'cancel.requested', t.ref, { scope: t.scope, role: t.role })
  } else {
    if (!cur || cur.status !== 'pending') throw reject('no_pending_cancel', 'There is no cancellation request waiting for an answer.')
    if (body.op === 'withdraw') {
      if (cur.requested_by_role !== t.role) throw reject('not_requester', 'Only the side that asked can withdraw the request.')
    } else if (cur.requested_by_role === t.role) {
      throw reject('own_request', 'The other side has to answer your request.')
    }
    if (body.op === 'accept') await t.open()
    const status: CancelStatus = body.op === 'accept' ? 'accepted' : body.op === 'decline' ? 'declined' : 'withdrawn'
    await dbRun('UPDATE cancel_requests SET status = ?, decided_at = ?, decided_by_account = ? WHERE id = ? AND status = ?', status, now, s.accountId, cur.id, 'pending')
    await audit(s.accountId, `cancel.${status}`, t.ref, { scope: t.scope, role: t.role })
  }
  return cancelFields(t.scope, t.ref, t.role)
}

route('POST', '/transactions/:publicId/cancel', async (ctx) => {
  const { row, role } = await memberEscrow(ctx, ctx.params.publicId)
  return run(ctx, {
    scope: 'escrow',
    ref: row.public_id,
    role,
    open: async () => {
      if (row.stage !== 'funding' || !(await escrowOpen(row.on_chain_id))) {
        throw new HttpError(409, 'cancel_not_available', 'This deal can only be cancelled by agreement while it is still waiting for funds.')
      }
    },
  })
})

/** Draft side: called by the drafts route (POST /drafts/:id?action=cancel) with the membership already checked. */
export async function cancelDraft(
  ctx: Ctx,
  draft: { id: string; creator_role: 'buyer' | 'seller'; creator_account: string; counterparty_account: string | null; status: string },
  accountId: string,
) {
  const role: 'buyer' | 'seller' = draft.creator_account === accountId ? draft.creator_role : draft.creator_role === 'buyer' ? 'seller' : 'buyer'
  return run(ctx, {
    scope: 'draft',
    ref: draft.id,
    role,
    open: async () => {
      if (!draft.counterparty_account) {
        throw new HttpError(409, 'cancel_not_available', 'Nobody has joined yet. Delete the draft instead.')
      }
      if (draft.status === 'submitted') throw new HttpError(409, 'cancel_not_available', 'The escrow is being created onchain; wait for it to appear.')
      const escrow = await dbGet(
        `SELECT 1 FROM escrows e JOIN agreement_versions av ON av.agreement_hash = e.agreement_hash
         WHERE av.draft_id = ? AND e.orphaned = 0 AND e.chain_id = ? AND e.contract = ?`,
        draft.id,
        env.chainId,
        env.escrow,
      )
      if (escrow) throw new HttpError(409, 'cancel_not_available', 'The escrow already exists; cancel it from the escrow page.')
    },
  })
}
