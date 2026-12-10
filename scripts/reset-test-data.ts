/**
 * Clears test deals from the app database (drafts, invitations, escrows, evidence, notifications). Test networks only.
 * Dry run by default: prints what would be deleted. Add --yes to do it.
 *
 *   bun run scripts/reset-test-data.ts            # preview
 *   bun run scripts/reset-test-data.ts --yes      # delete
 *
 * It uses the same database settings as the server (TURSO_DATABASE_URL and TURSO_AUTH_TOKEN, or the local file).
 * Accounts, linked wallets and the audit log stay. Anything onchain stays onchain; the indexer just stops listing it.
 */
import { countTestData, resetAllowed, resetTestData } from '../server/lib/reset'

if (!resetAllowed()) {
  console.error('Refusing: this build does not target a test network.')
  process.exit(1)
}
const counts = await countTestData()
console.log('Rows that would be deleted:')
for (const [t, n] of Object.entries(counts)) console.log(`  ${t.padEnd(22)} ${n}`)
if (!process.argv.includes('--yes')) {
  console.log('\nDry run. Run again with --yes to delete.')
  process.exit(0)
}
const done = await resetTestData()
console.log(`\nDone. The indexer cursor moved to block ${done.cursor}, so cleared deals will not come back.`)
