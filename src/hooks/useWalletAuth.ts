import { useCallback } from 'react'
import { useAccount, useDisconnect } from 'wagmi'
import { CHAIN_ID } from '@/lib/contracts'
import { requireChain } from '@/onchain-facts'

/** Thrown when the wallet no longer exposes the account this page thinks is connected (EIP-1193 code 4100). */
export class WalletAuthError extends Error {
  code = 4100
  constructor() {
    super('The requested account has not been authorized by the user')
    this.name = 'WalletAuthError'
  }
}

interface Eip1193 {
  request?: (args: { method: string; params?: unknown }) => Promise<unknown>
}

/**
 * Re-asks the wallet which accounts it exposes to this site, right before signing or sending.
 * That prompts a connect when the site was never authorized for the selected account, and catches the case where the
 * user switched accounts or wallets after connecting (the stored connection would otherwise sign with a stale address
 * and the wallet answers "not been authorized"). On a mismatch it disconnects so the user reconnects cleanly.
 */
export function useEnsureWallet() {
  const { address, connector } = useAccount()
  const { disconnectAsync } = useDisconnect()
  return useCallback(async () => {
    if (!address || !connector) return
    const provider = (await connector.getProvider()) as Eip1193 | undefined
    if (!provider?.request) return
    const accounts = (await provider.request({ method: 'eth_requestAccounts' })) as string[]
    if (!accounts.some((a) => a.toLowerCase() === address.toLowerCase())) {
      await disconnectAsync().catch(() => undefined)
      throw new WalletAuthError()
    }
  }, [address, connector, disconnectAsync])
}

/**
 * Asks the wallet to add Arc with only the official RPC address. A wallet that already has the network with a bad
 * endpoint usually offers to use the new one; if it does not, the address is shown so it can be pasted by hand.
 */
export function useFixWalletNetwork() {
  const { connector } = useAccount()
  return useCallback(async () => {
    const provider = (await connector?.getProvider()) as Eip1193 | undefined
    if (!provider?.request) throw new Error('no_wallet')
    const chain = requireChain(CHAIN_ID)
    const params = {
      chainId: `0x${CHAIN_ID.toString(16)}`,
      chainName: chain.name,
      nativeCurrency: { name: 'USDC', symbol: 'USDC', decimals: 18 },
      rpcUrls: [chain.rpcUrls[0]],
      blockExplorerUrls: [chain.explorerBase],
    }
    await provider.request({ method: 'wallet_addEthereumChain', params: [params] })
    await provider.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: params.chainId }] })
  }, [connector])
}
