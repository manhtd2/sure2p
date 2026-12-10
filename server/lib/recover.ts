/**
 * A draft is marked "submitted" the moment a wallet hands back a createEscrow transaction hash. If that transaction
 * never lands (a wallet RPC that drops it, a revert, a replaced transaction) nothing would ever clear the flag and the
 * deal would wait for an indexer event that cannot come. This checks the chain and puts such a draft back to "ready" so
 * the parties can try again. It only acts when the chain proves the escrow does not exist.
 */
import { audit, dbRun, nowSec } from '../db.js'
import { env } from '../env.js'
import { escrowAbi } from '../../src/shared/escrowAbi.js'
import { publicClient } from '../indexer/index.js'
import { listVersions, touchDraft, type DraftRow } from './deals.js'

/** A transaction nobody can find after this long was dropped (Arc confirms in about a second). */
const DROPPED_AFTER = 120
/** A transaction the node still shows as pending is given much longer. */
const PENDING_GRACE = 600
const MIN_AGE = 20
const lastChecked = new Map<string, number>()

export async function reconcileSubmitted(draft: DraftRow): Promise<DraftRow> {
  if (draft.status !== 'submitted' || !draft.create_tx_hash) return draft
  const now = nowSec()
  const age = now - draft.updated_at
  if (age < MIN_AGE) return draft
  if ((lastChecked.get(draft.id) ?? 0) > now - 10) return draft
  lastChecked.set(draft.id, now)
  try {
    // If the contract already knows one of this draft's agreements, the escrow exists and only the indexer is behind.
    for (const v of await listVersions(draft.id)) {
      if (!v.agreement_hash) continue
      const used = await publicClient.readContract({ address: env.escrow, abi: escrowAbi, functionName: 'usedAgreementHashes', args: [v.agreement_hash as `0x${string}`] })
      if (used) return draft
    }
    const hash = draft.create_tx_hash as `0x${string}`
    const receipt = await publicClient.getTransactionReceipt({ hash }).catch(() => null)
    let reason: string | null = null
    if (receipt) {
      // Mined, but the escrow does not exist: it reverted.
      if (receipt.status !== 'success') reason = 'reverted'
    } else {
      const pending = await publicClient.getTransaction({ hash }).catch(() => null)
      if (!pending && age > DROPPED_AFTER) reason = 'dropped'
      else if (pending && age > PENDING_GRACE) reason = 'stuck'
    }
    if (!reason) return draft
    await touchDraft(draft.id, 'ready')
    await dbRun('UPDATE drafts SET create_tx_hash = NULL WHERE id = ?', draft.id)
    await audit(null, 'draft.submit_recovered', draft.id, { txHash: hash, reason })
    return { ...draft, status: 'ready', create_tx_hash: null, updated_at: nowSec() }
  } catch {
    return draft
  }
}
