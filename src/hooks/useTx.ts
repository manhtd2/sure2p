import { useCallback, useState } from 'react'
import { useAccount, usePublicClient, useSwitchChain } from 'wagmi'
import { useEnsureWallet } from '@/hooks/useWalletAuth'
import type { Hex } from 'viem'
import { CHAIN_ID } from '@/lib/contracts'

export type TxPhase = 'idle' | 'awaiting_signature' | 'pending' | 'confirmed' | 'failed' | 'rejected'

export interface TxState {
  phase: TxPhase
  hash?: Hex
  error?: string
  /** The wallet or RPC's own words, for people who need to report the problem. */
  detail?: string
  /** A problem the user can repair from the button row (the wallet's RPC for this network). */
  fix?: 'rpc'
}

/** Maps wallet and RPC errors to short, user-facing reasons. User rejection is not an error. */
/** The wallet's, node's or contract's own explanation, flattened to one short line without the request dump. */
export function errorDetail(err: unknown): string {
  const parts: string[] = []
  let cur = err as { shortMessage?: string; message?: string; details?: string; metaMessages?: string[]; cause?: unknown } | undefined
  for (let i = 0; cur && i < 4; i++) {
    for (const t of [cur.shortMessage, cur.details, ...(cur.metaMessages ?? []).slice(0, 2)]) if (t && !parts.includes(t)) parts.push(t)
    cur = cur.cause as typeof cur
  }
  if (parts.length === 0 && err instanceof Error) parts.push(err.message)
  return parts.join(' | ').replace(/\s+/g, ' ').slice(0, 420)
}

export function parseTxError(err: unknown, tr: (vi: string, en: string) => string): { rejected: boolean; message: string; unauthorized?: boolean; fix?: 'rpc' } {
  const e = err as { code?: number; message?: string; shortMessage?: string; cause?: { code?: number } }
  const msg = `${e?.shortMessage ?? ''} ${e?.message ?? ''}`.toLowerCase()
  if (e?.code === 4001 || e?.cause?.code === 4001 || msg.includes('user rejected') || msg.includes('user denied')) {
    return { rejected: true, message: tr('Bạn đã hủy yêu cầu trong ví.', 'You cancelled the request in your wallet.') }
  }
  if (e?.code === 4100 || e?.cause?.code === 4100 || msg.includes('has not been authorized') || msg.includes('not been authorized')) {
    return {
      rejected: false,
      unauthorized: true,
      message: tr(
        'Ví chưa cho phép trang này dùng tài khoản đang chọn. Mở ví, kết nối trang với đúng tài khoản (hoặc chọn lại tài khoản), rồi bấm Kết nối ví lại và thử lại.',
        'Your wallet has not allowed this site to use the selected account. Open the wallet, connect the site to that account (or pick it again), then reconnect the wallet here and retry.',
      ),
    }
  }
  // The wallet's own RPC endpoint for this network refuses to broadcast ("method not supported"). Not a contract problem.
  if (/method not supported|unsupported method|eth_sendrawtransaction|method .*not (found|available|allowed)/i.test(msg)) {
    return {
      rejected: false,
      fix: 'rpc',
      message: tr(
        'Địa chỉ RPC đang dùng trong ví cho mạng này không hỗ trợ gửi giao dịch. Giao dịch chưa được gửi và chưa mất tiền. Đổi RPC của mạng trong ví sang địa chỉ chính thức rồi thử lại.',
        "The RPC address your wallet uses for this network does not support sending transactions. Nothing was sent and nothing was spent. Switch the network's RPC in your wallet to the official address and retry.",
      ),
    }
  }
  if (msg.includes('insufficient funds') || msg.includes('exceeds balance')) {
    return { rejected: false, message: tr('Số dư không đủ để thanh toán phí gas hoặc số tiền.', 'Not enough balance for gas or the amount.') }
  }
  if (msg.includes('reverted') || msg.includes('revert')) {
    const text = `${e?.shortMessage ?? ''}\n${e?.message ?? ''}`
    if (/exceeds allowance|insufficient allowance/i.test(text)) {
      return { rejected: false, message: tr('Hợp đồng chưa được phép chuyển số USDC này. Hãy làm Bước 1 (cho phép đúng số tiền), đợi xác nhận rồi thử Bước 2 lại.', 'The contract is not yet allowed to move this USDC. Do Step 1 (allow the exact amount), wait for it to confirm, then retry Step 2.') }
    }
    const reason = /reason:\s*([^\n]+)|custom error:?\s*([^\n]+)|error:\s*([A-Za-z0-9_]+)\(/i.exec(text)
    const tail = reason ? ` (${(reason[1] ?? reason[2] ?? reason[3]).trim().slice(0, 80)})` : ''
    return { rejected: false, message: tr(`Giao dịch bị hợp đồng từ chối${tail}.`, `The contract rejected the transaction${tail}.`) }
  }
  if (msg.includes('network') || msg.includes('timeout') || msg.includes('fetch')) {
    return { rejected: false, message: tr('Lỗi mạng. Hãy kiểm tra kết nối và thử lại.', 'Network issue. Check your connection and retry.') }
  }
  return { rejected: false, message: tr('Giao dịch không thành công. Hãy thử lại.', 'The transaction did not go through. Please try again.') }
}

/**
 * Runs one wallet transaction through its real states:
 * awaiting signature -> pending (broadcast) -> confirmed only after receipt.status is success.
 */
export function useTx(tr: (vi: string, en: string) => string) {
  const { chainId } = useAccount()
  const ensureWallet = useEnsureWallet()
  const { switchChainAsync } = useSwitchChain()
  const publicClient = usePublicClient({ chainId: CHAIN_ID })
  const [state, setState] = useState<TxState>({ phase: 'idle' })

  const run = useCallback(
    async (send: () => Promise<Hex>, onConfirmed?: (hash: Hex) => unknown, onSubmitted?: (hash: Hex) => unknown) => {
      try {
        await ensureWallet()
        if (chainId !== CHAIN_ID) await switchChainAsync({ chainId: CHAIN_ID })
        setState({ phase: 'awaiting_signature' })
        const hash = await send()
        setState({ phase: 'pending', hash })
        await onSubmitted?.(hash)
        if (!publicClient) throw new Error('network')
        const receipt = await publicClient.waitForTransactionReceipt({ hash })
        if (receipt.status !== 'success') {
          setState({ phase: 'failed', hash, error: tr('Giao dịch đã bị revert trên chuỗi.', 'The transaction reverted onchain.') })
          return false
        }
        setState({ phase: 'confirmed', hash })
        await onConfirmed?.(hash)
        return true
      } catch (err) {
        const parsed = parseTxError(err, tr)
        setState(parsed.rejected ? { phase: 'rejected', error: parsed.message } : { phase: 'failed', error: parsed.message, detail: errorDetail(err), fix: parsed.fix })
        return false
      }
    },
    [chainId, ensureWallet, switchChainAsync, publicClient, tr],
  )

  const reset = useCallback(() => setState({ phase: 'idle' }), [])
  return { state, run, reset, busy: state.phase === 'awaiting_signature' || state.phase === 'pending' }
}
