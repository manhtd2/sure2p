import { CHAIN_ID } from '@/lib/contracts'
import { requireChain } from '@/onchain-facts'

/** The network this build runs on, from the same chain id the wallet and the contract calls use. */
const chain = requireChain(CHAIN_ID)
export const NETWORK = { id: chain.chainId, name: chain.name, isTestnet: chain.isTestnet }

/** "Arc Testnet" or whatever the build targets, plus a plain reminder when the money has no real value. */
export function networkNote(tr: (vi: string, en: string) => string): string {
  return NETWORK.isTestnet ? tr(`${NETWORK.name}: tiền thử nghiệm, không có giá trị thật`, `${NETWORK.name}: test money with no real value`) : NETWORK.name
}
