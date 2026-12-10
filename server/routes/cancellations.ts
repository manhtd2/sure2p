/**
 * Mutual cancellation. Either party may ask to cancel a deal that has not started, and the other side must accept:
 * - a draft (negotiation, nothing onchain): accepting closes it;
 * - an escrow still inside its funding window (none or one side funded): accepting marks it cancelled in the app.
 * The contract has no early cancel, so a side that already funded gets its money back through the existing
 * "expire unfunded" refund once the funding deadline passes. Nothing here moves funds.
 */
import type { Address, Hex } from 'viem'
import { z } from 'zod'
import { dbGet, dbRun, nowSec } from '../db.js'
import { env } from '../env.js'
import { HttpError, requireSession, route, type Ctx } from '../http.js'
import { audit } from '../db.js'
import { randomToken } from '../lib/crypto.js'
import { cancelFields, latestRow, type CancelStatus, type CancelScope } from '../lib/cancel.js'
import { escrowAbi } from '../../src/shared/escrowAbi.js'
import { cancelTypes, eip712Domain } from '../../src/shared/protocol.js'
import { publicClient } from '../indexer/index.js'
import { memberEscrow, type EscrowRow } from './transactions.js'

const hex = z.string().regex(/^0x[0-9a-fA-F]+$/).max(2000)
const bodySchema = z.object({
  op: z.enum(['request', 'accept', 'decline', 'withdraw']),
  reason: z.string().trim().max(500).optional(),
  /** Escrow only: the sender's EIP-712 CancelFunding signature, for request and accept. */
  signature: hex.optional(),
  nonce: z.string().regex(/^\d+$/).optional(),
  deadline: z.number().int().positive().optional(),
})

const MAX_SIGNATURE_LIFETIME = 8 * 86400

interface Target {
  scope: CancelScope
  ref: string
  role: 'buyer' | 'seller'
  /** Draft: throws unless the negotiation can still be cancelled by agreement. */
  open?: () => Promise<void>
  /** Escrow: the row and the signer wallet. Cancelling an escrow takes both sides' signatures and an onchain call. */
  escrow?: { row: EscrowRow; wallet: Address }
}

async function chainEscrow(row: EscrowRow) {
  const id = BigInt(row.on_chain_id)
  const [e, nonce] = await Promise.all([
    publicClient.readContract({ address: env.escrow, abi: escrowAbi, functionName: 'getEscrow', args: [id] }),
    publicClient.readContract({ address: env.escrow, abi: escrowAbi, functionName: 'cancelNonce', args: [id] }),
  ])
  return { e, nonce }
}

async function signatureOk(wallet: Address, target: { escrowId: string; nonce: string; deadline: number; agreementHash: string }, signature: string) {
  return publicClient
    .verifyTypedData({
      address: wallet,
      domain: eip712Domain(env.chainId, env.escrow),
      types: cancelTypes,
      primaryType: 'CancelFunding',
      message: { escrowId: BigInt(target.escrowId), nonce: BigInt(target.nonce), deadline: BigInt(target.deadline), agreementHash: target.agreementHash as Hex },
      signature: signature as Hex,
    })
    .catch(() => false)
}

async function run(ctx: Ctx, t: Target) {
  const s = requireSession(ctx)
  const body = await ctx.body(bodySchema)
  const cur = await latestRow(t.scope, t.ref)
  const now = nowSec()
  const reject = (code: string, message: string) => new HttpError(409, code, message)
  const openEscrow = async () => {
    const { e, nonce } = await chainEscrow(t.escrow!.row)
    if (Number(e.state) !== 1 || BigInt(now) >= e.fundingDeadline) {
      throw reject('cancel_not_available', 'This deal can only be cancelled by agreement while it is still waiting for funds.')
    }
    return { e, nonce }
  }

  if (body.op === 'request') {
    if (cur?.status === 'pending') throw reject('cancel_already_pending', 'A cancellation request is already waiting for an answer.')
    if (cur?.status === 'accepted') throw reject('deal_cancelled', 'This deal is already cancelled.')
    let extra: { escrowId: string | null; agreementHash: string | null; nonce: string | null; deadline: number | null; sig: string | null } = {
      escrowId: null, agreementHash: null, nonce: null, deadline: null, sig: null,
    }
    if (t.escrow) {
      if (!body.signature || body.nonce === undefined || body.deadline === undefined) {
        throw new HttpError(400, 'signature_required', 'Cancelling an escrow needs your wallet signature.')
      }
      const { e, nonce } = await openEscrow()
      if (BigInt(body.nonce) !== nonce) throw reject('signature_stale', 'The cancellation nonce changed. Sign again.')
      if (body.deadline <= now || body.deadline > now + MAX_SIGNATURE_LIFETIME) throw reject('bad_deadline', 'The signature deadline is not acceptable.')
      const target = { escrowId: t.escrow.row.on_chain_id, nonce: body.nonce, deadline: body.deadline, agreementHash: e.agreementHash }
      if (!(await signatureOk(t.escrow.wallet, target, body.signature))) throw new HttpError(400, 'bad_signature', 'The signature does not match your wallet.')
      extra = { escrowId: target.escrowId, agreementHash: target.agreementHash, nonce: target.nonce, deadline: target.deadline, sig: body.signature }
    } else {
      await t.open!()
    }
    const id = randomToken(12)
    await dbRun(
      `INSERT INTO cancel_requests (id, scope, ref, requested_by_role, requested_by_account, reason, status, created_at,
                                    escrow_id, agreement_hash, nonce, deadline, requester_sig)
       VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?, ?)`,
      id, t.scope, t.ref, t.role, s.accountId, body.reason || null, now,
      extra.escrowId, extra.agreementHash, extra.nonce, extra.deadline, extra.sig,
    )
    await audit(s.accountId, 'cancel.requested', t.ref, { scope: t.scope, role: t.role })
  } else {
    if (!cur || cur.status !== 'pending') throw reject('no_pending_cancel', 'There is no cancellation request waiting for an answer.')
    if (body.op === 'withdraw') {
      if (cur.requested_by_role !== t.role) throw reject('not_requester', 'Only the side that asked can withdraw the request.')
    } else if (cur.requested_by_role === t.role) {
      throw reject('own_request', 'The other side has to answer your request.')
    }
    if (body.op === 'accept' && t.escrow) {
      // Accepting an escrow cancellation means signing the same message; the cancel transaction itself is sent from the wallet.
      if (!body.signature) throw new HttpError(400, 'signature_required', 'Cancelling an escrow needs your wallet signature.')
      if (!cur.nonce || !cur.deadline || !cur.agreement_hash || !cur.escrow_id) throw reject('cancel_not_available', 'This request cannot be accepted any more.')
      if (cur.deadline <= now) throw reject('signature_expired', 'The request expired. Ask again.')
      const { nonce } = await openEscrow()
      if (BigInt(cur.nonce) !== nonce) throw reject('signature_stale', 'A side invalidated the signature. Ask again.')
      const target = { escrowId: cur.escrow_id, nonce: cur.nonce, deadline: cur.deadline, agreementHash: cur.agreement_hash }
      if (!(await signatureOk(t.escrow.wallet, target, body.signature))) throw new HttpError(400, 'bad_signature', 'The signature does not match your wallet.')
      await dbRun('UPDATE cancel_requests SET acceptor_sig = ?, decided_by_account = ? WHERE id = ? AND status = ?', body.signature, s.accountId, cur.id, 'pending')
      await audit(s.accountId, 'cancel.signed', t.ref, { scope: t.scope, role: t.role })
      return cancelFields(t.scope, t.ref, t.role)
    }
    if (body.op === 'accept') await t.open!()
    const status: CancelStatus = body.op === 'accept' ? 'accepted' : body.op === 'decline' ? 'declined' : 'withdrawn'
    await dbRun('UPDATE cancel_requests SET status = ?, decided_at = ?, decided_by_account = ? WHERE id = ? AND status = ?', status, now, s.accountId, cur.id, 'pending')
    await audit(s.accountId, `cancel.${status}`, t.ref, { scope: t.scope, role: t.role })
  }
  return cancelFields(t.scope, t.ref, t.role)
}

route('POST', '/transactions/:publicId/cancel', async (ctx) => {
  const { row, role, wallet } = await memberEscrow(ctx, ctx.params.publicId)
  return run(ctx, { scope: 'escrow', ref: row.public_id, role, escrow: { row, wallet } })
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
