/**
 * wagmi configuration
 * Built with Arc Studio — https://studio.arc.io
 */

import { http, createConfig } from 'wagmi'
import { mainnet } from 'wagmi/chains'
import { arcTestnet } from 'viem/chains'
import { injected } from 'wagmi/connectors'
import { registerChain } from './tracing'
import { requireChain } from './onchain-facts'

/**
 * viem lists four public RPC endpoints for Arc Testnet. When the app asks a wallet to add or switch to the network, the
 * wallet may keep any of them, and some (free keyless plans) refuse eth_sendRawTransaction ("method not supported").
 * Hand the wallet only the official endpoint.
 */
const primaryRpc = requireChain(arcTestnet.id).rpcUrls[0]
export const arcChain = { ...arcTestnet, rpcUrls: { default: { http: [primaryRpc], webSocket: [] } } } as unknown as typeof arcTestnet

// Pre-register chain RPC URLs so trace events show correct chain names immediately
registerChain(arcChain.id, primaryRpc)

export const config = createConfig({
  chains: [arcChain, mainnet], // mainnet needed for ENS resolution
  connectors: [injected()],
  transports: {
    [arcChain.id]: http(primaryRpc),
    [mainnet.id]: http(), // ENS resolution uses mainnet
  },
})
