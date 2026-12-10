import { CHAIN_STATE, type ChainEscrow } from '@/hooks/useEscrowChain'
import { roleLabel } from '@/lib/roles'
import { usdcWithCommas } from '@/lib/format'

type Tr = (vi: string, en: string) => string

/** Whose move it is right now, in one sentence a person can act on. */
export interface Turn {
  /** True when you are the one who has to act. */
  mine: boolean
  /** The action (when mine) or what is being waited for (when not). */
  verb: string
  detail?: string
}

const other = (r: 'buyer' | 'seller'): 'buyer' | 'seller' => (r === 'buyer' ? 'seller' : 'buyer')

export function draftTurn(o: {
  tr: Tr
  myRole: 'buyer' | 'seller'
  isCreator: boolean
  claimed: boolean
  iSigned: boolean
  otherSigned: boolean
  bothSigned: boolean
  submitted: boolean
  version: number
  filesMissing: boolean
}): Turn {
  const { tr } = o
  const them = roleLabel(other(o.myRole), tr, true)
  if (o.submitted) return { mine: false, verb: tr('Chờ ký quỹ được ghi nhận trên chuỗi', 'Waiting for the escrow to be recorded'), detail: tr('Giao dịch tạo ký quỹ đã gửi; trang tự cập nhật sau vài giây.', 'The create transaction was sent; this page updates in a few seconds.') }
  if (!o.claimed) {
    return o.isCreator
      ? { mine: true, verb: tr('Mời đối tác', 'Invite the other side'), detail: tr('Gửi liên kết, mã hoặc mã QR. Lời mời hết hạn sau 24 giờ và chỉ một người nhận được.', 'Send the link, code or QR. The invitation expires after 24 hours and only one person can claim it.') }
      : { mine: false, verb: tr('Chờ lời mời được mở', 'Waiting for the invitation to be opened') }
  }
  if (o.bothSigned) return { mine: true, verb: tr('Tạo ký quỹ trên chuỗi', 'Create the escrow onchain'), detail: tr('Cả hai đã ký phiên bản này. Chưa có tiền nào bị khóa cho đến khi nạp.', 'Both signed this version. Nothing is locked until funding.') }
  if (!o.iSigned) {
    if (o.filesMissing && o.myRole === 'seller') return { mine: false, verb: tr('Chờ người mua tải đủ tệp mô tả', 'Waiting for the buyer to upload every description file') }
    return { mine: true, verb: tr(`Ký thỏa thuận (phiên bản ${o.version})`, `Sign the agreement (version ${o.version})`), detail: tr('Đọc điều khoản và cảnh báo rủi ro bên dưới trước khi ký.', 'Read the terms and the risk disclosure below before you sign.') }
  }
  return { mine: false, verb: tr(`Chờ ${them} ký phiên bản ${o.version}`, `Waiting for the ${them} to sign version ${o.version}`), detail: tr('Bạn đã ký. Mọi chỉnh sửa điều khoản sẽ hủy chữ ký của cả hai và phải ký lại.', 'You have signed. Any change to the terms cancels both signatures and must be signed again.') }
}

export function escrowTurn(o: {
  tr: Tr
  myRole: 'buyer' | 'seller'
  chain: ChainEscrow
  now: number
  effectivelyOverdue: boolean
  /** What the viewer can claim right now, in USDC units. */
  claimable: bigint | undefined
  appealOpen: boolean
}): Turn | null {
  const { tr, chain: c, myRole } = o
  const state = Number(c.state)
  const them = roleLabel(other(myRole), tr, true)
  const isBuyer = myRole === 'buyer'
  switch (state) {
    case CHAIN_STATE.Funding: {
      const myFunded = isBuyer ? c.buyerFunded : c.sellerFunded
      const theirFunded = isBuyer ? c.sellerFunded : c.buyerFunded
      const need = isBuyer ? c.price + c.buyerDeposit : c.sellerDeposit
      const theirNeed = isBuyer ? c.sellerDeposit : c.price + c.buyerDeposit
      if (Number(c.fundingDeadline) - o.now <= 0 && !(myFunded && theirFunded)) {
        return { mine: true, verb: tr('Hết hạn nạp: hoàn lại các khoản đã nạp', 'Funding window over: refund what was funded'), detail: tr('Ai cũng bấm được. Không phạt.', 'Anyone can do it. No penalty.') }
      }
      if (!myFunded) return { mine: true, verb: tr(`Nạp ${usdcWithCommas(need)} USDC`, `Fund ${usdcWithCommas(need)} USDC`), detail: tr('Cho phép đúng số tiền rồi nạp. Giao dịch chỉ bắt đầu khi cả hai đã nạp đủ.', 'Allow exactly that amount, then fund. The deal starts only when both are in.') }
      if (!theirFunded) return { mine: false, verb: tr(`Chờ ${them} nạp ${usdcWithCommas(theirNeed)} USDC`, `Waiting for the ${them} to fund ${usdcWithCommas(theirNeed)} USDC`), detail: tr('Bạn đã nạp xong. Hết hạn mà chưa đủ thì khoản đã nạp được hoàn, không phạt.', 'Your part is in. If it is not complete by the deadline, funded amounts are refunded with no penalty.') }
      return null
    }
    case CHAIN_STATE.Active: {
      if (o.effectivelyOverdue) return { mine: true, verb: tr('Đánh dấu quá hạn', 'Flag as overdue'), detail: tr('Ai cũng bấm được. Tiền bị khóa chờ xử lý, không tự chuyển.', 'Anyone can. Funds stay locked for review and nothing moves by itself.') }
      if (!c.sellerHandoverDeclared) {
        return isBuyer
          ? { mine: false, verb: tr('Chờ người bán bàn giao hàng', 'Waiting for the seller to hand over'), detail: tr('Người bán giao hàng ngoài sure2p rồi khai báo bàn giao.', 'The seller delivers outside sure2p, then declares the handover.') }
          : { mine: true, verb: tr('Bàn giao hàng rồi khai báo bàn giao', 'Hand over, then declare it'), detail: tr('Khai báo của bạn chưa chứng minh người mua đã nhận.', 'Your declaration does not prove the buyer received anything.') }
      }
      if (!c.buyerReceiptAcknowledged) {
        return isBuyer
          ? { mine: true, verb: tr('Xác nhận đã nhận hàng', 'Confirm you received the goods'), detail: tr('Chỉ xác nhận khi đã nhận thật. Việc này bắt đầu thời gian kiểm tra của bạn.', 'Confirm only if you really have them. This starts your inspection window.') }
          : { mine: false, verb: tr('Chờ người mua xác nhận đã nhận hàng', 'Waiting for the buyer to confirm receipt') }
      }
      if (!c.buyerAccepted) {
        return isBuyer
          ? { mine: true, verb: tr('Kiểm tra hàng rồi chấp nhận, hoặc mở tranh chấp', 'Inspect, then accept or open a dispute'), detail: tr('Chấp nhận chỉ khi hàng đúng thỏa thuận. Người bán được nhận đủ giá sau đó.', 'Accept only if it matches the agreement. The seller then gets the full price.') }
          : { mine: false, verb: tr('Chờ người mua kiểm tra và chấp nhận hàng', 'Waiting for the buyer to inspect and accept') }
      }
      return { mine: true, verb: tr('Chốt giao dịch', 'Finalize the deal'), detail: tr('Ai cũng bấm được. Sau đó mỗi bên tự nhận tiền về ví.', 'Anyone can. Then each side claims to its own wallet.') }
    }
    case CHAIN_STATE.Overdue:
    case CHAIN_STATE.Disputed:
      return { mine: false, verb: tr('Tiền đang khóa, chờ Arbiter phán quyết', 'Funds locked, waiting for the Arbiter'), detail: tr('Bạn có thể gửi bằng chứng, hoặc hai bên cùng ký thỏa thuận chung để thoát khỏi trạng thái khóa.', 'You can add evidence, or both sides can sign a mutual settlement to leave the lock.') }
    case CHAIN_STATE.PreliminaryRuling:
      return o.appealOpen
        ? { mine: true, verb: tr('Đọc phán quyết sơ bộ, kháng nghị nếu không đồng ý', 'Read the preliminary ruling, appeal if you disagree'), detail: tr('Một vòng kháng nghị chung trong 72 giờ. Không kháng nghị thì phán quyết thành cuối cùng.', 'One shared appeal round within 72 hours. Without an appeal the ruling becomes final.') }
        : { mine: true, verb: tr('Hết hạn kháng nghị: chốt phán quyết', 'Appeal window over: finalize the ruling'), detail: tr('Ai cũng bấm được. Sau đó mỗi bên tự nhận tiền.', 'Anyone can. Then each side claims.') }
    case CHAIN_STATE.Appealed:
      return { mine: false, verb: tr('Chờ người xem xét kháng nghị', 'Waiting for the appeal reviewer'), detail: tr('Phán quyết của người xem xét là chung cuộc.', "The reviewer's ruling is final.") }
    case CHAIN_STATE.Finalized:
    case CHAIN_STATE.ExpiredUnfunded:
    case CHAIN_STATE.Cancelled:
      return o.claimable && o.claimable > 0n
        ? { mine: true, verb: tr(`Nhận ${usdcWithCommas(o.claimable)} USDC về ví`, `Claim ${usdcWithCommas(o.claimable)} USDC to your wallet`), detail: tr('Tiền đã được ghi có nhưng chỉ vào ví sau khi bạn nhận.', 'The money is credited but reaches your wallet only after you claim it.') }
        : { mine: false, verb: tr('Đã hoàn tất, không còn khoản nào chờ bạn nhận', 'Done: nothing is waiting for you to claim') }
    default:
      return null
  }
}

/**
 * A cancellation request overrides the normal next step: the side asked has to answer, the side that asked waits.
 * Returns null when there is no open request (a cancelled deal has no next step at all, which callers handle).
 */
export function cancelTurn(o: { tr: Tr; cancel: { status: string; byMe: boolean; requestedByRole: 'buyer' | 'seller' } | null }): Turn | null {
  const { tr, cancel } = o
  if (!cancel || cancel.status !== 'pending') return null
  if (cancel.byMe) {
    return { mine: false, verb: tr('Chờ bên kia trả lời yêu cầu hủy giao dịch của bạn', 'Waiting for the other side to answer your cancellation request'), detail: tr('Bạn có thể rút yêu cầu bất cứ lúc nào. Trong lúc chờ, giao dịch vẫn như cũ.', 'You can withdraw it at any time. Until then nothing changes.') }
  }
  return {
    mine: true,
    verb: tr(`${roleLabel(cancel.requestedByRole, tr)} yêu cầu hủy giao dịch: đồng ý hay từ chối`, `The ${roleLabel(cancel.requestedByRole, tr, true)} asks to cancel: agree or decline`),
    detail: tr('Đồng ý thì giao dịch bị hủy cho cả hai bên.', 'If you agree, the deal is cancelled for both sides.'),
  }
}
