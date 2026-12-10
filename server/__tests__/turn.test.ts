import { describe, expect, it } from 'vitest'
import { cancelTurn, draftTurn, escrowTurn } from '../../src/lib/turn'
import type { ChainEscrow } from '../../src/hooks/useEscrowChain'

const tr = (vi: string) => vi
const U = 1_000_000n

const chain = (over: Partial<Record<string, unknown>>): ChainEscrow =>
  ({
    state: 1,
    price: 100n * U,
    buyerDeposit: 25n * U,
    sellerDeposit: 25n * U,
    buyerFunded: false,
    sellerFunded: false,
    fundingDeadline: 2_000_000_000n,
    sellerHandoverDeclared: false,
    buyerReceiptAcknowledged: false,
    buyerAccepted: false,
    ...over,
  }) as unknown as ChainEscrow

const base = { tr, now: 1_000, effectivelyOverdue: false, claimable: undefined, appealOpen: false }

describe('who has to act, draft stage', () => {
  const d = { tr, myRole: 'buyer' as const, isCreator: true, claimed: true, iSigned: false, otherSigned: false, bothSigned: false, submitted: false, version: 3, filesMissing: false }
  it('names the version that is waiting for a signature', () => {
    expect(draftTurn({ ...d })).toMatchObject({ mine: true, verb: 'Ký thỏa thuận (phiên bản 3)' })
    expect(draftTurn({ ...d, iSigned: true })).toMatchObject({ mine: false, verb: 'Chờ người bán ký phiên bản 3' })
    expect(draftTurn({ ...d, myRole: 'seller', iSigned: true })).toMatchObject({ mine: false, verb: 'Chờ người mua ký phiên bản 3' })
  })
  it('invite, create escrow and indexing', () => {
    expect(draftTurn({ ...d, claimed: false })).toMatchObject({ mine: true, verb: 'Mời đối tác' })
    expect(draftTurn({ ...d, iSigned: true, otherSigned: true, bothSigned: true })).toMatchObject({ mine: true, verb: 'Tạo ký quỹ trên chuỗi' })
    expect(draftTurn({ ...d, iSigned: true, otherSigned: true, bothSigned: true, submitted: true }).mine).toBe(false)
  })
  it('a seller cannot sign while description files are missing', () => {
    expect(draftTurn({ ...d, myRole: 'seller', filesMissing: true }).mine).toBe(false)
  })
})

describe('who has to act, escrow stage', () => {
  it('funding names the exact amount each side owes', () => {
    expect(escrowTurn({ ...base, myRole: 'buyer', chain: chain({}) })).toMatchObject({ mine: true, verb: 'Nạp 125 USDC' })
    expect(escrowTurn({ ...base, myRole: 'seller', chain: chain({}) })).toMatchObject({ mine: true, verb: 'Nạp 25 USDC' })
    expect(escrowTurn({ ...base, myRole: 'buyer', chain: chain({ buyerFunded: true }) })).toMatchObject({ mine: false, verb: 'Chờ người bán nạp 25 USDC' })
    expect(escrowTurn({ ...base, myRole: 'seller', chain: chain({ buyerFunded: false, sellerFunded: true }) })).toMatchObject({ mine: false, verb: 'Chờ người mua nạp 125 USDC' })
  })

  it('after the deadline anyone can refund what was funded', () => {
    const t = escrowTurn({ ...base, now: 3_000_000_000, myRole: 'buyer', chain: chain({ buyerFunded: true }) })
    expect(t?.verb).toMatch(/Hết hạn nạp/)
  })

  it('keeps receipt and acceptance apart', () => {
    const active = (over: object) => chain({ state: 2, buyerFunded: true, sellerFunded: true, ...over })
    expect(escrowTurn({ ...base, myRole: 'seller', chain: active({}) })).toMatchObject({ mine: true, verb: 'Bàn giao hàng rồi khai báo bàn giao' })
    expect(escrowTurn({ ...base, myRole: 'buyer', chain: active({}) })).toMatchObject({ mine: false, verb: 'Chờ người bán bàn giao hàng' })
    expect(escrowTurn({ ...base, myRole: 'buyer', chain: active({ sellerHandoverDeclared: true }) })).toMatchObject({ mine: true, verb: 'Xác nhận đã nhận hàng' })
    expect(escrowTurn({ ...base, myRole: 'seller', chain: active({ sellerHandoverDeclared: true }) })).toMatchObject({ mine: false, verb: 'Chờ người mua xác nhận đã nhận hàng' })
    expect(escrowTurn({ ...base, myRole: 'buyer', chain: active({ sellerHandoverDeclared: true, buyerReceiptAcknowledged: true }) })?.verb).toMatch(/Kiểm tra hàng rồi chấp nhận/)
    expect(escrowTurn({ ...base, myRole: 'seller', chain: active({ sellerHandoverDeclared: true, buyerReceiptAcknowledged: true }) })).toMatchObject({ mine: false, verb: 'Chờ người mua kiểm tra và chấp nhận hàng' })
    expect(escrowTurn({ ...base, myRole: 'seller', chain: active({ sellerHandoverDeclared: true, buyerReceiptAcknowledged: true, buyerAccepted: true }) })).toMatchObject({ mine: true, verb: 'Chốt giao dịch' })
  })

  it('locked, ruling and claiming', () => {
    expect(escrowTurn({ ...base, myRole: 'buyer', chain: chain({ state: 4 }) })?.mine).toBe(false)
    expect(escrowTurn({ ...base, myRole: 'buyer', appealOpen: true, chain: chain({ state: 5 }) })?.verb).toMatch(/kháng nghị/)
    expect(escrowTurn({ ...base, myRole: 'buyer', chain: chain({ state: 6 }) })).toMatchObject({ mine: false })
    expect(escrowTurn({ ...base, myRole: 'seller', claimable: 125n * U, chain: chain({ state: 7 }) })).toMatchObject({ mine: true, verb: 'Nhận 125 USDC về ví' })
    expect(escrowTurn({ ...base, myRole: 'seller', claimable: 0n, chain: chain({ state: 7 }) })?.mine).toBe(false)
    // A cancelled deal (state 9) sends each funded side to claim its refund.
    expect(escrowTurn({ ...base, myRole: 'seller', claimable: 25n * U, chain: chain({ state: 9 }) })).toMatchObject({ mine: true, verb: 'Nhận 25 USDC về ví' })
    expect(escrowTurn({ ...base, myRole: 'buyer', claimable: 0n, chain: chain({ state: 9 }) })?.mine).toBe(false)
  })

  it('a cancellation request makes the answering side act and the asking side wait', () => {
    const tr = (vi: string) => vi
    expect(cancelTurn({ tr, cancel: null })).toBeNull()
    expect(cancelTurn({ tr, cancel: { status: 'declined', byMe: false, requestedByRole: 'seller' } })).toBeNull()
    expect(cancelTurn({ tr, cancel: { status: 'pending', byMe: false, requestedByRole: 'seller' } })).toMatchObject({ mine: true })
    expect(cancelTurn({ tr, cancel: { status: 'pending', byMe: false, requestedByRole: 'seller' } })?.verb).toMatch(/Người bán yêu cầu hủy/)
    expect(cancelTurn({ tr, cancel: { status: 'pending', byMe: true, requestedByRole: 'buyer' } })).toMatchObject({ mine: false })
  })
})
