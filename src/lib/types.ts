import type { AgreementJson, DealTerms, EscrowStage, SettlementJson } from '@/shared/protocol'

export interface Me {
  authenticated: boolean
  otpProvider: string
  accountId?: string
  phoneMasked?: string | null
  accountStatus?: 'active' | 'banned' | 'limited'
  wallet?: string | null
  chainId?: number | null
  contracts?: { escrow: `0x${string}`; registry: `0x${string}`; usdc: `0x${string}` }
}

export interface DraftVersionView {
  id: string
  version: number
  proposedByMe: boolean
  terms: DealTerms
  status: 'open' | 'superseded' | 'executed'
  agreementHash: string | null
  signDeadline: number
  agreement: AgreementJson | null
  buyerSigned: boolean
  sellerSigned: boolean
  buyerSig: string | null
  sellerSig: string | null
  createdAt: number
}

/** A request to cancel by agreement. One side asks, the other accepts or declines. */
export interface CancelView {
  status: 'pending' | 'accepted' | 'declined' | 'withdrawn'
  requestedByRole: 'buyer' | 'seller'
  /** True when you are the one who asked. */
  byMe: boolean
  reason: string | null
  at: number
  decidedAt: number | null
  /** Escrow only, while a request is open: the message the answering side has to sign. */
  sign: { escrowId: string; nonce: string; deadline: number; agreementHash: string } | null
  /** Escrow only: set once both sides signed; everything needed to send the cancel transaction. */
  submit: { escrowId: string; nonce: string; deadline: number; agreementHash: string; buyerSig: string; sellerSig: string } | null
}

export interface DraftView {
  id: string
  status: string
  cancel: CancelView | null
  cancelled: boolean
  myRole: 'buyer' | 'seller'
  creatorRole: 'buyer' | 'seller'
  isCreator: boolean
  buyerWallet: string | null
  sellerWallet: string | null
  claimed: boolean
  createTxHash: string | null
  publicId: string | null
  createdAt: number
  updatedAt: number
  invitation: { id: string; expiresAt: number; revoked: boolean; claimed: boolean; expired: boolean } | null
  /** Hashes the latest version references whose bytes are not uploaded yet. */
  missingAttachments: string[]
  versions: DraftVersionView[]
}

export interface EscrowView {
  kind: 'escrow'
  cancel: CancelView | null
  /** Both sides agreed to cancel while the deal was still waiting for funds. */
  cancelled: boolean
  publicId: string
  onChainId: string
  draftRef: string | null
  myRole: 'buyer' | 'seller'
  stage: EscrowStage
  buyerWallet: string
  sellerWallet: string
  price: string
  buyerDeposit: string
  sellerDeposit: string
  agreementHash: string
  policyHash: string
  createdAt: number
  fundingDeadline: number
  handoverDeadline: number
  buyerResponseSeconds: number
  inspectionSeconds: number
  buyerFunded: boolean
  sellerFunded: boolean
  activatedAt: number | null
  sellerDeclaredAt: number | null
  handoverManifest: string | null
  buyerAcknowledgedAt: number | null
  buyerAcceptedAt: number | null
  flaggedTrigger: number
  effectiveOverdueTrigger: number
  disputeOpenedBy: string | null
  settlementNonce: number
  settledBuyerRefund: string | null
  creationTx: string
  ruling: RulingView | null
  terms: DealTerms | null
  title?: string | null
}

export interface RulingDecisionView {
  by: string
  buyerPriceRefund: string
  buyerDepositRefund: string
  sellerDepositRefund: string
  buyerAtFault: boolean
  sellerAtFault: boolean
  buyerFraud: boolean
  sellerFraud: boolean
  reasonHash: string
  evidenceRoot: string
}

export interface RulingView {
  notes: Record<string, string>
  prelim: (RulingDecisionView & { at: number; appealDeadline: number }) | null
  appeal: { by: string; at: number; reasonHash: string } | null
  final: (RulingDecisionView & { at: number; byAppeal: boolean }) | null
}

export interface EvidenceFile {
  scan?: { verdict: 'clean' | 'warn'; reasons: string[] } | null
  id: string
  filename: string
  mime: string
  size: number
  sha256: string
  note: string | null
  kind?: 'evidence' | 'delivery'
  uploadedBy: 'buyer' | 'seller'
  createdAt: number
  anchored: { txHash: string; at: number } | null
}

export interface AdminCase extends Omit<EscrowView, 'myRole'> {
  myRole: 'admin'
  role: 'arbiter' | 'reviewer'
  /** True when the signed-in admin wallet is a party of this deal; the contract rejects its ruling. */
  isParty: boolean
  evidence: EvidenceFile[]
  history: HistoryEvent[]
}

export interface DraftListItem {
  kind: 'draft'
  ref: string
  status: string
  title: string
  price: string
  myRole: 'buyer' | 'seller'
  updatedAt: number
  canDelete?: boolean
  cancel?: CancelView | null
  cancelled?: boolean
}

export type ListItem = DraftListItem | EscrowView

export interface HistoryEvent {
  name: string
  blockNumber: number
  timestamp: number
  txHash: string
  logIndex: number
  args: Record<string, string>
}

export interface Balances {
  source: 'chain'
  blockNumber: string
  onChainState: number
  priceLocked: string
  buyerFundedAmount: string
  sellerFundedAmount: string
  claimable: string
  withdrawableBeforeConfirmation: string
}

export interface SettlementProposalView {
  id: string
  status: 'open' | 'superseded' | 'executed'
  settlement: SettlementJson
  buyerSig: string | null
  sellerSig: string | null
  expired: boolean
  createdAt: number
}
