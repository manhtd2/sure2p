import { NETWORK } from '@/lib/network'
import { roleLabel } from '@/lib/roles'
import { useState } from 'react'
import { Navigate, useNavigate } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useAccount, useSignTypedData, useWriteContract } from 'wagmi'
import { CheckCircle2, CircleDashed, Loader2, PenLine, RefreshCw } from 'lucide-react'
import { useLang } from '@/i18n'
import { api, errorText } from '@/lib/api'
import { CHAIN_ID, ESCROW_ADDRESS, escrowAbi } from '@/lib/contracts'
import { formatDateTime, shortAddress } from '@/lib/format'
import type { DraftView } from '@/lib/types'
import { agreementFromJson, agreementTypes, eip712Domain } from '@/shared/protocol'
import { handoverDeadlineError } from '@/shared/validation'
import { useTx, parseTxError } from '@/hooks/useTx'
import { useEnsureWallet } from '@/hooks/useWalletAuth'
import { refForFile, uploadAttachment } from '@/lib/attachments'
import { FILE_ACCEPT } from '@/shared/files'
import { useNow } from '@/hooks/useNow'
import { DeleteDraftButton } from './DeleteDraftButton'
import { InvitePanel } from './InvitePanel'
import { RiskDisclosure } from './RiskDisclosure'
import { AgreementDiff, TermsSummary } from './TermsSummary'
import { DealHeader } from './room/DealHeader'
import { MoneyCard } from './room/MoneyCard'
import { TurnBanner } from './room/TurnBanner'
import { CancelPanel } from './CancelPanel'
import { DraftLabel } from './StageChip'
import { cancelTurn, draftTurn } from '@/lib/turn'
import { fundingBreakdown } from '@/shared/protocol'

import { TermsForm } from './TermsForm'
import { TxButton } from './TxButton'
import { Loader } from './Loader'
import type { DealTerms } from '@/shared/protocol'

export function DraftPanel({ draftId }: { draftId: string }) {
  const { tr, lang } = useLang()
  const qc = useQueryClient()
  const { address } = useAccount()
  const navigate = useNavigate()
  const { signTypedDataAsync } = useSignTypedData()
  const ensureWallet = useEnsureWallet()
  const { writeContractAsync } = useWriteContract()
  const tx = useTx(tr)
  const now = useNow(30_000)

  const { data: draft, error } = useQuery({
    queryKey: ['draft', draftId],
    queryFn: () => api<DraftView>(`/drafts/${draftId}`),
    refetchInterval: 4000,
  })
  const [ack, setAck] = useState(false)
  const [editing, setEditing] = useState(false)
  const [busy, setBusy] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)

  if (error) return <p className="card text-sm text-[var(--danger)]">{errorText(error, tr)}</p>
  if (!draft) return <Loader />
  if (draft.publicId) return <Navigate to={`/transactions/${draft.publicId}`} replace />

  const versions = draft.versions
  const latest = versions[versions.length - 1]
  const previous = versions.length > 1 ? versions[versions.length - 2] : null
  const terms = latest.terms
  const priceUnits = BigInt(terms.priceUnits)
  const mine = draft.myRole
  const iSigned = mine === 'buyer' ? latest.buyerSigned : latest.sellerSigned
  const bothSigned = latest.buyerSigned && latest.sellerSigned
  const walletMismatch = Boolean(address) && address!.toLowerCase() !== (mine === 'buyer' ? draft.buyerWallet : draft.sellerWallet)?.toLowerCase()
  const nowSec = now
  const expired = latest.signDeadline < nowSec + 3600
  const deadlineTooClose = Boolean(handoverDeadlineError(terms.handoverDeadline, nowSec))
  const submitted = draft.status === 'submitted' && Boolean(draft.createTxHash)

  async function reupload(file: File) {
    setBusy(true)
    setActionError(null)
    try {
      const ref = await refForFile(file)
      if (!ref || !(draft?.missingAttachments ?? []).includes(ref.sha256)) {
        setActionError(tr('File này không khớp với file đã khai trong thỏa thuận (mã băm khác).', 'This file does not match the one named in the agreement (different hash).'))
        return
      }
      await uploadAttachment(draftId, file)
      await qc.invalidateQueries({ queryKey: ['draft', draftId] })
    } catch (e) {
      setActionError(errorText(e, tr))
    } finally {
      setBusy(false)
    }
  }

  async function retryCreate() {
    setBusy(true)
    setActionError(null)
    try {
      await api(`/drafts/${draftId}?action=reopen`, { method: 'POST', body: {} })
      await qc.invalidateQueries({ queryKey: ['draft', draftId] })
    } catch (e) {
      setActionError(errorText(e, tr))
    } finally {
      setBusy(false)
    }
  }

  async function counter(next: DealTerms, files: File[]) {
    setBusy(true)
    setActionError(null)
    try {
      for (const f of files) await uploadAttachment(draftId, f)
      await api(`/drafts/${draftId}?action=counteroffer`, { body: { terms: next } })
      setEditing(false)
      setAck(false)
      await qc.invalidateQueries({ queryKey: ['draft', draftId] })
    } catch (e) {
      setActionError(errorText(e, tr))
    } finally {
      setBusy(false)
    }
  }

  async function sign() {
    if (!latest.agreement) return
    setBusy(true)
    setActionError(null)
    try {
      await ensureWallet()
      const signature = await signTypedDataAsync({
        domain: eip712Domain(CHAIN_ID, ESCROW_ADDRESS),
        types: agreementTypes,
        primaryType: 'Agreement',
        message: agreementFromJson(latest.agreement),
      })
      await api(`/drafts/${draftId}?action=sign`, { body: { versionId: latest.id, signature, acknowledgedDisclosure: true } })
      await qc.invalidateQueries({ queryKey: ['draft', draftId] })
    } catch (e) {
      const parsed = parseTxError(e, tr)
      setActionError(parsed.rejected || parsed.unauthorized ? parsed.message : errorText(e, tr))
    } finally {
      setBusy(false)
    }
  }

  function createEscrow() {
    if (!latest.agreement || !latest.buyerSig || !latest.sellerSig) return
    const agreement = agreementFromJson(latest.agreement)
    const buyerSig = latest.buyerSig as `0x${string}`
    const sellerSig = latest.sellerSig as `0x${string}`
    void tx.run(
      () => writeContractAsync({ address: ESCROW_ADDRESS, abi: escrowAbi, functionName: 'createEscrow', args: [agreement, buyerSig, sellerSig], chainId: CHAIN_ID }),
      async () => {
        await qc.invalidateQueries({ queryKey: ['draft', draftId] })
      },
      async (hash) => {
        await api(`/drafts/${draftId}?action=submitted`, { body: { txHash: hash } })
      },
    )
  }

  const step = !draft.claimed ? 1 : !bothSigned ? 2 : 3
  const stepLabels = [tr('Mời', 'Invite'), tr('Đàm phán và ký', 'Negotiate and sign'), tr('Tạo ký quỹ', 'Create escrow')]
  const breakdown = fundingBreakdown(priceUnits)
  const otherSigned = mine === 'buyer' ? latest.sellerSigned : latest.buyerSigned
  const turn = cancelTurn({ tr, cancel: draft.cancel }) ?? draftTurn({
    tr,
    myRole: mine,
    isCreator: draft.isCreator,
    claimed: draft.claimed,
    iSigned,
    otherSigned,
    bothSigned,
    submitted,
    version: latest.version,
    filesMissing: draft.missingAttachments.length > 0,
  })

  return (
    <div className="space-y-5">
      <DealHeader
        title={terms.title}
        reference={draft.id}
        status={<DraftLabel status={draft.status} />}
        role={<span className="chip">{mine === 'buyer' ? tr('Bạn là người mua', 'You are the buyer') : tr('Bạn là người bán', 'You are the seller')}</span>}
      />

      <div className="grid gap-5 md:grid-cols-2">
        <section className="card space-y-4" aria-label={tr('Điều khoản hiện tại', 'Current terms')}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="display text-lg font-semibold">{tr('Điều khoản hiện tại', 'Current terms')}</h2>
            <span className="chip">{bothSigned
                ? tr(`Hai bên đã ký v${latest.version}`, `Both signed v${latest.version}`)
                : latest.buyerSigned || latest.sellerSigned
                  ? tr(`Mới ${latest.buyerSigned ? roleLabel('buyer', tr, true) : roleLabel('seller', tr, true)} ký v${latest.version}`, `Only the ${latest.buyerSigned ? 'buyer' : 'seller'} signed v${latest.version}`)
                  : tr(`v${latest.version} chưa có chữ ký`, `v${latest.version} has no signatures yet`)}</span>
          </div>
            <TermsSummary
              terms={terms}
              attachmentHref={(sha) => `/api/drafts/${draftId}?attachment=${sha}`}
              lock={bothSigned ? 'signed' : undefined}
              missingAttachments={draft.missingAttachments}
            />
            {draft.missingAttachments.length > 0 && (
              <div className="rounded-xl bg-[var(--warn-bg)] p-3 text-sm text-[var(--warn)]" role="alert">
                {mine === 'buyer' ? (
                  <label className="flex cursor-pointer flex-wrap items-center gap-2">
                    <span>{tr('Một file mô tả chưa được tải lên. Chọn lại đúng file đó để tải lên:', 'A description file was not uploaded. Choose the same file again to upload it:')}</span>
                    <input type="file" accept={FILE_ACCEPT} disabled={busy} onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void reupload(f) }} />
                  </label>
                ) : (
                  tr('Người mua chưa tải lên đủ file mô tả. Bạn chưa thể ký cho đến khi đủ.', 'The Buyer has not uploaded every description file yet. You cannot sign until they do.')
                )}
              </div>
            )}
            {previous && (
              <details className="inner p-3">
                <summary className="cursor-pointer text-sm font-semibold">{tr(`So sánh với v${previous.version}`, `Compare with v${previous.version}`)}</summary>
                <div className="mt-3"><AgreementDiff previous={previous.terms} current={terms} /></div>
                <p className="mt-2 text-xs text-[var(--muted)]">{tr('Mọi thay đổi vô hiệu hóa chữ ký trước đó. Hai bên phải ký lại phiên bản mới.', 'Any change invalidates earlier signatures. Both parties must sign the new version.')}</p>
              </details>
            )}
                  </section>
        <MoneyCard
          price={breakdown.price}
          buyerDeposit={breakdown.buyerDeposit}
          sellerDeposit={breakdown.sellerDeposit}
          locked={0n}
          lockedNote={tr('Chưa có ký quỹ trên chuỗi, nên chưa có tiền nào bị khóa. Tạo bản nháp và ký không khóa tiền.', 'There is no onchain escrow yet, so nothing is locked. Drafting and signing lock no money.')}
        />
      </div>

      {draft.cancelled && <CancelPanel scope="draft" refId={draft.id} myRole={mine} cancel={draft.cancel} cancelled canRequest={false} onChanged={() => void qc.invalidateQueries({ queryKey: ['draft', draftId] })} />}
      {!draft.cancelled && <TurnBanner turn={turn} />}

      {!draft.cancelled && <ol className="flex flex-wrap gap-2 text-xs font-semibold">
        {stepLabels.map((label, i) => (
          <li key={label} className={`chip ${step === i + 1 ? '!bg-[var(--accent)] !text-white' : step > i + 1 ? '!bg-[var(--success-bg)] !text-[var(--success)]' : ''}`}>
            {step > i + 1 ? <CheckCircle2 className="size-3.5" /> : <span>{i + 1}</span>} {label}
          </li>
        ))}
      </ol>}

      <div className="space-y-5">
          {draft.isCreator && !draft.claimed && <InvitePanel draft={draft} />}

          {draft.claimed && !draft.cancelled && (
            <section className="card space-y-4">
              <h2 className="display text-lg font-semibold">{tr('Ký thỏa thuận', 'Sign the agreement')}</h2>
              <ul className="space-y-2 text-sm">
                {([['buyer', latest.buyerSigned, draft.buyerWallet], ['seller', latest.sellerSigned, draft.sellerWallet]] as const).map(([role, signed, wallet]) => (
                  <li key={role} className="flex items-center justify-between gap-3">
                    <span className="flex items-center gap-2">
                      {signed ? <CheckCircle2 className="size-4 text-[var(--success)]" /> : <CircleDashed className="size-4 text-[var(--subtle)]" />}
                      {roleLabel(role, tr)} <span className="mono text-xs text-[var(--subtle)]">{shortAddress(wallet)}</span>
                    </span>
                    <span className="text-xs text-[var(--muted)]">{signed ? tr('Đã ký', 'Signed') : tr('Chưa ký', 'Not signed')}</span>
                  </li>
                ))}
              </ul>

              {!iSigned && !expired && !deadlineTooClose && (
                <>
                  <RiskDisclosure priceUnits={priceUnits} buyerWallet={draft.buyerWallet} sellerWallet={draft.sellerWallet} onAcknowledge={setAck} />
                  {walletMismatch && (
                    <p className="text-sm text-[var(--danger)]">{tr(`Hãy kết nối ví ${shortAddress(mine === 'buyer' ? draft.buyerWallet : draft.sellerWallet)} đã gắn với giao dịch này.`, `Connect the wallet ${shortAddress(mine === 'buyer' ? draft.buyerWallet : draft.sellerWallet)} bound to this deal.`)}</p>
                  )}
                  <button type="button" className="btn btn-primary w-full" disabled={!ack || busy || walletMismatch || draft.missingAttachments.length > 0} onClick={() => void sign()}>
                    {busy ? <Loader2 className="size-4 animate-spin" /> : <PenLine className="size-4" />} {tr(`Ký thỏa thuận (v${latest.version})`, `Sign the agreement (v${latest.version})`)}
                  </button>
                </>
              )}
              {iSigned && !bothSigned && (
                <p className="text-sm text-[var(--muted)]">{tr('Bạn đã ký. Đang chờ đối tác ký cùng phiên bản này.', 'You signed. Waiting for your counterparty to sign this same version.')}</p>
              )}
              {(expired || deadlineTooClose) && !bothSigned && (
                <div className="space-y-2">
                  <p className="text-sm text-[var(--warn)]">
                    {deadlineTooClose
                      ? tr('Hạn bàn giao đã quá gần để còn đủ 24 giờ nạp tiền. Hãy đề xuất hạn mới.', 'The handover deadline is too close to leave the 24-hour funding window. Propose a new deadline.')
                      : tr('Phiên bản này sắp hết hạn chữ ký. Hãy làm mới thỏa thuận.', 'This version is about to expire for signing. Renew the agreement.')}
                  </p>
                  {!deadlineTooClose && (
                    <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => void counter(terms, [])}>
                      <RefreshCw className="size-4" /> {tr('Làm mới thỏa thuận (cùng nội dung)', 'Renew agreement (same terms)')}
                    </button>
                  )}
                </div>
              )}

              {bothSigned && (
                <div className="space-y-3">
                  <div className="rounded-xl bg-[var(--success-bg)] p-3 text-sm text-[var(--success)]">
                    {tr('Cả hai đã ký. Bất kỳ bên nào cũng có thể tạo escrow trên chuỗi; chưa có khoản tiền nào bị khóa cho đến khi nạp.', 'Both signed. Either party can create the escrow onchain; nothing is locked until funding.')}
                  </div>
                  {submitted && tx.state.phase === 'idle' ? (
                    <div className="space-y-2">
                      <p className="flex items-center gap-2 text-sm text-[var(--muted)]"><Loader2 className="size-4 animate-spin" /> {tr('Đã gửi giao dịch tạo escrow, đang chờ lập chỉ mục (Awaiting indexing)...', 'Escrow creation submitted. Awaiting indexing...')}</p>
                      {nowSec - draft.updatedAt > 60 && (
                        <div className="inner space-y-2 p-3 text-xs">
                          <p className="text-[var(--ink-2)]">{tr('Chờ lâu hơn bình thường. Hệ thống tự kiểm tra chuỗi: nếu giao dịch không thành công hoặc bị rơi mất, bản nháp tự quay lại bước tạo ký quỹ. Bạn cũng có thể tự thử lại ngay; nếu giao dịch trước thật ra đã lên chuỗi, hợp đồng sẽ từ chối bản trùng.', 'This is taking longer than usual. The app checks the chain: if the transaction failed or was dropped, the draft returns to the create step by itself. You can also retry now; if the first transaction did land, the contract rejects the duplicate.')}</p>
                          <button type="button" className="btn btn-ghost !min-h-9 text-xs" disabled={busy} onClick={() => void retryCreate()}>
                            <RefreshCw className="size-3.5" /> {tr('Thử tạo ký quỹ lại', 'Try creating the escrow again')}
                          </button>
                        </div>
                      )}
                    </div>
                  ) : (
                    <TxButton label={tr(`Tạo ký quỹ trên ${NETWORK.name}`, `Create the escrow on ${NETWORK.name}`)} state={tx.state} onClick={createEscrow} disabled={expired || deadlineTooClose} hint={tr('Bạn trả gas bằng USDC. Hạn nạp tiền 24 giờ bắt đầu khi giao dịch này được xác nhận.', 'You pay gas in USDC. The 24-hour funding window starts when this transaction confirms.')} />
                  )}
                  {tx.state.phase === 'confirmed' && (
                    <p className="flex items-center gap-2 text-sm text-[var(--muted)]"><Loader2 className="size-4 animate-spin" /> {tr('Đã xác nhận. Đang chờ lập chỉ mục để cấp mã giao dịch (Awaiting indexing)...', 'Confirmed. Awaiting indexing to assign the public ID...')}</p>
                  )}
                </div>
              )}
            </section>
          )}

          {draft.claimed && !bothSigned && !draft.cancelled && (
            <section className="card space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="display text-lg font-semibold">{tr('Đề xuất lại (counteroffer)', 'Counteroffer')}</h2>
                <button type="button" className="btn btn-ghost !min-h-9 text-xs" onClick={() => setEditing((v) => !v)}>
                  {editing ? tr('Đóng', 'Close') : tr('Chỉnh điều khoản', 'Edit terms')}
                </button>
              </div>
              {editing ? (
                <TermsForm initial={terms} canAttach={mine === 'buyer'} submitLabel={tr('Gửi phiên bản mới', 'Send new version')} busy={busy} onSubmit={(t, files) => void counter(t, files)} />
              ) : (
                <p className="text-sm text-[var(--muted)]">{tr('Đề xuất lại tạo một phiên bản bất biến mới; chữ ký trước đó không còn hiệu lực.', 'A counteroffer creates a new immutable version; earlier signatures stop applying.')}</p>
              )}
            </section>
          )}
          {!draft.claimed && draft.isCreator && (
            <section className="card space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="display text-lg font-semibold">{tr('Chỉnh bản nháp', 'Edit draft')}</h2>
                <button type="button" className="btn btn-ghost !min-h-9 text-xs" onClick={() => setEditing((v) => !v)}>
                  {editing ? tr('Đóng', 'Close') : tr('Chỉnh', 'Edit')}
                </button>
              </div>
              {editing && <TermsForm initial={terms} canAttach={mine === 'buyer'} submitLabel={tr('Lưu phiên bản mới', 'Save new version')} busy={busy} onSubmit={(t, files) => void counter(t, files)} />}
              {draft.status !== 'submitted' && <DeleteDraftButton draftId={draft.id} onDeleted={() => void navigate('/transactions')} />}
            </section>
          )}
          {draft.claimed && !draft.cancelled && draft.status !== 'submitted' && draft.status !== 'escrow_created' && (
            <CancelPanel scope="draft" refId={draft.id} myRole={mine} cancel={draft.cancel} cancelled={false} canRequest onChanged={() => void qc.invalidateQueries({ queryKey: ['draft', draftId] })} />
          )}
          {actionError && <p className="text-sm text-[var(--danger)]" role="alert">{actionError}</p>}

        <section className="card space-y-3">
          <h2 className="display text-lg font-semibold">{tr('Lịch sử phiên bản', 'Version history')}</h2>
          <ol className="space-y-2 text-sm">
            {[...versions].reverse().map((ver) => (
              <li key={ver.id} className="flex flex-wrap items-center justify-between gap-2">
                <span>
                  <strong>v{ver.version}</strong> <span className="text-[var(--muted)]">· {formatDateTime(ver.createdAt, lang)} · {ver.proposedByMe ? tr('bạn đề xuất', 'proposed by you') : tr('đối tác đề xuất', 'proposed by the other side')}</span>
                </span>
                <span className="chip">
                  {ver.status === 'executed' ? tr('Đã dùng để tạo ký quỹ', 'Used to create the escrow') : ver.status === 'superseded' ? tr('Đã bị thay bằng bản mới', 'Replaced by a newer version') : ver.buyerSigned && ver.sellerSigned ? tr('Hai bên đã ký', 'Both signed') : ver.buyerSigned || ver.sellerSigned ? tr('Một bên đã ký', 'One side signed') : tr('Chờ ký', 'Awaiting signatures')}
                </span>
              </li>
            ))}
          </ol>
        </section>

        <details className="card">
          <summary className="cursor-pointer text-sm font-semibold">{tr('Mã băm thỏa thuận và hạn chữ ký', 'Agreement hash and signing deadline')}</summary>
          <div className="mt-3 space-y-2 text-xs text-[var(--muted)]">
            <div><span className="label !mb-0.5">Agreement hash</span><span className="mono break-all">{latest.agreementHash ?? tr('Sẽ có sau khi đối tác tham gia', 'Available once the counterparty joins')}</span></div>
            <div><span className="label !mb-0.5">{tr('Chữ ký có hiệu lực đến', 'Signatures valid until')}</span>{formatDateTime(latest.signDeadline, lang)}</div>
          </div>
        </details>
      </div>
    </div>
  )
}
