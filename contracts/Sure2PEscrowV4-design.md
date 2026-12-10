# Sure2PEscrowV4: cancel during funding, refund immediately

This is a **delta** design on top of `Sure2PEscrowV3-design.md`. Everything not listed here is copied unchanged from V3 (funding, handover, overdue, dispute, mutual settlement, rulings, appeal, evidence anchoring, roles, claim). Read V3 first for terminology, actors and the flow of funds.

## 1. Metadata

- Status: Draft, waiting for owner approval
- Target chain: Arc Testnet (5042002), Solidity ^0.8.20, OpenZeppelin 5.6.1, Foundry, Cancun
- Base: `contracts/Sure2PEscrowV3.sol` copied to a new file `Sure2PEscrowV4.sol`; V3 stays deployed and untouched
- Reviews: [ ] Design (owner)  [ ] Security (automated review, two rounds)  [ ] Tests  [ ] Static analysis

## 2. Action items (living)

- Owner to confirm: deploy V4 to a new address and move the app to it (V3 deals leave the app, see section 12).

## 3. Goals and non-goals

Goals
- While an escrow is still in its funding window, both sides can cancel it together and each side that already funded can **claim its money back right away**, without waiting for the 24 hour deadline.
- Cancellation needs a signature from both buyer and seller. Nobody, including the owner, arbiter and reviewer, can cancel for them.

Non-goals
- No unilateral cancel. One side cannot take its money back before the deadline on its own.
- No change to cancelling an escrow that is already active; that stays on mutual settlement and the dispute process.
- No penalty on cancellation, no fee, no change to roles, rulings or the registry.
- No automatic action when someone stays silent (still no auto release).

## 4. Requirements

Functional
- F1. In state `Funding`, a call carrying both parties' signatures moves the escrow to a new terminal state `Cancelled`.
- F2. In the same call, each side that funded is credited exactly what it paid (buyer: price plus buyer deposit; seller: seller deposit). Nothing is credited for a side that did not fund.
- F3. Credited money leaves only through the existing `claim`, by the credited wallet, to itself.

Security (each is a test)
- S1. Without both valid signatures the cancel reverts. A signature for another escrow, another agreement, another chain, another contract, a stale nonce or a past deadline reverts.
- S2. Only state `Funding` can be cancelled; any other state reverts. After `Cancelled`, `fundBuyer`, `fundSeller`, `expireUnfunded` and a second cancel all revert.
- S3. Conservation: `balance >= totalOutstanding` always, and cancelling changes `totalOutstanding` by zero (money is already counted when funded).
- S4. A signed cancellation can be invalidated by either party before it is used (`bumpCancelNonce`).
- S5. Owner, arbiter, reviewer and penalty wallet have no power over a cancel and cannot receive its refunds.

## 5. Terminology and actors

| Actor | On/off chain | Trust | What it can do here |
|---|---|---|---|
| Buyer, Seller | both | untrusted, but each controls its own money | sign a cancellation, submit it, invalidate unused signatures, claim their own refund |
| Anyone | onchain | untrusted | submit a cancellation that already holds both valid signatures |
| Owner, Arbiter, Reviewer | onchain | semi-trusted | nothing new |
| App server | off chain | semi-trusted | stores the first signature until the other side answers; cannot forge either |

## 6. Language and runtime

Same as V3 (Solidity ^0.8.20, OpenZeppelin 5.6.1, Cancun). The new code reuses V3's `_checkSignatures` (EIP-712, ERC-1271 for contract wallets), `_credit`, `_getEscrow`, `_requireState` and `nonReentrant`. No new dependency.

## 7. Execution model

One atomic call. It makes no external token call (it only writes credits), so it has no reentrancy surface of its own. `nonReentrant` is kept for consistency. Order: checks, effects (state, nonce, credits), event. Funds never leave the contract here; they leave only in `claim`.

## 8. Standards

EIP-712 typed data with the existing domain (`name "Sure2PEscrow"`, version bumped to `"4"`, chain id, contract address). ERC-1271 accepted through the existing signature helper. ERC-20 USDC unchanged.

## 9. Architecture and flow of funds

```mermaid
sequenceDiagram
  participant A as Side that asks
  participant App as App server
  participant B as Other side
  participant C as Escrow V4
  A->>A: sign CancelFunding (deadline = funding deadline)
  A->>App: request + signature (stored, shown to B only)
  B->>B: read the request, sign the same CancelFunding
  B->>C: cancelFunding(request, sigBuyer, sigSeller)
  C->>C: state Funding to Cancelled, credit funded sides
  A->>C: claim(id)
  B->>C: claim(id)
```

| Step | Who moves what | Invariant |
|---|---|---|
| Fund (unchanged) | side pays into the contract, counted in `totalOutstanding` | balance >= outstanding |
| `cancelFunding` | no tokens move; `credits[id][side] += amount paid` | outstanding unchanged; credits sum = funded total |
| `claim` (unchanged) | credited wallet pulls its credit | outstanding drops by the amount paid out |

Resting-state invariant: contract balance is at least `totalOutstanding`; a cancelled escrow holds only unclaimed credits.

## 10. Contract design

### 10.1 Types and storage (appended; V3 layout otherwise identical)

- `State` enum: append `Cancelled` after `ExpiredUnfunded` (value 9). All existing values keep their numbers.
- `struct CancelRequest { uint256 escrowId; uint256 nonce; uint64 deadline; bytes32 agreementHash; }`
- `bytes32 public constant CANCEL_TYPEHASH = keccak256("CancelFunding(uint256 escrowId,uint256 nonce,uint64 deadline,bytes32 agreementHash)")`
- `mapping(uint256 escrowId => uint256) public cancelNonce` (a separate counter, so it cannot collide with the settlement nonce).

### 10.2 Functions

| Function | Caller | State change | Events | Reverts |
|---|---|---|---|---|
| `cancelFunding(uint256 id, CancelRequest c, bytes buyerSig, bytes sellerSig)` | anyone | state to `Cancelled`; `cancelNonce[id]++`; credit funded sides | `FundingCancelled`, `CreditAssigned` per credited side | not `Funding` (`InvalidState`); `block.timestamp > c.deadline` (`DeadlinePassed`); `c.escrowId != id`, `c.nonce != cancelNonce[id]` or `c.agreementHash` mismatch (`InvalidCancellation`); bad signatures |
| `bumpCancelNonce(uint256 id)` | buyer or seller of the escrow | `cancelNonce[id]++` (all unused signatures stop working) | `CancelNonceBumped` | not a party (`Unauthorized`); not `Funding` |
| `hashCancel(CancelRequest c)` view | anyone | none | none | none |

Pseudocode

```
function cancelFunding(id, c, buyerSig, sellerSig) external nonReentrant {
  e = _getEscrow(id); _requireState(e, Funding)
  if (block.timestamp > c.deadline) revert DeadlinePassed()
  if (c.escrowId != id || c.nonce != cancelNonce[id] || c.agreementHash != e.agreementHash) revert InvalidCancellation()
  _checkSignatures(e.buyer, e.seller, hashCancel(c), buyerSig, sellerSig)
  e.state = Cancelled; ++cancelNonce[id]
  if (e.buyerFunded)  _credit(id, e.buyer,  e.price + e.buyerDeposit)
  if (e.sellerFunded) _credit(id, e.seller, e.sellerDeposit)
  emit FundingCancelled(id, buyerRefund, sellerRefund)
}
```

### 10.3 Events

| Event | Params | Emitted when |
|---|---|---|
| `FundingCancelled` | `escrowId` (indexed), `buyerRefund`, `sellerRefund` | a cancel succeeds |
| `CancelNonceBumped` | `escrowId` (indexed), `newNonce` | a party invalidates unused signatures |

### 10.4 Roles

No new role. The constructor, the owner, arbiter, reviewer and penalty wallet rules from V3 are copied unchanged (same four addresses at deployment).

## 11. Security considerations

| Vulnerability | Applicable | Mitigation |
|---|---|---|
| Reentrancy | No token call in the function | CEI order, `nonReentrant` |
| Access control | Yes | Only the two parties' signatures authorise it; `bumpCancelNonce` limited to the two parties |
| Overflow | Checked arithmetic | No `unchecked` added |
| Signature replay | Yes | domain (name, version 4, chain id, contract), escrow id, agreement hash, `cancelNonce`, deadline; terminal state after use |
| Front-running | A third party can submit a ready cancel | Harmless: it only completes what both signed; refunds go to the funded wallets |
| Stale signature abuse | Yes | `deadline` set by the app to the funding deadline; either party can `bumpCancelNonce` |
| Denial of service | No loop, pull-based refunds | A refund recipient that cannot receive does not block the other (separate credits) |
| Approval persistence | Allowances unchanged | Cancelled escrow pulls nothing; the app tells users to reset approvals if they wish |
| Centralization | None added | Owner and judges have no cancel power |
| Timestamp dependence | Deadline compared to `block.timestamp` | Minutes of drift do not matter |

## 12. Migration

V4 is a new contract at a new address with the same constructor arguments as V3 (USDC, registry, penalty wallet, owner, arbiter, reviewer: the same six values). V3 cannot be upgraded. After moving the app to V4, V3 deals no longer appear in the app; any money still in V3 can be recovered straight on V3 (`expireUnfunded` after the deadline, then `claim`). V3 currently holds only throwaway test escrows. App changes that follow approval: new ABI and domain version, `Cancelled` state number, indexer handling of `FundingCancelled`, a signed request/accept flow in the cancel panel, refund claim shown for cancelled escrows.

## 13. Trust model and threat analysis

| Actor | Worst case if compromised | Mitigation | Detection |
|---|---|---|---|
| Buyer or seller key | signs a cancel for its own deal (that is allowed) | each deal needs both keys | `FundingCancelled` |
| Owner key | replaces arbiter or reviewer as in V3 | cannot touch a cancel | role events |
| App server | withholds or reorders requests | cannot forge signatures, cannot submit for anyone | users can submit with their own wallet |

## 14. Failure scenarios

- Cancel submitted after the other side funded in the meantime: state is no longer `Funding`, so it reverts and nothing moves.
- Both signatures valid but the deadline passed: reverts; the deal can be cancelled again with fresh signatures.
- Buyer funded, seller did not, cancel succeeds: only the buyer is credited; the seller gets nothing and owes nothing.
- A signature is submitted by a third party: refunds still go only to the funded wallets.
- Funding window ends before anyone cancels: `expireUnfunded` still works exactly as in V3.

## 15. Priorities and tradeoffs

| Decision | Tradeoff | Why / rejected alternative |
|---|---|---|
| Cancel needs both signatures | one extra signature step | Rejected unilateral cancel: it would let one side pull money while the other still depends on it |
| Refunds are credits claimed by each wallet | one more click | Rejected direct transfer: a blocklisted wallet could block the other side's refund |
| Terminal state `Cancelled` | one new enum value | Rejected reusing `ExpiredUnfunded`: the app and auditors must tell a cancel from a timeout |
| Always onchain, even if nobody funded | costs a little gas | Rejected app-only hiding: someone could still fund a deal the app shows as cancelled |
| `bumpCancelNonce` | a gas cost to invalidate | Rejected relying on short deadlines alone |
| Reuse the settlement signature helper | none | Less new code to audit |

## 16. Testing strategy

Foundry: copy the V3 suite as the regression set (renamed), then add tests for S1 to S5 and F1 to F3: cancel with none funded, only buyer funded, only seller funded; wrong escrow, agreement, chain, contract, nonce, deadline; ERC-1271 contract wallet signer; third-party submission; reuse after `Cancelled`; funding or expiry after cancel; `bumpCancelNonce` by party, by outsider, in a wrong state; claim after cancel pays the exact amounts and drains the contract; fuzz conservation across random funding combinations; an invariant suite with cancel, fund, expire, claim and bump actions. Then Slither and two independent security reviews at the maximum depth. Command: `forge test`.

## 17. Libraries

OpenZeppelin 5.6.1 (already a dependency): `Ownable2Step`, `EIP712`, `SignatureChecker`, `SafeERC20`, `ReentrancyGuard`. No new library.

## 18. Monitoring

Alert on `FundingCancelled` (info), `CancelNonceBumped` (info), and any `FundingCancelled` followed by a `fundBuyer`/`fundSeller` revert (should never succeed). The trust page and the indexer treat `Cancelled` as a finished, claim-only state.

## 19. Stakeholders

Owner (approves design and deployment), the two wallets that act as arbiter and reviewer (no action), whoever runs the app deployment (environment variables for the new address).

## 20. Worked example

Price 100 USDC, deposits 25. Seller funded 25, buyer did not. Both sign `CancelFunding(id, nonce 0, deadline, agreementHash)`; the buyer submits. State becomes `Cancelled`; the seller is credited 25, the buyer 0. The seller calls `claim(id)` and receives 25 in the same session, with no waiting for the 24 hour deadline.
