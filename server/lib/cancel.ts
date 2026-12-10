/** Reads of the mutual-cancellation table, shared by the views, lists and notifications (no route imports, so no cycles). */
import { dbAll, dbGet } from '../db.js'
import { HttpError } from '../http.js'

export type CancelScope = 'draft' | 'escrow'
export type CancelStatus = 'pending' | 'accepted' | 'declined' | 'withdrawn'

export interface CancelRow {
  id: string
  scope: CancelScope
  ref: string
  requested_by_role: 'buyer' | 'seller'
  requested_by_account: string
  reason: string | null
  status: CancelStatus
  created_at: number
  decided_at: number | null
  escrow_id: string | null
  agreement_hash: string | null
  nonce: string | null
  deadline: number | null
  requester_sig: string | null
  acceptor_sig: string | null
}

/** The message both sides sign to cancel an escrow onchain. */
export interface CancelSignTarget {
  escrowId: string
  nonce: string
  deadline: number
  agreementHash: string
}

export interface CancelView {
  status: CancelStatus
  requestedByRole: 'buyer' | 'seller'
  /** True when the viewer is the one who asked. */
  byMe: boolean
  reason: string | null
  at: number
  decidedAt: number | null
  /** For an escrow request that is still open: what the answering side has to sign. */
  sign: CancelSignTarget | null
  /** Once both sides have signed: everything needed to send the cancel transaction. */
  submit: (CancelSignTarget & { buyerSig: string; sellerSig: string }) | null
}


export async function latestRow(scope: CancelScope, ref: string): Promise<CancelRow | null> {
  return dbGet<CancelRow>('SELECT * FROM cancel_requests WHERE scope = ? AND ref = ? ORDER BY created_at DESC, rowid DESC LIMIT 1', scope, ref)
}

function toView(r: CancelRow, myRole: 'buyer' | 'seller' | 'admin'): CancelView {
  const open = r.scope === 'escrow' && r.status === 'pending' && r.escrow_id && r.nonce && r.deadline && r.agreement_hash
  const sign: CancelSignTarget | null = open ? { escrowId: r.escrow_id!, nonce: r.nonce!, deadline: r.deadline!, agreementHash: r.agreement_hash! } : null
  const buyerSig = r.requested_by_role === 'buyer' ? r.requester_sig : r.acceptor_sig
  const sellerSig = r.requested_by_role === 'buyer' ? r.acceptor_sig : r.requester_sig
  return {
    sign,
    submit: sign && buyerSig && sellerSig ? { ...sign, buyerSig, sellerSig } : null,
    status: r.status,
    requestedByRole: r.requested_by_role,
    byMe: myRole === r.requested_by_role,
    reason: r.reason,
    at: r.created_at,
    decidedAt: r.decided_at,
  }
}

/** What the views attach to a draft or escrow: the latest request (any status) and whether the deal is cancelled. */
export async function cancelFields(scope: CancelScope, ref: string, myRole: 'buyer' | 'seller' | 'admin') {
  const r = await latestRow(scope, ref)
  return { cancel: r ? toView(r, myRole) : null, cancelled: r?.status === 'accepted' }
}

/** Refs (draft ids or escrow public ids) whose latest request was accepted. */
export async function cancelledRefs(scope: CancelScope): Promise<Set<string>> {
  const rows = await dbAll<{ ref: string }>(
    `SELECT c.ref FROM cancel_requests c
     WHERE c.scope = ? AND c.status = 'accepted'
       AND c.created_at = (SELECT MAX(created_at) FROM cancel_requests x WHERE x.scope = c.scope AND x.ref = c.ref)`,
    scope,
  )
  return new Set(rows.map((r) => r.ref))
}

export async function assertDraftNotCancelled(draftId: string): Promise<void> {
  const r = await latestRow('draft', draftId)
  if (r?.status === 'accepted') throw new HttpError(409, 'deal_cancelled', 'Both sides agreed to cancel this deal.')
}

/** Pending requests (for notifications). */
export async function pendingRequests(scope: CancelScope, refs: string[]): Promise<Map<string, CancelRow>> {
  const out = new Map<string, CancelRow>()
  for (const ref of refs) {
    const r = await latestRow(scope, ref)
    if (r?.status === 'pending') out.set(ref, r)
  }
  return out
}

