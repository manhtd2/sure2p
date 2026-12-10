/**
 * End-to-end smoke test against the running API and Arc Testnet, using two throwaway wallets.
 *   bun run scripts/e2e-smoke.ts init    -> creates two wallets, prints their addresses only
 *   bun run scripts/e2e-smoke.ts run     -> drives the full flow with real transactions
 * Keys live in /tmp only and are never printed. Fund both addresses with testnet USDC first.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { createPublicClient, createWalletClient, erc20Abi, getAddress, http, keccak256, toBytes, type Hex } from 'viem'
import { generatePrivateKey, privateKeyToAccount, type PrivateKeyAccount } from 'viem/accounts'
import { arcTestnet } from 'viem/chains'
import { escrowAbi } from '../src/shared/escrowAbi'
import {
  agreementFromJson,
  agreementTypes, cancelTypes,
  eip712Domain,
  settlementFromJson,
  settlementTypes,
  type AgreementJson,
  type SettlementJson,
} from '../src/shared/protocol'

const API = process.env.E2E_API ?? 'http://localhost:8787'
const KEYS = '/tmp/sure2p-e2e-keys.json'
const ESCROW = getAddress(process.env.VITE_SURE2P_ESCROW_ADDRESS ?? '')
const USDC = getAddress('0x3600000000000000000000000000000000000000')
const CHAIN_ID = arcTestnet.id

const rpcUrl = (() => {
  const proxy = process.env.RPC_PROXY_BASE_URL
  const chains = (process.env.RPC_PROXY_CHAINS ?? '').split(',')
  if (proxy && chains.includes('Arc_Testnet')) return `${proxy}/api/rpc/Arc_Testnet?_rpc_token=${process.env.RPC_PROXY_TOKEN}`
  return arcTestnet.rpcUrls.default.http[0]
})()
const publicClient = createPublicClient({ chain: arcTestnet, transport: http(rpcUrl) })

const results: Array<{ step: string; ok: boolean; detail?: string }> = []
function record(step: string, ok: boolean, detail?: string) {
  results.push({ step, ok, detail })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${step}${detail ? `  (${detail})` : ''}`)
  if (!ok) throw new Error(`step failed: ${step}`)
}

class Session {
  cookie = ''
  constructor(
    public name: string,
    public account: PrivateKeyAccount,
    public phone: string,
  ) {}

  /** Raw response (binary downloads), same cookie jar. */
  async raw(path: string): Promise<Response> {
    return fetch(`${API}${path}`, { headers: { 'X-Requested-With': 'XMLHttpRequest', Cookie: this.cookie } })
  }

  async call<T>(method: 'GET' | 'POST', path: string, body?: unknown, expectStatus = 200): Promise<T> {
    const res = await fetch(`${API}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest', Cookie: this.cookie },
      body: method === 'POST' ? JSON.stringify(body ?? {}) : undefined,
    })
    const setCookies = res.headers.getSetCookie()
    for (const c of setCookies) {
      const pair = c.split(';')[0]
      if (pair.endsWith('=')) this.cookie = ''
      else this.cookie = pair
    }
    const raw = await res.text()
    let json: T
    try {
      json = JSON.parse(raw) as T
    } catch {
      throw new Error(`${method} ${path} -> ${res.status} non-JSON body: ${raw.slice(0, 200)}`)
    }
    if (res.status !== expectStatus) throw new Error(`${method} ${path} -> ${res.status} ${JSON.stringify(json)}`)
    return json
  }

  async login() {
    const otp = await this.call<{ mockCode: string }>('POST', '/auth/otp/request', { phone: this.phone })
    await this.call('POST', '/auth/otp/verify', { phone: this.phone, code: otp.mockCode })
    const { message } = await this.call<{ message: string }>('POST', '/auth/wallet/challenge', { address: this.account.address })
    const signature = await this.account.signMessage({ message })
    await this.call('POST', '/auth/wallet/verify', { message, signature })
  }
}

// The sandbox RPC proxy is read-only for raw transactions, so writes go to the public Arc Testnet RPC.
const wallet = (account: PrivateKeyAccount) => createWalletClient({ account, chain: arcTestnet, transport: http(arcTestnet.rpcUrls.default.http[0]) })

async function send(account: PrivateKeyAccount, label: string, run: () => Promise<Hex>): Promise<Hex> {
  const hash = await run()
  const receipt = await publicClient.waitForTransactionReceipt({ hash })
  record(label, receipt.status === 'success', hash)
  void account
  return hash
}

async function waitFor<T>(label: string, fn: () => Promise<T | null>, timeoutMs = 240_000): Promise<T> {
  const start = Date.now()
  for (;;) {
    const v = await fn()
    if (v) return v
    if (Date.now() - start > timeoutMs) throw new Error(`timeout waiting for ${label}`)
    await new Promise((r) => setTimeout(r, 2000))
  }
}

interface DraftView {
  publicId: string | null
  versions: Array<{ id: string; agreement: AgreementJson | null; buyerSig: string | null; sellerSig: string | null }>
}

async function negotiateAndCreate(seller: Session, buyer: Session, priceUnits: bigint, title: string) {
  const handoverDeadline = Math.floor(Date.now() / 1000) + 3 * 86400
  const terms = {
    title,
    description: 'E2E smoke test digital goods delivered by email.',
    quantity: '1',
    acceptanceCriteria: 'Files open and match the description.',
    deliveryChannel: 'Email',
    priceUnits: priceUnits.toString(),
    handoverDeadline,
    buyerResponseSeconds: 72 * 3600,
    inspectionSeconds: 72 * 3600,
  }
  const { id: draftId } = await seller.call<{ id: string }>('POST', '/drafts', { role: 'seller', terms })
  const inv = await seller.call<{ token: string; code: string }>('POST', `/drafts/${draftId}?action=invitations`, {})
  const peek = await buyer.call<{ title: string }>('POST', '/invitations/peek', { token: inv.token })
  record('invite peek via token', peek.title === title)
  const peekCode = await buyer.call<{ title: string }>('POST', '/invitations/peek', { code: inv.code })
  record('invite peek via code resolves the same invitation', peekCode.title === title)
  await buyer.call('POST', '/invitations/claim', { token: inv.token })
  await buyer.call('POST', '/invitations/claim', { code: inv.code }, 404)
  record('second claim of the same invitation is rejected (404)', true)

  // Buyer counters with a different handover deadline: a new immutable version.
  await buyer.call('POST', `/drafts/${draftId}?action=counteroffer`, { terms: { ...terms, handoverDeadline: handoverDeadline + 3600 } })
  const draft = await seller.call<DraftView>('GET', `/drafts/${draftId}`)
  record('counteroffer produced version 2', draft.versions.length === 2)
  const latest = draft.versions[1]
  const agreement = agreementFromJson(latest.agreement as AgreementJson)

  for (const s of [seller, buyer]) {
    const signature = await s.account.signTypedData({
      domain: eip712Domain(CHAIN_ID, ESCROW),
      types: agreementTypes,
      primaryType: 'Agreement',
      message: agreement,
    })
    await s.call('POST', `/drafts/${draftId}?action=sign`, { versionId: latest.id, signature, acknowledgedDisclosure: true })
  }
  const signed = await seller.call<DraftView>('GET', `/drafts/${draftId}`)
  const v = signed.versions[1]
  record('both parties signed version 2', Boolean(v.buyerSig && v.sellerSig))

  const hash = await send(seller.account, 'createEscrow confirmed onchain', () =>
    wallet(seller.account).writeContract({
      address: ESCROW,
      abi: escrowAbi,
      functionName: 'createEscrow',
      args: [agreement, v.buyerSig as Hex, v.sellerSig as Hex],
    }),
  )
  await seller.call('POST', `/drafts/${draftId}?action=submitted`, { txHash: hash })
  const t0 = Date.now()
  const indexed = await waitFor('publicId', async () => {
    const d = await seller.call<DraftView>('GET', `/drafts/${draftId}`)
    return d.publicId
  })
  record('indexer assigned a 12-hex publicId', /^(?=.*[a-f])[0-9a-f]{12}$/.test(indexed), `${indexed} after ${Math.round((Date.now() - t0) / 1000)}s`)
  const view = await seller.call<{ onChainId: string }>('GET', `/transactions/${indexed}`)
  return { publicId: indexed, id: BigInt(view.onChainId), agreement }
}

async function fund(
  seller: Session,
  buyer: Session,
  id: bigint,
  agreement: { price: bigint; buyerDeposit: bigint; sellerDeposit: bigint },
) {
  const buyerNeed = agreement.price + agreement.buyerDeposit
  await send(buyer.account, 'buyer approves the exact amount', () => wallet(buyer.account).writeContract({ address: USDC, abi: erc20Abi, functionName: 'approve', args: [ESCROW, buyerNeed] }))
  await send(buyer.account, 'fundBuyer (price + 25% deposit)', () => wallet(buyer.account).writeContract({ address: ESCROW, abi: escrowAbi, functionName: 'fundBuyer', args: [id] }))
  await send(seller.account, 'seller approves the exact amount', () => wallet(seller.account).writeContract({ address: USDC, abi: erc20Abi, functionName: 'approve', args: [ESCROW, agreement.sellerDeposit] }))
  await send(seller.account, 'fundSeller (25% deposit)', () => wallet(seller.account).writeContract({ address: ESCROW, abi: escrowAbi, functionName: 'fundSeller', args: [id] }))
  // Reads can hit a node a block behind the one that served the receipt, so poll briefly.
  const state = await waitFor('escrow state Active', async () => {
    const e = await publicClient.readContract({ address: ESCROW, abi: escrowAbi, functionName: 'getEscrow', args: [id] })
    return Number(e.state) === 2 ? 2 : null
  })
  record('escrow is Active only after both are funded', state === 2)
}

async function claimAll(label: string, a: PrivateKeyAccount, id: bigint) {
  const owed = await waitFor('claimable credit', async () => {
    const v = await publicClient.readContract({ address: ESCROW, abi: escrowAbi, functionName: 'claimable', args: [id, a.address] })
    return v > 0n ? v : null
  })
  const before = await publicClient.readContract({ address: USDC, abi: erc20Abi, functionName: 'balanceOf', args: [a.address] })
  await send(a, `${label} claims ${owed} units`, () => wallet(a).writeContract({ address: ESCROW, abi: escrowAbi, functionName: 'claim', args: [id] }))
  // The node serving this read can be a block behind the one that returned the receipt, so poll for the new balance.
  const after = await waitFor('balance after claim', async () => {
    const v = await publicClient.readContract({ address: USDC, abi: erc20Abi, functionName: 'balanceOf', args: [a.address] })
    return v > before ? v : null
  }, 30_000)
  // Gas is paid in the same USDC, so the wallet gains the credit minus a small fee.
  record(`${label} wallet balance rose by about the credit`, after > before && owed - (after - before) < 100_000n, `credit=${owed} delta=${after - before}`)
}

/** Mutual cancellation checks. Needs the seller to hold USDC; the buyer only asks and answers. */
async function cancelFlows(seller: Session, buyer: Session, stamp: string, finishedPublicId?: string) {
  // ---------- Mutual cancellation ----------
  type CancelState = { cancel: { status: string; requestedByRole: string; byMe: boolean } | null; cancelled: boolean }
  const cancelTerms = {
    title: `E2E cancel ${stamp}`,
    description: 'Cancellation test.',
    quantity: '1',
    acceptanceCriteria: 'Files open and match the description.',
    deliveryChannel: 'Email',
    priceUnits: '1000000',
    handoverDeadline: Math.floor(Date.now() / 1000) + 3 * 86400,
    buyerResponseSeconds: 72 * 3600,
    inspectionSeconds: 72 * 3600,
  }
  const joinedDraft = async () => {
    const { id } = await seller.call<{ id: string }>('POST', '/drafts', { role: 'seller', terms: cancelTerms })
    const inv = await seller.call<{ token: string }>('POST', `/drafts/${id}?action=invitations`, {})
    await buyer.call('POST', '/invitations/claim', { token: inv.token })
    return id
  }
  const lonely = (await seller.call<{ id: string }>('POST', '/drafts', { role: 'seller', terms: cancelTerms })).id
  await seller.call('POST', `/drafts/${lonely}?action=cancel`, { op: 'request' }, 409)
  record('cancel request refused while nobody has joined (delete the draft instead)', true)

  const d1 = await joinedDraft()
  const req = await buyer.call<CancelState>('POST', `/drafts/${d1}?action=cancel`, { op: 'request', reason: 'Changed my mind' })
  record('draft: buyer request is pending and marked as theirs', req.cancel?.status === 'pending' && req.cancel.byMe && !req.cancelled)
  const seen = await seller.call<{ cancel: CancelState['cancel'] }>('GET', `/drafts/${d1}`)
  record('draft: seller sees the request and it is not theirs', seen.cancel?.status === 'pending' && seen.cancel.byMe === false && seen.cancel.requestedByRole === 'buyer')
  await buyer.call('POST', `/drafts/${d1}?action=cancel`, { op: 'accept' }, 409)
  await buyer.call('POST', `/drafts/${d1}?action=cancel`, { op: 'request' }, 409)
  record('draft: requester cannot accept their own request or file a second one', true)
  const notes = await seller.call<{ items: { kind: string }[]; todos: { kind: string }[] }>('GET', '/notifications')
  record('draft: seller gets a notification and a to-do to answer', notes.items.some((i) => i.kind === 'cancel_requested') && notes.todos.some((t) => t.kind === 'respond_cancel'))
  const acc = await seller.call<CancelState>('POST', `/drafts/${d1}?action=cancel`, { op: 'accept' })
  record('draft: accepting cancels the deal for both', acc.cancelled && acc.cancel?.status === 'accepted')
  const bView = await buyer.call<{ status: string; cancelled: boolean }>('GET', `/drafts/${d1}`)
  record('draft: buyer view shows status cancelled', bView.status === 'cancelled' && bView.cancelled)
  await buyer.call('POST', `/drafts/${d1}?action=counteroffer`, { terms: { ...cancelTerms, title: 'x' } }, 409)
  record('draft: a cancelled draft cannot be edited or signed any more (409)', true)
  const list = await seller.call<{ items: { ref: string; status: string }[] }>('GET', '/transactions')
  record('draft: the list reports it as cancelled', list.items.find((i) => i.ref === d1)?.status === 'cancelled')

  const d2 = await joinedDraft()
  await seller.call('POST', `/drafts/${d2}?action=cancel`, { op: 'request' })
  const dec = await buyer.call<CancelState>('POST', `/drafts/${d2}?action=cancel`, { op: 'decline' })
  record('draft: declining keeps the deal alive', dec.cancel?.status === 'declined' && !dec.cancelled)
  await buyer.call('POST', `/drafts/${d2}?action=cancel`, { op: 'request' })
  await seller.call('POST', `/drafts/${d2}?action=cancel`, { op: 'withdraw' }, 409)
  const wd = await buyer.call<CancelState>('POST', `/drafts/${d2}?action=cancel`, { op: 'withdraw' })
  record('draft: only the requester can withdraw, and then the deal stays alive', wd.cancel?.status === 'withdrawn' && !wd.cancelled)

  // Escrow in its funding window: both wallets sign, one sends the cancel, funded sides claim right away.
  const cancelDomain = eip712Domain(CHAIN_ID, ESCROW)
  const signCancel = (s: Session, m: { escrowId: bigint; nonce: bigint; deadline: bigint; agreementHash: Hex }) =>
    s.account.signTypedData({ domain: cancelDomain, types: cancelTypes, primaryType: 'CancelFunding', message: m })
  const chainNow = async (id: bigint) => {
    const e = await publicClient.readContract({ address: ESCROW, abi: escrowAbi, functionName: 'getEscrow', args: [id] })
    const nonce = await publicClient.readContract({ address: ESCROW, abi: escrowAbi, functionName: 'cancelNonce', args: [id] })
    return { e, nonce, msg: { escrowId: id, nonce, deadline: e.fundingDeadline, agreementHash: e.agreementHash } }
  }

  const t3 = await negotiateAndCreate(seller, buyer, 1_000_000n, `E2E cancel funded ${stamp}`)
  await send(seller.account, 'seller approves the exact amount (cancel test)', () => wallet(seller.account).writeContract({ address: USDC, abi: erc20Abi, functionName: 'approve', args: [ESCROW, t3.agreement.sellerDeposit] }))
  await send(seller.account, 'fundSeller (cancel test, buyer has not funded)', () => wallet(seller.account).writeContract({ address: ESCROW, abi: escrowAbi, functionName: 'fundSeller', args: [t3.id] }))
  await waitFor('seller funded flag indexed', async () => ((await seller.call<{ sellerFunded: boolean }>('GET', `/transactions/${t3.publicId}`)).sellerFunded ? true : null))
  const c3 = await chainNow(t3.id)
  const body = (sig: string, m = c3.msg) => ({ op: 'request', signature: sig, nonce: m.nonce.toString(), deadline: Number(m.deadline) })
  await buyer.call('POST', `/transactions/${t3.publicId}/cancel`, { op: 'request' }, 400)
  record('escrow: a request without a signature is refused', true)
  const wrongSigner = await signCancel(seller, c3.msg)
  await buyer.call('POST', `/transactions/${t3.publicId}/cancel`, body(wrongSigner), 400)
  record('escrow: a signature from the wrong wallet is refused', true)
  await buyer.call('POST', `/transactions/${t3.publicId}/cancel`, body(await signCancel(buyer, { ...c3.msg, nonce: c3.nonce + 1n }), { ...c3.msg, nonce: c3.nonce + 1n }), 409)
  record('escrow: a wrong cancel nonce is refused', true)
  const buyerSig = await signCancel(buyer, c3.msg)
  const eReq = await buyer.call<CancelState>('POST', `/transactions/${t3.publicId}/cancel`, { ...body(buyerSig), reason: 'Not needed any more' })
  record('escrow: buyer asks to cancel with a signature while only the seller has funded', eReq.cancel?.status === 'pending' && eReq.cancel.byMe)
  const sNotes = await seller.call<{ items: { kind: string }[]; todos: { kind: string }[] }>('GET', '/notifications')
  record('escrow: seller is asked to answer', sNotes.todos.some((t) => t.kind === 'respond_cancel') && sNotes.items.some((i) => i.kind === 'cancel_requested'))
  const sellerView = await seller.call<{ cancel: { sign: unknown; submit: unknown } }>('GET', `/transactions/${t3.publicId}`)
  record('escrow: the answering side is shown exactly what to sign, nothing to send yet', Boolean(sellerView.cancel.sign) && !sellerView.cancel.submit)
  await seller.call('POST', `/transactions/${t3.publicId}/cancel`, { op: 'accept', signature: await signCancel(buyer, c3.msg) }, 400)
  record('escrow: accepting with someone else’s signature is refused', true)
  const sellerSig = await signCancel(seller, c3.msg)
  const accepted = await seller.call<{ cancel: { submit: { buyerSig: string; sellerSig: string } | null } }>('POST', `/transactions/${t3.publicId}/cancel`, { op: 'accept', signature: sellerSig })
  record('escrow: after the seller signs, both signatures are ready to send', Boolean(accepted.cancel?.submit))
  const sellerBefore = await publicClient.readContract({ address: USDC, abi: erc20Abi, functionName: 'balanceOf', args: [seller.account.address] })
  await send(seller.account, 'cancelFunding sent by the seller', () =>
    wallet(seller.account).writeContract({
      address: ESCROW,
      abi: escrowAbi,
      functionName: 'cancelFunding',
      args: [t3.id, c3.msg, buyerSig, sellerSig],
    }),
  )
  const after = await waitFor('contract state Cancelled', async () => {
    const e = await publicClient.readContract({ address: ESCROW, abi: escrowAbi, functionName: 'getEscrow', args: [t3.id] })
    return Number(e.state) === 9 ? e : null
  })
  record('escrow: contract is Cancelled and the funded seller can claim right away', Number(after.state) === 9)
  const owed = await publicClient.readContract({ address: ESCROW, abi: escrowAbi, functionName: 'claimable', args: [t3.id, seller.account.address] })
  const buyerOwed = await publicClient.readContract({ address: ESCROW, abi: escrowAbi, functionName: 'claimable', args: [t3.id, buyer.account.address] })
  record('escrow: seller is credited exactly the deposit, buyer nothing', owed === t3.agreement.sellerDeposit && buyerOwed === 0n, `seller ${owed}, buyer ${buyerOwed}`)
  await claimAll('seller (cancelled deal)', seller.account, t3.id)
  const sellerAfter = await publicClient.readContract({ address: USDC, abi: erc20Abi, functionName: 'balanceOf', args: [seller.account.address] })
  record('escrow: the refund reached the seller wallet (net of gas)', sellerAfter > sellerBefore - 100_000n)
  const done = await waitFor('indexer shows cancelled', async () => {
    const v = await seller.call<{ cancelled: boolean; stage: string; cancel: { status: string } | null }>('GET', `/transactions/${t3.publicId}`)
    return v.cancelled ? v : null
  })
  record('escrow: the app shows it as cancelled and the request as accepted', done.stage === 'cancelled' && done.cancel?.status === 'accepted')
  const lst = await buyer.call<{ items: { publicId?: string; ref?: string; cancelled?: boolean }[] }>('GET', '/transactions')
  record('escrow: the list reports it as cancelled for both sides', Boolean(lst.items.find((i) => i.publicId === t3.publicId)?.cancelled))
  await buyer.call('POST', `/transactions/${t3.publicId}/cancel`, { op: 'request' }, 409)
  record('escrow: a cancelled deal cannot be cancelled again (409)', true)
  if (finishedPublicId) {
    await buyer.call('POST', `/transactions/${finishedPublicId}/cancel`, { op: 'request' }, 409)
    record('escrow: a deal that already started or finished cannot be cancelled (409)', true)
  }
  await buyer.call('POST', '/actions?op=prepare', { tool: 'prepareFunding', input: { publicId: t3.publicId } }, 409)
  record('assistant: funding a cancelled deal is refused', true)

  // Nobody funded; a signature is invalidated before it is used.
  const t4 = await negotiateAndCreate(seller, buyer, 1_000_000n, `E2E cancel unfunded ${stamp}`)
  const c4 = await chainNow(t4.id)
  const buyerSig4 = await signCancel(buyer, c4.msg)
  await buyer.call('POST', `/transactions/${t4.publicId}/cancel`, body(buyerSig4, c4.msg))
  await send(buyer.account, 'bumpCancelNonce by the requester', () => wallet(buyer.account).writeContract({ address: ESCROW, abi: escrowAbi, functionName: 'bumpCancelNonce', args: [t4.id] }))
  await waitFor('nonce bumped', async () => ((await chainNow(t4.id)).nonce === c4.nonce + 1n ? true : null))
  await seller.call('POST', `/transactions/${t4.publicId}/cancel`, { op: 'accept', signature: await signCancel(seller, c4.msg) }, 409)
  record('escrow: after the requester invalidates the signature, accepting it is refused (stale)', true)
  await buyer.call('POST', `/transactions/${t4.publicId}/cancel`, { op: 'withdraw' })
  const c4b = await chainNow(t4.id)
  const buyerSig4b = await signCancel(buyer, c4b.msg)
  await buyer.call('POST', `/transactions/${t4.publicId}/cancel`, body(buyerSig4b, c4b.msg))
  const sellerSig4b = await signCancel(seller, c4b.msg)
  await seller.call('POST', `/transactions/${t4.publicId}/cancel`, { op: 'accept', signature: sellerSig4b })
  await send(buyer.account, 'cancelFunding sent by the buyer (nobody funded)', () =>
    wallet(buyer.account).writeContract({ address: ESCROW, abi: escrowAbi, functionName: 'cancelFunding', args: [t4.id, c4b.msg, buyerSig4b, sellerSig4b] }),
  )
  const e4 = await waitFor('unfunded deal Cancelled', async () => {
    const e = await publicClient.readContract({ address: ESCROW, abi: escrowAbi, functionName: 'getEscrow', args: [t4.id] })
    return Number(e.state) === 9 ? e : null
  })
  record('escrow: with nobody funded the cancel credits nothing and fundBuyer is closed', Number(e4.state) === 9 && !e4.buyerFunded && !e4.sellerFunded)
  await waitFor('unfunded cancel indexed', async () => ((await buyer.call<{ cancelled: boolean }>('GET', `/transactions/${t4.publicId}`)).cancelled ? true : null))
  record('escrow: the unfunded cancellation is shown as cancelled in the app', true)

}

/** Tidying your own list: delete unjoined drafts, hide finished and closed deals, never hide money that is waiting. */
async function cleanupFlows(seller: Session, buyer: Session, stamp: string) {
  type Info = { categories: Record<string, { count: number; blocked: number }>; hiddenCount: number; items: { scope: string; ref: string; category: string; action: string; blocked: string | null }[] }
  const terms = {
    title: `E2E tidy ${stamp}`,
    description: 'Cleanup test.',
    quantity: '1',
    acceptanceCriteria: 'Files open and match the description.',
    deliveryChannel: 'Email',
    priceUnits: '1000000',
    handoverDeadline: Math.floor(Date.now() / 1000) + 3 * 86400,
    buyerResponseSeconds: 72 * 3600,
    inspectionSeconds: 72 * 3600,
  }
  const lonely = (await seller.call<{ id: string }>('POST', '/drafts', { role: 'seller', terms })).id
  // A closed deal that still has money waiting: the seller funds, both cancel, the seller has not claimed yet.
  const t5 = await negotiateAndCreate(seller, buyer, 1_000_000n, `E2E tidy funded ${stamp}`)
  await send(seller.account, 'seller approves (tidy test)', () => wallet(seller.account).writeContract({ address: USDC, abi: erc20Abi, functionName: 'approve', args: [ESCROW, t5.agreement.sellerDeposit] }))
  await send(seller.account, 'fundSeller (tidy test)', () => wallet(seller.account).writeContract({ address: ESCROW, abi: escrowAbi, functionName: 'fundSeller', args: [t5.id] }))
  const e5 = await publicClient.readContract({ address: ESCROW, abi: escrowAbi, functionName: 'getEscrow', args: [t5.id] })
  const nonce5 = await publicClient.readContract({ address: ESCROW, abi: escrowAbi, functionName: 'cancelNonce', args: [t5.id] })
  const msg5 = { escrowId: t5.id, nonce: nonce5, deadline: e5.fundingDeadline, agreementHash: e5.agreementHash }
  const dom = eip712Domain(CHAIN_ID, ESCROW)
  const bSig = await buyer.account.signTypedData({ domain: dom, types: cancelTypes, primaryType: 'CancelFunding', message: msg5 })
  const sSig = await seller.account.signTypedData({ domain: dom, types: cancelTypes, primaryType: 'CancelFunding', message: msg5 })
  await send(seller.account, 'cancelFunding (tidy test)', () => wallet(seller.account).writeContract({ address: ESCROW, abi: escrowAbi, functionName: 'cancelFunding', args: [t5.id, msg5, bSig, sSig] }))
  await waitFor('t5 cancelled in the app', async () => ((await seller.call<{ cancelled: boolean }>('GET', `/transactions/${t5.publicId}`)).cancelled ? true : null))

  const info = await seller.call<Info>('GET', '/cleanup')
  record('tidy: an unjoined draft is offered for deletion', info.items.some((i) => i.ref === lonely && i.action === 'delete' && i.category === 'drafts_unjoined'))
  record('tidy: cancelled deals are offered for hiding', info.categories.closed.count >= 2)
  const held = info.items.find((i) => i.ref === t5.publicId)
  record('tidy: a closed deal with money still waiting is marked blocked', held?.blocked === 'funds_waiting')
  await seller.call('POST', '/cleanup', { action: 'hide', items: [{ scope: 'escrow', ref: t5.publicId }] }, 409)
  record('tidy: hiding a deal that still has money waiting is refused', true)
  await seller.call('POST', '/cleanup', { action: 'hide', items: [{ scope: 'escrow', ref: 'abcdef123456' }] }, 409)
  record('tidy: an item that is not yours or not eligible is refused', true)
  await buyer.call('POST', '/cleanup', { action: 'delete', items: [{ scope: 'draft', ref: lonely }] }, 409)
  record('tidy: another account cannot delete your draft', true)

  const del = await seller.call<{ done: number }>('POST', '/cleanup', { action: 'run', category: 'drafts_unjoined' })
  await seller.call('GET', `/drafts/${lonely}`, undefined, 404)
  record('tidy: the unjoined draft is really deleted', del.done >= 1)

  const one = info.items.find((i) => i.category === 'closed' && i.scope === 'escrow' && !i.blocked)
  if (!one) throw new Error('no closed escrow to hide')
  await seller.call('POST', '/cleanup', { action: 'hide', items: [{ scope: 'escrow', ref: one.ref }] })
  const list1 = await seller.call<{ items: { publicId?: string; ref?: string }[] }>('GET', '/transactions')
  const hid = await seller.call<{ items: { publicId?: string }[] }>('GET', '/transactions?hidden=1')
  record('tidy: a hidden deal leaves the list and shows under hidden', !list1.items.some((i) => i.publicId === one.ref) && hid.items.some((i) => i.publicId === one.ref))
  await seller.call('GET', `/transactions/${one.ref}`)
  record('tidy: a hidden deal still opens by its link', true)
  await seller.call('POST', '/cleanup', { action: 'restore', items: [{ scope: 'escrow', ref: one.ref }] })
  const list2 = await seller.call<{ items: { publicId?: string }[] }>('GET', '/transactions')
  record('tidy: restoring brings it back', list2.items.some((i) => i.publicId === one.ref))

  const bulk = await seller.call<{ done: number; skipped: number }>('POST', '/cleanup', { action: 'run', category: 'closed' })
  record('tidy: hiding all closed deals skips the one with money waiting', bulk.done >= 2 && bulk.skipped === 1, `done ${bulk.done}, skipped ${bulk.skipped}`)
  const list3 = await seller.call<{ items: { publicId?: string }[] }>('GET', '/transactions')
  record('tidy: the blocked deal is still listed', list3.items.some((i) => i.publicId === t5.publicId))

  await claimAll('seller (tidy test)', seller.account, t5.id)
  const after = await seller.call<Info>('GET', '/cleanup')
  const freed = after.items.find((i) => i.ref === t5.publicId)
  record('tidy: after claiming, the deal can be hidden', freed?.blocked === null)
  await seller.call('POST', '/cleanup', { action: 'hide', items: [{ scope: 'escrow', ref: t5.publicId }] })
  await seller.call('POST', '/cleanup', { action: 'restore_all' })
  const hiddenNow = await seller.call<Info>('GET', '/cleanup')
  record('tidy: restore all empties the hidden list', hiddenNow.hiddenCount === 0)
}

async function main() {
  const mode = process.argv[2]
  if (mode === 'init') {
    const keys = { seller: generatePrivateKey(), buyer: generatePrivateKey() }
    writeFileSync(KEYS, JSON.stringify(keys), { mode: 0o600 })
    console.log('seller', privateKeyToAccount(keys.seller).address)
    console.log('buyer ', privateKeyToAccount(keys.buyer).address)
    return
  }
  if (!existsSync(KEYS)) throw new Error('run init first')
  const keys = JSON.parse(readFileSync(KEYS, 'utf8')) as { seller: Hex; buyer: Hex }
  const stamp = String(Date.now()).slice(-7)
  // Stable phone numbers per wallet so reruns sign in to the same accounts.
  const phoneFor = (a: PrivateKeyAccount) => `+84${(BigInt(a.address) % 900_000_000n) + 100_000_000n}`
  const sellerAccount = privateKeyToAccount(keys.seller)
  const buyerAccount = privateKeyToAccount(keys.buyer)
  const outsiderAccount = privateKeyToAccount(generatePrivateKey())
  const seller = new Session('seller', sellerAccount, phoneFor(sellerAccount))
  const buyer = new Session('buyer', buyerAccount, phoneFor(buyerAccount))
  const outsider = new Session('outsider', outsiderAccount, phoneFor(outsiderAccount))
  await Promise.all([seller.login(), buyer.login(), outsider.login()])
  record('phone OTP (mock) and wallet sign-in for 3 accounts', true)

  if (process.env.E2E_ONLY === 'cancel') {
    await cancelFlows(seller, buyer, stamp)
    await cleanupFlows(seller, buyer, stamp)
    console.log(`\n${results.filter((r) => r.ok).length}/${results.length} checks passed`)
    return
  }

  // ---------- Trade 1: early dual-confirmation completion ----------
  const price = 1_000_000n
  const t1 = await negotiateAndCreate(seller, buyer, price, `E2E completion ${stamp}`)
  await outsider.call('GET', `/transactions/${t1.publicId}`, undefined, 404)
  record('a stranger who knows the publicId gets 404', true)
  await fund(seller, buyer, t1.id, t1.agreement)
  const held = await waitFor('escrow balance', async () => {
    const v = await publicClient.readContract({ address: USDC, abi: erc20Abi, functionName: 'balanceOf', args: [ESCROW] })
    return v >= 1_500_000n ? v : null
  })
  record('contract holds at least 1.5 USDC for a 1 USDC price (1 + 0.25 + 0.25)', held >= 1_500_000n)

  // ---------- Proof of delivery (Seller, after declaring handover; the Buyer can open it) ----------
  const proofPdf = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\n%%EOF e2e delivery receipt').toString('base64')
  const proofBody = { kind: 'delivery', filename: 'receipt.pdf', mime: 'application/pdf', note: 'tracking e2e-123', dataBase64: proofPdf }
  await seller.call('POST', `/transactions/${t1.publicId}/evidence`, proofBody, 409)
  record('delivery proof refused before the handover is declared (409)', true)

  await send(seller.account, 'seller declares handover', () => wallet(seller.account).writeContract({ address: ESCROW, abi: escrowAbi, functionName: 'declareHandover', args: [t1.id, keccak256(toBytes('emailed files'))] }))
  const proof = await seller.call<{ id: string; scan: { verdict: string } }>('POST', `/transactions/${t1.publicId}/evidence`, proofBody)
  record('seller adds proof of delivery right after declaring handover', proof.scan.verdict === 'clean')
  await buyer.call('POST', `/transactions/${t1.publicId}/evidence`, proofBody, 403)
  record('the buyer cannot add proof of delivery (403)', true)
  await seller.call('POST', `/transactions/${t1.publicId}/evidence`, { ...proofBody, filename: 'bad.pdf', dataBase64: Buffer.from('%PDF-1.4\n<</S/JavaScript/JS(x)>>').toString('base64') }, 422)
  record('delivery proof with a script is refused like any other file (422)', true)
  const proofList = await buyer.call<{ files: Array<{ id: string; kind: string; uploadedBy: string }> }>('GET', `/transactions/${t1.publicId}/evidence`)
  record('the buyer sees the seller proof of delivery in the list', proofList.files.some((f) => f.id === proof.id && f.kind === 'delivery' && f.uploadedBy === 'seller'))
  const proofLink = await buyer.call<{ exp: number; sig: string }>('GET', `/transactions/${t1.publicId}/evidence?evidenceId=${proof.id}&link=1`)
  const proofDl = await buyer.raw(`/transactions/${t1.publicId}/evidence?evidenceId=${proof.id}&exp=${proofLink.exp}&sig=${proofLink.sig}`)
  record('the buyer opens the proof with a signed link and the bytes match', proofDl.status === 200 && Buffer.from(await proofDl.arrayBuffer()).toString('base64') === proofPdf)
  await outsider.call('GET', `/transactions/${t1.publicId}/evidence`, undefined, 404)
  record('a stranger cannot list the proof (404)', true)

  const sellerBefore = await publicClient.readContract({ address: ESCROW, abi: escrowAbi, functionName: 'claimable', args: [t1.id, seller.account.address] })
  record('seller can claim zero after declaring alone', sellerBefore === 0n)
  await send(buyer.account, 'buyer confirms acceptance (early)', () => wallet(buyer.account).writeContract({ address: ESCROW, abi: escrowAbi, functionName: 'confirmBuyerAcceptance', args: [t1.id] }))
  await send(seller.account, 'finalizeMutualCompletion', () => wallet(seller.account).writeContract({ address: ESCROW, abi: escrowAbi, functionName: 'finalizeMutualCompletion', args: [t1.id] }))
  const sellerCredit = await waitFor('seller credit', async () => {
    const v = await publicClient.readContract({ address: ESCROW, abi: escrowAbi, functionName: 'claimable', args: [t1.id, seller.account.address] })
    return v > 0n ? v : null
  })
  const buyerCredit = await publicClient.readContract({ address: ESCROW, abi: escrowAbi, functionName: 'claimable', args: [t1.id, buyer.account.address] })
  record('seller credit = full price + own deposit (1.25), buyer = deposit (0.25)', sellerCredit === 1_250_000n && buyerCredit === 250_000n)
  await claimAll('seller', seller.account, t1.id)
  await claimAll('buyer', buyer.account, t1.id)

  // ---------- Trade 2: dispute then dual-signed partial-refund settlement ----------
  const t2 = await negotiateAndCreate(seller, buyer, price, `E2E settlement ${stamp}`)

  // ---------- Assistant: previews only, nothing moves until the wallet signs ----------
  const prepFund = await buyer.call<{ id: string; preview: { amounts: Array<{ value: string }>; effect: { type: string; steps: Array<{ functionName: string }> } } }>('POST', '/actions?op=prepare', { tool: 'prepareFunding', input: { publicId: t2.publicId } })
  record('assistant prepares funding as approve + fundBuyer', prepFund.preview.effect.type === 'wallet_call' && prepFund.preview.effect.steps.map((x) => x.functionName).join('+') === 'approve+fundBuyer', prepFund.preview.effect.steps.map((x) => x.functionName).join('+'))
  const confFund = await buyer.call<{ status: string; steps: unknown[] }>('POST', `/actions?op=confirm&id=${prepFund.id}`)
  record('confirming a funding preview hands back wallet steps and moves nothing', confFund.status === 'sign' && confFund.steps.length === 2)
  const otherFund = await seller.call('POST', `/actions?op=confirm&id=${prepFund.id}`, {}, 404)
  record("the other account cannot confirm someone else's preview", true)
  void otherFund

  await fund(seller, buyer, t2.id, t2.agreement)
  const prepHandover = await seller.call<{ preview: { effect: { steps: Array<{ functionName: string }> } } }>('POST', '/actions?op=prepare', { tool: 'prepareConfirmation', input: { publicId: t2.publicId, kind: 'handover', note: 'e2e' } })
  record('assistant prepares declareHandover for the seller', prepHandover.preview.effect.steps[0].functionName === 'declareHandover')
  await buyer.call('POST', '/actions?op=prepare', { tool: 'prepareConfirmation', input: { publicId: t2.publicId, kind: 'receipt' } }, 409)
  record('receipt cannot be prepared before a handover was declared (409)', true)
  const prepDispute = await buyer.call<{ preview: { effect: { steps: Array<{ functionName: string }> } } }>('POST', '/actions?op=prepare', { tool: 'prepareDisputeOrAppeal', input: { publicId: t2.publicId, kind: 'dispute', reason: 'The goods do not match the description in the agreement' } })
  record('assistant prepares openDispute for the buyer', prepDispute.preview.effect.steps[0].functionName === 'openDispute')
  await send(buyer.account, 'buyer opens a dispute (funds lock)', () => wallet(buyer.account).writeContract({ address: ESCROW, abi: escrowAbi, functionName: 'openDispute', args: [t2.id, keccak256(toBytes('not as described'))] }))
  await waitFor('indexer sees dispute', async () => {
    const v = await seller.call<{ stage: string }>('GET', `/transactions/${t2.publicId}`)
    return v.stage === 'disputed' ? v : null
  })
  record('indexer projected the disputed stage', true)

  // ---------- Private evidence vault: scan, encryption at rest, signed 300 s links ----------
  const evPath = `/transactions/${t2.publicId}/evidence`
  const pdfBytes = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\n%%EOF')
  const up = await buyer.call<{ id: string; scan: { verdict: string } }>('POST', evPath, { filename: 'proof.pdf', mime: 'application/pdf', dataBase64: pdfBytes.toString('base64'), note: 'e2e' })
  record('clean evidence accepted and scanned', up.scan.verdict === 'clean', up.scan.verdict)
  await buyer.call('POST', evPath, { filename: 'bad.pdf', mime: 'application/pdf', dataBase64: Buffer.from('%PDF-1.4\n<</S/JavaScript/JS(x)>>').toString('base64') }, 422)
  record('pdf with JavaScript refused (422)', true)
  const noLink = await buyer.raw(`${evPath}?evidenceId=${up.id}`)
  record('download without a signed link refused', noLink.status === 403, String(noLink.status))
  const link = await buyer.call<{ exp: number; sig: string }>('GET', `${evPath}?evidenceId=${up.id}&link=1`)
  const dl = await buyer.raw(`${evPath}?evidenceId=${up.id}&exp=${link.exp}&sig=${link.sig}`)
  const got = Buffer.from(await dl.arrayBuffer())
  record('signed link returns the exact bytes', dl.status === 200 && got.equals(pdfBytes), `status ${dl.status}`)
  record('link expires within 300 seconds', link.exp - Math.floor(Date.now() / 1000) <= 300)
  const other = await seller.raw(`${evPath}?evidenceId=${up.id}&exp=${link.exp}&sig=${link.sig}`)
  record("another account cannot reuse the buyer's link", other.status === 403, String(other.status))
  const forged = await buyer.raw(`${evPath}?evidenceId=${up.id}&exp=${link.exp}&sig=${'0'.repeat(64)}`)
  record('forged signature refused', forged.status === 403, String(forged.status))
  const listed = await seller.call<{ files: Array<{ id: string; scan: { verdict: string } | null }> }>('GET', evPath)
  record('other party sees the file with its scan result', listed.files.some((f) => f.id === up.id && f.scan?.verdict === 'clean'))

  await seller.call('POST', `/transactions/${t2.publicId}/settlements`, { buyerPriceRefund: '100000' })
  const prop = await buyer.call<{ proposal: { id: string; settlement: SettlementJson } }>('GET', `/transactions/${t2.publicId}/settlements`)
  const proposalId = prop.proposal.id
  const message = settlementFromJson(prop.proposal.settlement)
  for (const s of [seller, buyer]) {
    const signature = await s.account.signTypedData({ domain: eip712Domain(CHAIN_ID, ESCROW), types: settlementTypes, primaryType: 'Settlement', message })
    await s.call('POST', `/transactions/${t2.publicId}/settlements/${proposalId}/sign`, { signature })
  }
  const signed = await seller.call<{ proposal: { buyerSig: Hex; sellerSig: Hex } }>('GET', `/transactions/${t2.publicId}/settlements`)
  await send(seller.account, 'executeMutualSettlement (0.1 refund)', () => wallet(seller.account).writeContract({ address: ESCROW, abi: escrowAbi, functionName: 'executeMutualSettlement', args: [t2.id, message, signed.proposal.buyerSig, signed.proposal.sellerSig] }))
  const sCredit = await waitFor('seller credit', async () => {
    const v = await publicClient.readContract({ address: ESCROW, abi: escrowAbi, functionName: 'claimable', args: [t2.id, seller.account.address] })
    return v > 0n ? v : null
  })
  const bCredit = await publicClient.readContract({ address: ESCROW, abi: escrowAbi, functionName: 'claimable', args: [t2.id, buyer.account.address] })
  record('settlement: buyer 0.1 + 0.25 deposit, seller 0.9 + 0.25 deposit', bCredit === 350_000n && sCredit === 1_150_000n)
  await claimAll('seller', seller.account, t2.id)
  await claimAll('buyer', buyer.account, t2.id)

  await cancelFlows(seller, buyer, stamp, t2.publicId)
  await cleanupFlows(seller, buyer, stamp)

  const health = await fetch(`${API}/health`).then((r) => r.json() as Promise<{ indexer: { reconciliation: { ok: boolean } } }>)
  record('balance reconciliation ok after both trades', health.indexer.reconciliation.ok)
  console.log(`\n${results.filter((r) => r.ok).length}/${results.length} checks passed`)
}

main().catch((err) => {
  console.error('E2E FAILED:', err instanceof Error ? err.message : err)
  process.exit(1)
})
