import { NETWORK } from '@/lib/network'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useAccount } from 'wagmi'
import { ExternalLink } from 'lucide-react'
import { buildTxExplorerUrl } from '@/onchain-facts'
import { useLang } from '@/i18n'
import { api, errorText } from '@/lib/api'
import { CHAIN_ID } from '@/lib/contracts'
import { shortAddress, usdcWithCommas } from '@/lib/format'
import type { EscrowView, HistoryEvent } from '@/lib/types'
import { CHAIN_STATE, useClaimable, useEscrowChain } from '@/hooks/useEscrowChain'
import { ClaimPanel } from './ClaimPanel'
import { EscrowActions } from './EscrowActions'
import { HistoryList } from './HistoryList'
import { Loader } from './Loader'
import { EvidencePanel } from './EvidencePanel'
import { DeliveryProofPanel } from './DeliveryProofPanel'
import { ProgressTimeline } from './ProgressTimeline'
import { RulingPanel } from './RulingPanel'
import { SettlementPanel } from './SettlementPanel'
import { StageLabel } from './StageChip'
import { DealHeader } from './room/DealHeader'
import { MoneyCard } from './room/MoneyCard'
import { TurnBanner } from './room/TurnBanner'
import { CancelPanel } from './CancelPanel'
import { TermsSummary } from './TermsSummary'
import { cancelTurn, escrowTurn } from '@/lib/turn'
import { roleLabel } from '@/lib/roles'
import { useNow } from '@/hooks/useNow'

export function EscrowPanel({ publicId }: { publicId: string }) {
  const { tr } = useLang()
  const qc = useQueryClient()
  const { address, chainId } = useAccount()

  const view = useQuery({
    queryKey: ['escrow', publicId],
    queryFn: () => api<EscrowView>(`/transactions/${publicId}`),
    refetchInterval: 5000,
  })
  const history = useQuery({
    queryKey: ['escrow-history', publicId],
    queryFn: () => api<{ events: HistoryEvent[] }>(`/transactions/${publicId}/history`),
    refetchInterval: 6000,
  })
  const chain = useEscrowChain(view.data?.onChainId)
  const claimableQ = useClaimable(view.data?.onChainId, address)
  const now = useNow(15_000)

  if (view.error) return <p className="card text-sm text-[var(--danger)]">{errorText(view.error, tr)}</p>
  if (!view.data || chain.isLoading) return <Loader />
  const v = view.data
  const c = chain.data
  if (!c) return <p className="card text-sm text-[var(--danger)]">{tr('Không đọc được trạng thái trên chuỗi. Hãy thử lại.', 'Could not read the onchain state. Please retry.')}</p>

  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['escrow', publicId] })
    void qc.invalidateQueries({ queryKey: ['escrow-history', publicId] })
    void qc.invalidateQueries({ queryKey: ['transactions'] })
    void chain.refetch()
  }

  const state = Number(c.state)
  const wallet = address
  const walletOk = wallet && wallet.toLowerCase() === (v.myRole === 'buyer' ? v.buyerWallet : v.sellerWallet).toLowerCase()
  const price = BigInt(v.price)
  // What the contract holds for this deal right now. Credited-but-unclaimed money is shown in the claim panel instead.
  const lockedFunds =
    state === CHAIN_STATE.Funding
      ? (v.buyerFunded ? price + BigInt(v.buyerDeposit) : 0n) + (v.sellerFunded ? BigInt(v.sellerDeposit) : 0n)
      : state === CHAIN_STATE.Active || state === CHAIN_STATE.Overdue || state === CHAIN_STATE.Disputed || state === CHAIN_STATE.PreliminaryRuling || state === CHAIN_STATE.Appealed
        ? price + BigInt(v.buyerDeposit) + BigInt(v.sellerDeposit)
        : 0n
  const events = history.data?.events ?? []
  const stage =
    state === CHAIN_STATE.Funding ? 'funding'
    : state === CHAIN_STATE.Active ? 'active'
    : state === CHAIN_STATE.Overdue ? 'overdue'
    : state === CHAIN_STATE.Disputed ? 'disputed'
    : state === CHAIN_STATE.PreliminaryRuling ? 'preliminary_ruling'
    : state === CHAIN_STATE.Appealed ? 'appealed'
    : state === CHAIN_STATE.ExpiredUnfunded ? 'expired_unfunded'
    : state === CHAIN_STATE.Cancelled ? 'cancelled'
    : v.stage === 'settled' ? 'settled' : v.stage === 'ruled' ? 'ruled' : 'completed'
  const locked = state === CHAIN_STATE.Overdue || state === CHAIN_STATE.Disputed
  const underRuling = state === CHAIN_STATE.PreliminaryRuling || state === CHAIN_STATE.Appealed
  const settleable = state === CHAIN_STATE.Active || locked || underRuling
  const caseOpen = locked || underRuling
  const terminal = state === CHAIN_STATE.Finalized || state === CHAIN_STATE.ExpiredUnfunded || state === CHAIN_STATE.Cancelled
  // The chain is the truth; the indexed flag follows a moment later.
  const cancelledNow = v.cancelled || state === CHAIN_STATE.Cancelled

  const fundingOpen = state === CHAIN_STATE.Funding && Number(c.fundingDeadline) > now
  const turn = cancelTurn({ tr, cancel: v.cancel }) ?? escrowTurn({
    tr,
    myRole: v.myRole,
    chain: c,
    now,
    effectivelyOverdue: state === CHAIN_STATE.Active && v.effectiveOverdueTrigger !== 0,
    claimable: claimableQ.data,
    appealOpen: Boolean(v.ruling?.prelim && now <= v.ruling.prelim.appealDeadline && !v.ruling.appeal),
  })

  return (
    <div className="space-y-5">
      <DealHeader
        title={v.terms?.title ?? tr('Giao dịch', 'Transaction')}
        reference={v.publicId}
        status={<StageLabel stage={cancelledNow ? 'cancelled' : stage} />}
        role={<span className="chip">{v.myRole === 'buyer' ? tr('Bạn là người mua', 'You are the buyer') : tr('Bạn là người bán', 'You are the seller')}</span>}
      />

      {!walletOk && (
        <p className="rounded-xl bg-[var(--warn-bg)] p-3 text-sm text-[var(--warn)]" role="alert">
          {tr(`Hãy kết nối ví ${shortAddress(v.myRole === 'buyer' ? v.buyerWallet : v.sellerWallet)} để thao tác.`, `Connect wallet ${shortAddress(v.myRole === 'buyer' ? v.buyerWallet : v.sellerWallet)} to act.`)}
        </p>
      )}
      {chainId !== undefined && chainId !== CHAIN_ID && (
        <p className="rounded-xl bg-[var(--warn-bg)] p-3 text-sm text-[var(--warn)]" role="alert">{tr(`Ví đang ở sai mạng. Thao tác sẽ tự chuyển sang ${NETWORK.name}.`, `Your wallet is on the wrong network. Actions will switch you to ${NETWORK.name}.`)}</p>
      )}


      <div className="grid gap-5 md:grid-cols-2">
        <section className="card space-y-4" aria-label={tr('Điều khoản hiện tại', 'Current terms')}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="display text-lg font-semibold">{tr('Điều khoản hiện tại', 'Current terms')}</h2>
            <span className="chip">{tr('Hai bên đã ký phiên bản này', 'Both signed this version')}</span>
          </div>
          {v.terms ? (
            <TermsSummary
              terms={v.terms}
              attachmentHref={(sha) => `/api/transactions/${v.publicId}/evidence?attachment=${sha}`}
              lock={state === CHAIN_STATE.Funding ? 'signed' : 'evidence'}
            />
          ) : (
            <p className="text-sm text-[var(--muted)]">{tr('Chưa đọc được điều khoản của giao dịch này.', 'The terms of this deal could not be read yet.')}</p>
          )}
        </section>
        <MoneyCard
          price={price}
          buyerDeposit={BigInt(v.buyerDeposit)}
          sellerDeposit={BigInt(v.sellerDeposit)}
          locked={lockedFunds}
          buyerFunded={state === CHAIN_STATE.Funding ? v.buyerFunded : undefined}
          sellerFunded={state === CHAIN_STATE.Funding ? v.sellerFunded : undefined}
          lockedNote={state === CHAIN_STATE.Active ? tr('100% giá đã nằm trong ký quỹ. Người bán chưa rút được gì trước khi người mua chấp nhận.', '100% of the price is in escrow. The seller can withdraw nothing before the buyer accepts.') : undefined}
        />
      </div>

      <TurnBanner turn={turn} />

      {(cancelledNow || v.cancel?.status === 'pending' || fundingOpen) && (
        <CancelPanel
          scope="escrow"
          refId={v.publicId}
          myRole={v.myRole}
          cancel={v.cancel}
          cancelled={cancelledNow}
          canRequest={fundingOpen && !cancelledNow}
          onChanged={refresh}
          escrow={{ onChainId: v.onChainId, agreementHash: c.agreementHash, fundingDeadline: Number(c.fundingDeadline) }}
          note={
            <p className="text-xs text-[var(--muted)]">
              {v.buyerFunded || v.sellerFunded
                ? tr(
                    `Đã nạp: ${v.buyerFunded ? `người mua ${usdcWithCommas(price + BigInt(v.buyerDeposit))} USDC` : ''}${v.buyerFunded && v.sellerFunded ? ', ' : ''}${v.sellerFunded ? `người bán ${usdcWithCommas(BigInt(v.sellerDeposit))} USDC` : ''}. Khi hủy, mỗi bên đã nạp nhận lại đúng số mình đã nạp ngay bằng nút Nhận tiền, không phạt.`,
                    `Funded: ${v.buyerFunded ? `buyer ${usdcWithCommas(price + BigInt(v.buyerDeposit))} USDC` : ''}${v.buyerFunded && v.sellerFunded ? ', ' : ''}${v.sellerFunded ? `seller ${usdcWithCommas(BigInt(v.sellerDeposit))} USDC` : ''}. When the deal is cancelled, each side that funded gets exactly what it funded back right away with the Claim button, with no penalty.`,
                  )
                : tr('Chưa bên nào nạp tiền nên không có khoản tiền nào bị ảnh hưởng.', 'Nobody has funded yet, so no money is affected.')}
            </p>
          }
        />
      )}

      <div className="space-y-5">
          {c.activatedAt > 0n && (state === CHAIN_STATE.Active || locked) && (
            <ProgressTimeline priceUnits={price} activatedAt={Number(c.activatedAt)} handoverDeadline={Number(c.handoverDeadline)} locked={locked} lockedLabel={state === CHAIN_STATE.Disputed ? tr('Tranh chấp', 'Disputed') : tr('Quá hạn', 'Overdue')} />
          )}
          {walletOk && wallet && !terminal && !cancelledNow && <EscrowActions view={v} chain={c} wallet={wallet} onChanged={refresh} />}
          {walletOk && (caseOpen || (terminal && v.ruling)) && <RulingPanel view={v} state={state} onChanged={refresh} />}
          {walletOk && settleable && <SettlementPanel view={v} onChanged={refresh} />}
          {walletOk && c.sellerHandoverDeclared && (state === CHAIN_STATE.Active || caseOpen || terminal) && (
            <DeliveryProofPanel
              publicId={v.publicId}
              viewer={v.myRole}
              canUpload={v.myRole === 'seller' && (state === CHAIN_STATE.Active || caseOpen)}
              hideWhenEmpty={terminal}
            />
          )}
          {walletOk && (caseOpen || (terminal && v.ruling)) && (
            <EvidencePanel publicId={v.publicId} onChainId={v.onChainId} canUpload={caseOpen} canAnchor={caseOpen} />
          )}
          {walletOk && wallet && terminal && <ClaimPanel view={v} wallet={wallet} events={events} onChanged={refresh} />}
          <section className="card space-y-3">
            <h2 className="display text-lg font-semibold">{tr('Lịch sử trên chuỗi', 'Onchain history')}</h2>
            <HistoryList events={events} />
          </section>

        <details className="card">
          <summary className="cursor-pointer text-sm font-semibold">{tr('Bên tham gia, ví nhận và mã băm', 'Parties, payout wallets and hashes')}</summary>
          <div className="mt-3 space-y-2 text-xs text-[var(--muted)]">
            <div>{roleLabel('buyer', tr)} <span className="mono break-all">{v.buyerWallet}</span></div>
            <div>{roleLabel('seller', tr)} <span className="mono break-all">{v.sellerWallet}</span></div>
            <div className="pt-2"><span className="label !mb-0.5">Agreement hash</span><span className="mono break-all">{v.agreementHash}</span></div>
            <a className="inline-flex items-center gap-1 pt-1 underline" href={buildTxExplorerUrl(CHAIN_ID, v.creationTx)} target="_blank" rel="noopener noreferrer">
              {tr('Giao dịch tạo ký quỹ', 'Escrow creation transaction')} <ExternalLink className="size-3" />
            </a>
          </div>
        </details>
      </div>
    </div>
  )
}
