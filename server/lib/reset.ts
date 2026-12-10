/**
 * Clears test deals from the app's own database. The chain keeps what it holds (nothing can delete onchain data), so
 * after clearing, the indexer moves its cursor to the current head and the cleared deals do not come back.
 * Accounts, linked wallets, sessions and the audit log are kept.
 */
import { audit, dbAll, dbGet, dbRun, dbTx, setState } from '../db.js'
import { env } from '../env.js'
import { publicClient } from '../indexer/index.js'
import { requireChain } from '../../src/onchain-facts.js'

/** Children first, so foreign keys never complain. */
const TABLES = [
  'cancel_requests',
  'file_log',
  'vault_objects',
  'evidence',
  'draft_files',
  'case_notes',
  'settlement_proposals',
  'pending_txs',
  'invitations',
  'agreement_versions',
  'drafts',
  'ruling_decisions',
  'escrows',
  'chain_events',
  'notification_reads',
  'action_previews',
] as const

export function resetAllowed(): boolean {
  return requireChain(env.chainId).isTestnet
}

export async function countTestData(): Promise<Record<string, number>> {
  const out: Record<string, number> = {}
  for (const t of TABLES) {
    const row = await dbGet<{ n: number }>(`SELECT COUNT(*) AS n FROM ${t}`)
    out[t] = Number(row?.n ?? 0)
  }
  return out
}

export async function resetTestData(): Promise<{ deleted: Record<string, number>; cursor: number }> {
  if (!resetAllowed()) throw new Error('Test data can only be cleared on a test network')
  const before = await countTestData()
  const head = await publicClient.getBlock()
  await dbTx(async () => {
    for (const t of TABLES) await dbRun(`DELETE FROM ${t}`)
    await setState('cursor', String(head.number))
    await setState('cursor_hash', head.hash)
  })
  await audit(null, 'admin.reset_test_data', undefined, before)
  return { deleted: before, cursor: Number(head.number) }
}

export async function leftoverAccounts(): Promise<number> {
  const rows = await dbAll<{ n: number }>('SELECT COUNT(*) AS n FROM accounts')
  return Number(rows[0]?.n ?? 0)
}
