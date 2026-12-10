// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Test} from "forge-std/Test.sol";
import {Sure2PEscrowV4} from "../Sure2PEscrowV4.sol";
import {MockUSDC} from "./mocks/MockUSDC.sol";
import {Sure2PEscrowV4SigUtils} from "./mocks/Sure2PEscrowV4SigUtils.sol";

/// @dev Bounded action surface for the V4 invariant fuzzer: create/fund/flag/dispute, preliminary + final rulings,
/// appeal, finalize, mutual settlement/completion, claims, role swaps and ownership transfers, plus the V4
/// early funding cancellation (valid and forged), cancel-nonce bumps by parties and outsiders.
/// Every action is try/catch wrapped so ghosts move only on successful calls. No test functions here.
contract Sure2PEscrowV4Handler is Test {
    Sure2PEscrowV4 public immutable escrow;
    MockUSDC public immutable usdc;
    address public immutable penaltyW;

    address[4] public actors;
    address[3] public cands;
    mapping(address => uint256) public pkOf;
    uint256 public salt;

    uint256 public ghostIn;
    uint256 public ghostOut;
    uint256 public donated;

    mapping(uint256 => uint256) public appealCount;
    mapping(uint256 => uint256) public claimedTotal;
    mapping(uint256 => uint256) public claimedPenalty;
    uint256 public conflictFinals;
    uint256 public conflictPrelims;
    uint256 public roleViolations;
    uint256 public rulingCalls;

    uint256 public nCreated;
    uint256 public nFunded;
    uint256 public nDisputed;
    uint256 public nFlagged;
    uint256 public nPrelim;
    uint256 public nAppeals;
    uint256 public nFinalizedUnappealed;
    uint256 public nFinalRulings;
    uint256 public nSettled;
    uint256 public nCompleted;
    uint256 public nClaims;
    uint256 public nRoleSwaps;
    uint256 public nOwnerTransfers;
    uint256 public nOwnerAccepts;
    uint256 public nEvidence;
    uint256 public nExpired;

    // V4 cancel tracking
    uint256 public nCancelled;
    uint256 public nBumps;
    uint256 public nCancelAttempts;
    uint256 public cancelViolations; // a cancel/bump succeeded that must never succeed
    mapping(uint256 => bool) public cancelledByHandler;
    mapping(uint256 => uint256) public fundedAtCancel;

    constructor(Sure2PEscrowV4 escrow_, MockUSDC usdc_, address penaltyW_) {
        escrow = escrow_;
        usdc = usdc_;
        penaltyW = penaltyW_;
        for (uint256 i; i < 4; ++i) {
            (address a, uint256 pk) = makeAddrAndKey(string(abi.encodePacked("hactor", vm.toString(i))));
            actors[i] = a;
            pkOf[a] = pk;
            usdc_.mint(a, 1e15);
            vm.prank(a);
            usdc_.approve(address(escrow_), type(uint256).max);
        }
        for (uint256 i; i < 3; ++i) {
            cands[i] = makeAddr(string(abi.encodePacked("cand", vm.toString(i))));
        }
    }

    // ------------------------------------------------------------ internals

    function _pick(uint256 seed) internal view returns (uint256 id) {
        uint256 n = escrow.escrowCount();
        if (n == 0) return 0;
        uint256 span = n < 3 ? n : 3;
        id = n - bound(seed, 0, span - 1);
    }

    function _cand(uint256 seed) internal view returns (address) {
        uint256 i = seed % 11;
        if (i < 4) return actors[i];
        if (i < 7) return cands[i - 4];
        if (i == 7) return penaltyW;
        if (i == 8) return escrow.owner();
        if (i == 9) return escrow.arbiter();
        return escrow.appealReviewer();
    }

    /// @dev Mostly valid rulings; ~1/8 deliberately invalid (refund too large) to prove reverts never mutate state.
    function _ruling(uint256 id, uint256 seed) internal view returns (Sure2PEscrowV4.RulingInput memory r) {
        Sure2PEscrowV4.Escrow memory e = escrow.getEscrow(id);
        r.agreementHash = e.agreementHash;
        r.buyerAtFault = seed & 1 != 0;
        r.sellerAtFault = seed & 2 != 0;
        r.buyerFraud = r.buyerAtFault && (seed & 4 != 0);
        r.sellerFraud = r.sellerAtFault && (seed & 8 != 0);
        r.buyerPriceRefund = bound(seed >> 8, 0, e.price);
        r.buyerDepositRefund = r.buyerAtFault ? bound(seed >> 24, 0, e.buyerDeposit) : e.buyerDeposit;
        r.sellerDepositRefund = r.sellerAtFault ? bound(seed >> 40, 0, e.sellerDeposit) : e.sellerDeposit;
        r.reasonHash = keccak256(abi.encode("r", seed));
        r.evidenceRoot = keccak256(abi.encode("ev", seed));
        if (uint256(keccak256(abi.encode(seed, id, block.timestamp, rulingCalls))) % 8 == 0) {
            r.buyerPriceRefund = e.price + 1;
        }
    }

    function _claimFor(uint256 id, address a) internal {
        uint256 amount = escrow.claimable(id, a);
        vm.prank(a);
        try escrow.claim(id) {
            ghostOut += amount;
            claimedTotal[id] += amount;
            if (a == penaltyW) claimedPenalty[id] += amount;
            ++nClaims;
        } catch {}
    }

    function _fund(uint256 id, Sure2PEscrowV4.Escrow memory e) internal {
        if (!e.buyerFunded) {
            vm.prank(e.buyer);
            try escrow.fundBuyer(id) {
                ghostIn += e.price + e.buyerDeposit;
                ++nFunded;
            } catch {}
        } else if (!e.sellerFunded) {
            vm.prank(e.seller);
            try escrow.fundSeller(id) {
                ghostIn += e.sellerDeposit;
                ++nFunded;
            } catch {}
        }
    }

    function _doPrelim(uint256 id, uint256 seed) internal {
        ++rulingCalls;
        Sure2PEscrowV4.RulingInput memory r = _ruling(id, seed);
        address arb = escrow.arbiter();
        vm.prank(arb);
        try escrow.issuePreliminaryRuling(id, r) {
            Sure2PEscrowV4.Escrow memory e = escrow.getEscrow(id);
            if (arb == e.buyer || arb == e.seller) ++conflictPrelims;
            ++nPrelim;
        } catch {}
    }

    function _doFinal(uint256 id, uint256 seed) internal {
        ++rulingCalls;
        Sure2PEscrowV4.RulingInput memory r = _ruling(id, seed >> 3);
        address rev = escrow.appealReviewer();
        address issuer = escrow.getRuling(id).issuedBy;
        vm.prank(rev);
        try escrow.issueFinalRuling(id, r) {
            Sure2PEscrowV4.Escrow memory e = escrow.getEscrow(id);
            if (issuer == rev || rev == e.buyer || rev == e.seller) ++conflictFinals;
            ++nFinalRulings;
        } catch {}
    }

    function _checkRoles() internal {
        address o = escrow.owner();
        address a = escrow.arbiter();
        address r = escrow.appealReviewer();
        if (o == a || o == r || a == r || penaltyW == a || penaltyW == r) ++roleViolations;
    }

    function _appealAs(uint256 id, bool bySeller) internal {
        Sure2PEscrowV4.Escrow memory e = escrow.getEscrow(id);
        vm.prank(bySeller ? e.seller : e.buyer);
        try escrow.appeal(id, keccak256(abi.encode("a", id, block.timestamp))) {
            ++appealCount[id];
            ++nAppeals;
        } catch {}
    }

    function _finalizeUnappealed(uint256 id) internal {
        uint64 dl = escrow.getRuling(id).appealDeadline;
        if (dl != 0 && block.timestamp <= dl) vm.warp(uint256(dl) + 1);
        try escrow.finalizeRuling(id) {
            ++nFinalizedUnappealed;
        } catch {}
    }

    function _warpAndFlag(uint256 id, Sure2PEscrowV4.Escrow memory e) internal {
        if (!e.sellerHandoverDeclared && block.timestamp <= e.handoverDeadline) {
            vm.warp(uint256(e.handoverDeadline) + 1);
        }
        try escrow.flagOverdue(id) {
            ++nFlagged;
        } catch {}
    }

    function _complete(uint256 id, Sure2PEscrowV4.Escrow memory e) internal {
        vm.prank(e.seller);
        try escrow.declareHandover(id, keccak256("m")) {} catch {}
        vm.prank(e.buyer);
        try escrow.confirmBuyerAcceptance(id) {} catch {}
        try escrow.finalizeMutualCompletion(id) {
            ++nCompleted;
        } catch {}
    }

    function _createAgreement(uint256 bi, uint256 offset, uint256 price, uint256 extra) internal {
        bi = bound(bi, 0, 3);
        address b = actors[bi];
        address s = actors[(bi + 1 + bound(offset, 0, 2)) % 4];
        price = bound(price, 1, 1000e6);
        uint256 dep = (price + 3) / 4;
        ++salt;

        Sure2PEscrowV4.Agreement memory a;
        a.buyer = b;
        a.seller = s;
        a.token = address(usdc);
        a.price = price;
        a.buyerDeposit = dep;
        a.sellerDeposit = dep;
        a.agreementHash = keccak256(abi.encode("h", salt));
        a.policyHash = keccak256("policy");
        a.agreementNonce = salt;
        a.handoverDeadline = uint64(block.timestamp + 24 hours + 1 + bound(extra, 0, 10 days));
        a.buyerResponseSeconds = uint32(bound(extra >> 8, 1 hours, 5 days));
        a.inspectionSeconds = uint32(bound(extra >> 16, 1 hours, 5 days));
        a.signDeadline = uint64(block.timestamp + 1 days);

        address esc = address(escrow);
        bytes memory bs = Sure2PEscrowV4SigUtils.signAgreement(esc, a, pkOf[b]);
        bytes memory ss = Sure2PEscrowV4SigUtils.signAgreement(esc, a, pkOf[s]);
        try escrow.createEscrow(a, bs, ss) {
            ++nCreated;
        } catch {}
    }

    /// @dev Greedy driver: advances one of the 3 newest escrows by its next legitimate step.
    function _progress(uint256 seed) internal {
        uint256 id = _pick(seed);
        if (id == 0) {
            _createAgreement(seed, seed >> 8, seed >> 16, seed >> 24);
            return;
        }
        Sure2PEscrowV4.Escrow memory e = escrow.getEscrow(id);
        Sure2PEscrowV4.State st = e.state;
        if (st == Sure2PEscrowV4.State.Funding) {
            _fund(id, e); // cancel / bump are driven by their own actions so the V3 scripted routes stay intact
        } else if (st == Sure2PEscrowV4.State.Active) {
            if (seed % 7 == 0) {
                _complete(id, e);
            } else if (seed % 5 == 0) {
                vm.prank(seed % 2 == 0 ? e.buyer : e.seller);
                try escrow.openDispute(id, keccak256(abi.encode("d", seed))) {
                    ++nDisputed;
                } catch {}
            } else {
                _warpAndFlag(id, e);
            }
        } else if (st == Sure2PEscrowV4.State.Overdue || st == Sure2PEscrowV4.State.Disputed) {
            _doPrelim(id, seed);
        } else if (st == Sure2PEscrowV4.State.PreliminaryRuling) {
            uint256 m = seed % 3;
            if (m == 0) {
                _appealAs(id, seed % 2 == 0);
            } else if (m == 1) {
                _finalizeUnappealed(id);
            }
        } else if (st == Sure2PEscrowV4.State.Appealed) {
            _doFinal(id, seed);
        } else {
            _claimFor(id, e.buyer);
            _claimFor(id, e.seller);
            _claimFor(id, penaltyW);
            if (seed % 2 == 0) _createAgreement(seed >> 3, seed >> 8, seed >> 16, seed >> 24);
        }
        _checkRoles();
    }

    // ------------------------------------------------------------ actions

    function create(uint256 bi, uint256 offset, uint256 price, uint256 extra) external {
        _createAgreement(bi, offset, price, extra);
    }

    function progress(uint256 seed) external {
        _progress(seed);
    }

    function progressB(uint256 seed) external {
        _progress(seed);
    }

    function progressC(uint256 seed) external {
        _progress(seed);
    }

    function appeal(uint256 seed, bool bySeller) external {
        uint256 id = _pick(seed);
        if (id != 0) _appealAs(id, bySeller);
    }

    function prelim(uint256 seed) external {
        uint256 id = _pick(seed);
        if (id != 0) _doPrelim(id, seed);
    }

    function finalRuling(uint256 seed) external {
        uint256 id = _pick(seed);
        if (id != 0) _doFinal(id, seed);
    }

    function finalizeRuling(uint256 seed) external {
        uint256 id = _pick(seed);
        if (id != 0) _finalizeUnappealed(id);
    }

    function dispute(uint256 seed, bool bySeller) external {
        uint256 id = _pick(seed);
        if (id == 0) return;
        Sure2PEscrowV4.Escrow memory e = escrow.getEscrow(id);
        vm.prank(bySeller ? e.seller : e.buyer);
        try escrow.openDispute(id, keccak256(abi.encode("r", seed))) {
            ++nDisputed;
        } catch {}
    }

    function flag(uint256 seed) external {
        uint256 id = _pick(seed);
        if (id != 0) _warpAndFlag(id, escrow.getEscrow(id));
    }

    function expire(uint256 seed) external {
        uint256 id = _pick(seed);
        if (id == 0) return;
        Sure2PEscrowV4.Escrow memory e = escrow.getEscrow(id);
        if (e.state != Sure2PEscrowV4.State.Funding) return;
        if (block.timestamp <= e.fundingDeadline) vm.warp(uint256(e.fundingDeadline) + 1);
        try escrow.expireUnfunded(id) {
            ++nExpired;
        } catch {}
    }

    function anchor(uint256 seed, bool bySeller) external {
        uint256 id = _pick(seed);
        if (id == 0) return;
        Sure2PEscrowV4.Escrow memory e = escrow.getEscrow(id);
        vm.prank(bySeller ? e.seller : e.buyer);
        try escrow.anchorEvidence(id, keccak256(abi.encode("e", seed))) {
            ++nEvidence;
        } catch {}
    }

    function settle(uint256 seed, uint256 refund) external {
        if (seed % 3 != 0) return;
        uint256 id = _pick(seed >> 4);
        if (id == 0) return;
        Sure2PEscrowV4.Escrow memory e = escrow.getEscrow(id);
        Sure2PEscrowV4.Settlement memory st = Sure2PEscrowV4.Settlement({
            escrowId: id,
            buyerPriceRefund: bound(refund, 0, e.price),
            nonce: e.settlementNonce,
            deadline: uint64(block.timestamp + 1 days),
            agreementHash: e.agreementHash
        });
        bytes memory bs = Sure2PEscrowV4SigUtils.signSettlement(address(escrow), st, pkOf[e.buyer]);
        bytes memory ss = Sure2PEscrowV4SigUtils.signSettlement(address(escrow), st, pkOf[e.seller]);
        try escrow.executeMutualSettlement(id, st, bs, ss) {
            ++nSettled;
        } catch {}
    }

    function claim(uint256 seed, uint256 who) external {
        uint256 id = _pick(seed);
        if (id == 0) return;
        Sure2PEscrowV4.Escrow memory e = escrow.getEscrow(id);
        uint256 w = bound(who, 0, 2);
        _claimFor(id, w == 0 ? e.buyer : (w == 1 ? e.seller : penaltyW));
    }

    function swapArbiter(uint256 seed) external {
        address target = _cand(seed);
        vm.prank(escrow.owner());
        try escrow.setArbiter(target) {
            ++nRoleSwaps;
        } catch {}
        _checkRoles();
    }

    function swapReviewer(uint256 seed) external {
        address target = _cand(seed);
        vm.prank(escrow.owner());
        try escrow.setAppealReviewer(target) {
            ++nRoleSwaps;
        } catch {}
        _checkRoles();
    }

    function transferOwner(uint256 seed) external {
        address target = _cand(seed);
        vm.prank(escrow.owner());
        try escrow.transferOwnership(target) {
            ++nOwnerTransfers;
        } catch {}
        _checkRoles();
    }

    function acceptOwner(uint256 seed) external {
        address pending = escrow.pendingOwner();
        // sometimes a wrong caller, which must always fail
        address caller = seed % 4 == 0 ? _cand(seed >> 2) : pending;
        if (caller == address(0)) return; // no real account can send from address(0)
        vm.prank(caller);
        try escrow.acceptOwnership() {
            ++nOwnerAccepts;
        } catch {}
        _checkRoles();
    }

    function renounce() external {
        vm.prank(escrow.owner());
        try escrow.renounceOwnership() {
            ++roleViolations; // must never succeed
        } catch {}
    }

    // ------------------------------------------------------------ V4 cancel / bump

    function _fundedAmount(Sure2PEscrowV4.Escrow memory e) internal pure returns (uint256) {
        return (e.buyerFunded ? e.price + e.buyerDeposit : 0) + (e.sellerFunded ? e.sellerDeposit : 0);
    }

    /// @dev Both parties sign (or, if `forged`, at least one signature is wrong). A forged cancel must never succeed.
    function _cancelEscrow(uint256 id, uint256 seed, bool forged) internal {
        Sure2PEscrowV4.Escrow memory e = escrow.getEscrow(id);
        Sure2PEscrowV4.CancelRequest memory c = Sure2PEscrowV4.CancelRequest({
            escrowId: id,
            nonce: escrow.cancelNonce(id),
            deadline: seed % 5 == 0 ? uint64(block.timestamp + 10 days) : e.fundingDeadline,
            agreementHash: e.agreementHash
        });
        uint256 bpk = pkOf[e.buyer];
        uint256 spk = pkOf[e.seller];
        if (forged) {
            uint256 k = seed % 4;
            if (k == 0) {
                bpk = spk; // buyer slot signed by the seller
            } else if (k == 1) {
                spk = bpk; // seller slot signed by the buyer
            } else if (k == 2) {
                for (uint256 i; i < 4; ++i) {
                    if (actors[i] != e.buyer && actors[i] != e.seller) {
                        bpk = pkOf[actors[i]]; // an outsider signs for the buyer
                        break;
                    }
                }
            } else {
                c.nonce += 1 + (seed >> 8) % 3; // wrong nonce, otherwise valid signatures
            }
        }
        bytes memory bs = Sure2PEscrowV4SigUtils.signCancel(address(escrow), c, bpk);
        bytes memory ss = Sure2PEscrowV4SigUtils.signCancel(address(escrow), c, spk);
        address relayer = _cand(seed >> 12);
        ++nCancelAttempts;
        vm.prank(relayer);
        try escrow.cancelFunding(id, c, bs, ss) {
            // a forged cancel, or a cancel outside the Funding state, must never succeed
            if (forged || e.state != Sure2PEscrowV4.State.Funding) ++cancelViolations;
            ++nCancelled;
            cancelledByHandler[id] = true;
            fundedAtCancel[id] = _fundedAmount(e);
        } catch {}
    }

    function _bump(uint256 id, uint256 seed) internal {
        Sure2PEscrowV4.Escrow memory e = escrow.getEscrow(id);
        address caller = seed % 3 == 0 ? e.buyer : (seed % 3 == 1 ? e.seller : _cand(seed >> 4));
        bool isParty = caller == e.buyer || caller == e.seller;
        uint256 before_ = escrow.cancelNonce(id);
        vm.prank(caller);
        try escrow.bumpCancelNonce(id) {
            if (!isParty || e.state != Sure2PEscrowV4.State.Funding || escrow.cancelNonce(id) != before_ + 1) {
                ++cancelViolations;
            }
            ++nBumps;
        } catch {}
    }

    function cancel(uint256 seed) external {
        uint256 id = _pick(seed);
        if (id != 0) _cancelEscrow(id, seed, false);
    }

    function cancelForged(uint256 seed) external {
        uint256 id = _pick(seed);
        if (id != 0) _cancelEscrow(id, seed, true);
    }

    function bump(uint256 seed) external {
        uint256 id = _pick(seed);
        if (id != 0) _bump(id, seed);
    }

    /// @dev Fund one side (buyer first or seller first) without activating when possible, so cancels see partial funding.
    function fundOne(uint256 seed, bool bySeller) external {
        uint256 id = _pick(seed);
        if (id == 0) return;
        Sure2PEscrowV4.Escrow memory e = escrow.getEscrow(id);
        if (bySeller && !e.sellerFunded) {
            vm.prank(e.seller);
            try escrow.fundSeller(id) {
                ghostIn += e.sellerDeposit;
                ++nFunded;
            } catch {}
        } else if (!bySeller && !e.buyerFunded) {
            vm.prank(e.buyer);
            try escrow.fundBuyer(id) {
                ghostIn += e.price + e.buyerDeposit;
                ++nFunded;
            } catch {}
        }
    }

    function warp(uint256 dt) external {
        uint256 step = dt % 6 == 0 ? bound(dt / 6, 0, 5 days) : bound(dt, 0, 6 hours);
        vm.warp(block.timestamp + step);
    }

    function donate(uint256 amount) external {
        amount = bound(amount, 0, 1e9);
        usdc.mint(address(escrow), amount);
        donated += amount;
    }
}
