import { useState, type ReactNode } from 'react'
import { useMutation } from '@tanstack/react-query'
import { CircleSlash2, Loader2 } from 'lucide-react'
import { usePublicClient, useSignTypedData, useWriteContract } from 'wagmi'
import { useLang } from '@/i18n'
import { api, errorText } from '@/lib/api'
import { roleLabel } from '@/lib/roles'
import { formatDateTime } from '@/lib/format'
import { CHAIN_ID, ESCROW_ADDRESS } from '@/lib/contracts'
import { escrowAbi } from '@/shared/escrowAbi'
import { cancelTypes, eip712Domain } from '@/shared/protocol'
import { useTx, parseTxError } from '@/hooks/useTx'
import { useEnsureWallet } from '@/hooks/useWalletAuth'
import type { CancelView } from '@/lib/types'
import { TxButton } from './TxButton'

type Hex = `0x${string}`

interface Props {
  scope: 'draft' | 'escrow'
  /** Draft id, or the escrow's public id. */
  refId: string
  myRole: 'buyer' | 'seller'
  cancel: CancelView | null
  cancelled: boolean
  /** Whether a request can be filed now (the deal has not started). Answering one is always allowed. */
  canRequest: boolean
  onChanged: () => void
  /** Extra explanation for the deal type, such as what happens to money already funded. */
  note?: ReactNode
  /** Escrow only: what both sides sign and send to the contract. */
  escrow?: { onChainId: string; agreementHash: Hex; fundingDeadline: number }
}

type Op = 'request' | 'accept' | 'decline' | 'withdraw'

/**
 * Cancel by agreement. A draft only needs a click from the other side. An escrow in its funding window needs both
 * wallets to sign the same message and one of them to send it, after which each funded side can claim its money at once.
 */
export function CancelPanel({ scope, refId, myRole, cancel, cancelled, canRequest, onChanged, note, escrow }: Props) {
  const { tr, lang } = useLang()
  const [reason, setReason] = useState('')
  const [open, setOpen] = useState(false)
  const path = scope === 'draft' ? `/drafts/${refId}?action=cancel` : `/transactions/${refId}/cancel`
  const publicClient = usePublicClient({ chainId: CHAIN_ID })
  const { signTypedDataAsync } = useSignTypedData()
  const { writeContractAsync } = useWriteContract()
  const ensureWallet = useEnsureWallet()
  const tx = useTx(tr)
  const [walletError, setWalletError] = useState<string | null>(null)

  const signCancel = async (m: { escrowId: string; nonce: string; deadline: number; agreementHash: string }) => {
    await ensureWallet()
    return signTypedDataAsync({
      domain: eip712Domain(CHAIN_ID, ESCROW_ADDRESS),
      types: cancelTypes,
      primaryType: 'CancelFunding',
      message: { escrowId: BigInt(m.escrowId), nonce: BigInt(m.nonce), deadline: BigInt(m.deadline), agreementHash: m.agreementHash as Hex },
    })
  }

  /** Sends the cancel transaction. Both signatures are in the request; either side may send it. */
  const sendCancel = (s: NonNullable<CancelView['submit']>) =>
    tx.run(
      async () => {
        const args = [BigInt(s.escrowId), { escrowId: BigInt(s.escrowId), nonce: BigInt(s.nonce), deadline: BigInt(s.deadline), agreementHash: s.agreementHash as Hex }, s.buyerSig as Hex, s.sellerSig as Hex] as const
        await publicClient?.simulateContract({ address: ESCROW_ADDRESS, abi: escrowAbi, functionName: 'cancelFunding', args })
        return writeContractAsync({ address: ESCROW_ADDRESS, abi: escrowAbi, functionName: 'cancelFunding', args, chainId: CHAIN_ID, gas: 600_000n })
      },
      () => onChanged(),
    )

  const send = useMutation({
    mutationFn: async (op: Op) => {
      setWalletError(null)
      try {
        if (escrow && (op === 'request' || op === 'accept')) {
          if (op === 'request') {
            const nonce = await publicClient!.readContract({ address: ESCROW_ADDRESS, abi: escrowAbi, functionName: 'cancelNonce', args: [BigInt(escrow.onChainId)] })
            const target = { escrowId: escrow.onChainId, nonce: nonce.toString(), deadline: escrow.fundingDeadline, agreementHash: escrow.agreementHash }
            const signature = await signCancel(target)
            await api(path, { method: 'POST', body: { op, reason: reason.trim() || undefined, signature, nonce: target.nonce, deadline: target.deadline } })
            return null
          }
          const target = cancel?.sign
          if (!target) throw new Error('missing_target')
          const signature = await signCancel(target)
          const res = await api<{ cancel: CancelView | null }>(path, { method: 'POST', body: { op, signature } })
          return res.cancel?.submit ?? null
        }
        await api(path, { method: 'POST', body: op === 'request' ? { op, reason: reason.trim() || undefined } : { op } })
        return null
      } catch (err) {
        const parsed = parseTxError(err, tr)
        // Wallet refusals read better in the wallet's own words; API errors keep their message.
        if (parsed.rejected || parsed.unauthorized) throw new Error(parsed.message)
        throw err
      }
    },
    onSuccess: (submit) => {
      setOpen(false)
      setReason('')
      onChanged()
      if (submit) void sendCancel(submit)
    },
  })
  const bump = async () => {
    if (!escrow) return
    await tx.run(
      () => writeContractAsync({ address: ESCROW_ADDRESS, abi: escrowAbi, functionName: 'bumpCancelNonce', args: [BigInt(escrow.onChainId)], chainId: CHAIN_ID, gas: 200_000n }),
      async () => {
        await api(path, { method: 'POST', body: { op: 'withdraw' } })
        onChanged()
      },
    )
  }

  const other = roleLabel(myRole === 'buyer' ? 'seller' : 'buyer', tr, true)
  const who = (r: 'buyer' | 'seller') => roleLabel(r, tr, true)
  const pending = cancel?.status === 'pending' ? cancel : null
  const busy = send.isPending || tx.state.phase === 'awaiting_signature' || tx.state.phase === 'pending'
  const err = send.error ? errorText(send.error, tr) : walletError

  if (cancelled) {
    return (
      <section className="card flex items-start gap-3" role="status">
        <CircleSlash2 className="mt-0.5 size-5 shrink-0 text-[var(--muted)]" />
        <div className="space-y-1 text-sm">
          <p className="font-semibold">{tr('Hai bên đã đồng ý hủy giao dịch này', 'Both sides agreed to cancel this deal')}</p>
          {cancel?.decidedAt && <p className="text-xs text-[var(--muted)]">{formatDateTime(cancel.decidedAt, lang)}</p>}
          {note}
        </div>
      </section>
    )
  }

  // Both signatures are in: whoever is here can put the cancellation onchain.
  const ready = pending?.submit ?? null
  if (pending && ready) {
    return (
      <section className="card space-y-3">
        <h2 className="font-semibold">{tr('Hai bên đã ký: gửi lệnh hủy lên chuỗi', 'Both sides signed: send the cancellation onchain')}</h2>
        <p className="text-sm text-[var(--ink-2)]">{tr('Một giao dịch trên chuỗi hủy giao dịch và ghi lại khoản đã nạp (nếu có) để mỗi bên nhận lại ngay. Bạn trả phí gas bằng USDC.', 'One onchain transaction cancels the deal and credits anything funded so each side can claim it right away. You pay gas in USDC.')}</p>
        {note}
        <TxButton label={tr('Gửi lệnh hủy lên chuỗi', 'Send the cancellation onchain')} state={tx.state} onClick={() => void sendCancel(ready)} />
      </section>
    )
  }

  if (pending && !pending.byMe) {
    return (
      <section className="card space-y-3 !border-[var(--warn-border)] bg-[var(--warn-bg)]" role="alert">
        <h2 className="font-semibold">{tr(`${roleLabel(pending.requestedByRole, tr)} yêu cầu hủy giao dịch`, `The ${who(pending.requestedByRole)} asks to cancel this deal`)}</h2>
        {pending.reason && (
          <p className="inner p-3 text-sm">
            <span className="text-xs text-[var(--muted)]">{tr('Lý do', 'Reason')}: </span>
            {pending.reason}
          </p>
        )}
        <p className="text-sm text-[var(--ink-2)]">
          {scope === 'escrow'
            ? tr('Nếu bạn đồng ý, ví của bạn ký một thông điệp rồi gửi lệnh hủy lên chuỗi (bạn trả gas). Sau đó mỗi bên đã nạp nhận lại tiền ngay. Nếu từ chối, giao dịch tiếp tục như cũ.', 'If you agree, your wallet signs a message and sends the cancellation onchain (you pay gas). Each side that funded then gets its money back right away. If you decline, the deal carries on as before.')
            : tr('Nếu bạn đồng ý, giao dịch bị hủy cho cả hai bên. Nếu từ chối, giao dịch tiếp tục như cũ.', 'If you agree, the deal is cancelled for both sides. If you decline, it carries on as before.')}
        </p>
        {note}
        <div className="flex flex-wrap gap-2">
          <button type="button" className="btn btn-primary" disabled={busy} onClick={() => send.mutate('accept')}>
            {busy && <Loader2 className="size-4 animate-spin" />} {tr('Đồng ý hủy giao dịch', 'Agree to cancel')}
          </button>
          <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => send.mutate('decline')}>
            {tr('Từ chối, tiếp tục giao dịch', 'Decline and continue')}
          </button>
        </div>
        {tx.state.phase !== 'idle' && <TxButton label="" state={tx.state} onClick={() => undefined} disabled />}
        {err && <p className="text-xs text-[var(--danger)]" role="alert">{err}</p>}
      </section>
    )
  }

  if (pending && pending.byMe) {
    return (
      <section className="card space-y-3">
        <h2 className="font-semibold">{tr(`Bạn đã yêu cầu hủy giao dịch. Chờ ${other} trả lời`, `You asked to cancel. Waiting for the ${other}`)}</h2>
        {pending.reason && <p className="text-sm text-[var(--ink-2)]">{tr('Lý do bạn nêu', 'Your reason')}: {pending.reason}</p>}
        {note}
        <div className="flex flex-wrap gap-2">
          <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => send.mutate('withdraw')}>
            {tr('Rút yêu cầu hủy', 'Withdraw the request')}
          </button>
          {scope === 'escrow' && (
            <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => void bump()}>
              {tr('Rút và vô hiệu hóa chữ ký trên chuỗi (trả gas)', 'Withdraw and invalidate the signature onchain (pays gas)')}
            </button>
          )}
        </div>
        {scope === 'escrow' && (
          <p className="text-xs text-[var(--muted)]">
            {tr('Chữ ký bạn đã ký chỉ dùng được khi bên kia cũng ký. Nếu bạn muốn chắc chắn nó không còn dùng được, hãy vô hiệu hóa trên chuỗi.', 'Your signature only works if the other side signs too. If you want to be certain it can no longer be used, invalidate it onchain.')}
          </p>
        )}
        {tx.state.phase !== 'idle' && <TxButton label="" state={tx.state} onClick={() => undefined} disabled />}
        {err && <p className="text-xs text-[var(--danger)]" role="alert">{err}</p>}
      </section>
    )
  }

  if (!canRequest) return null
  return (
    <section className="card space-y-3">
      {cancel?.status === 'declined' && (
        <p className="text-xs text-[var(--muted)]">
          {cancel.byMe
            ? tr(`${roleLabel(myRole === 'buyer' ? 'seller' : 'buyer', tr)} đã từ chối yêu cầu hủy của bạn.`, `The ${other} declined your request to cancel.`)
            : tr('Bạn đã từ chối yêu cầu hủy trước đó.', 'You declined the earlier request to cancel.')}
        </p>
      )}
      {!open ? (
        <button type="button" className="btn btn-ghost" onClick={() => setOpen(true)}>
          {tr('Yêu cầu hủy giao dịch', 'Ask to cancel this deal')}
        </button>
      ) : (
        <div className="space-y-3">
          <h2 className="font-semibold">{tr('Yêu cầu hủy giao dịch', 'Ask to cancel this deal')}</h2>
          <p className="text-sm text-[var(--ink-2)]">
            {scope === 'escrow'
              ? tr(`Ví của bạn sẽ ký một thông điệp hủy. Giao dịch chỉ bị hủy khi ${other} cũng ký và lệnh hủy được gửi lên chuỗi. Trong lúc chờ, giao dịch vẫn như cũ.`, `Your wallet signs a cancellation message. The deal is cancelled only when the ${other} signs too and the cancellation is sent onchain. Until then nothing changes.`)
              : tr(`Giao dịch chỉ bị hủy khi ${other} đồng ý. Trong lúc chờ, giao dịch vẫn như cũ.`, `The deal is cancelled only if the ${other} agrees. Until then nothing changes.`)}
          </p>
          {note}
          <div>
            <label className="label" htmlFor={`cancel-reason-${refId}`}>{tr('Lý do (không bắt buộc)', 'Reason (optional)')}</label>
            <textarea id={`cancel-reason-${refId}`} className="field min-h-20" maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} />
          </div>
          <div className="flex flex-wrap gap-2">
            <button type="button" className="btn btn-primary" disabled={busy} onClick={() => send.mutate('request')}>
              {busy && <Loader2 className="size-4 animate-spin" />} {scope === 'escrow' ? tr('Ký và gửi yêu cầu hủy', 'Sign and send the request') : tr('Gửi yêu cầu hủy', 'Send cancellation request')}
            </button>
            <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => setOpen(false)}>
              {tr('Không hủy nữa', 'Never mind')}
            </button>
          </div>
          {err && <p className="text-xs text-[var(--danger)]" role="alert">{err}</p>}
        </div>
      )}
    </section>
  )
}
