// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Sure2PEscrowV4} from "../Sure2PEscrowV4.sol";
import {Sure2PEscrowV4Base} from "./Sure2PEscrowV4.Base.t.sol";
import {Sure2PEscrowV4SigUtils} from "./mocks/Sure2PEscrowV4SigUtils.sol";
import {ISure2PAccountRegistry} from "../interfaces/ISure2PAccountRegistry.sol";

/// @dev cancelFunding / bumpCancelNonce revert paths, signature domain binding, access control, post-Cancelled lockout.
contract Sure2PEscrowV4CancelRevertTest is Sure2PEscrowV4Base {
    event CancelNonceBumped(uint256 indexed escrowId, uint256 newNonce);

    function _expectCancelRevert(uint256 id, Sure2PEscrowV4.CancelRequest memory c, bytes memory err) internal {
        bytes memory bs = _sig(c, buyerPk);
        bytes memory ss = _sig(c, sellerPk);
        vm.expectRevert(err);
        escrow.cancelFunding(id, c, bs, ss);
    }

    function _sigErr(address who) internal pure returns (bytes memory) {
        return abi.encodeWithSelector(Sure2PEscrowV4.InvalidSignature.selector, who);
    }

    // ------------------------------------------------------------ wrong state

    function test_Revert_Active() public {
        uint256 id = _activeEscrow(PRICE);
        _expectCancelRevert(id, _req(id), _invalidState(Sure2PEscrowV4.State.Active));
    }

    function test_Revert_Overdue() public {
        uint256 id = _overdue(PRICE);
        _expectCancelRevert(id, _req(id), _invalidState(Sure2PEscrowV4.State.Overdue));
    }

    function test_Revert_Disputed() public {
        uint256 id = _disputed(PRICE);
        _expectCancelRevert(id, _req(id), _invalidState(Sure2PEscrowV4.State.Disputed));
    }

    function test_Revert_PreliminaryRulingAndAppealed() public {
        uint256 id = _ruledClean(PRICE, 0);
        _expectCancelRevert(id, _req(id), _invalidState(Sure2PEscrowV4.State.PreliminaryRuling));
        _appeal(id, buyer);
        _expectCancelRevert(id, _req(id), _invalidState(Sure2PEscrowV4.State.Appealed));
    }

    function test_Revert_Finalized() public {
        uint256 id = _ruledClean(PRICE, 0);
        _finalizeUnappealed(id);
        _expectCancelRevert(id, _req(id), _invalidState(Sure2PEscrowV4.State.Finalized));
    }

    function test_Revert_ExpiredUnfunded() public {
        uint256 id = _newEscrow(PRICE);
        Sure2PEscrowV4.CancelRequest memory c = _req(id);
        c.deadline = uint64(block.timestamp + 30 days);
        skip(25 hours);
        escrow.expireUnfunded(id);
        _expectCancelRevert(id, c, _invalidState(Sure2PEscrowV4.State.ExpiredUnfunded));
    }

    function test_Revert_AlreadyCancelled_AndReplayOfSameSignature() public {
        uint256 id = _newEscrow(PRICE);
        _fundB(id);
        Sure2PEscrowV4.CancelRequest memory c = _req(id);
        bytes memory bs = _sig(c, buyerPk);
        bytes memory ss = _sig(c, sellerPk);
        escrow.cancelFunding(id, c, bs, ss);

        vm.expectRevert(_invalidState(Sure2PEscrowV4.State.Cancelled));
        escrow.cancelFunding(id, c, bs, ss); // same signature replayed
        _expectCancelRevert(id, _req(id), _invalidState(Sure2PEscrowV4.State.Cancelled)); // fresh signature
        assertEq(escrow.claimable(id, buyer), PRICE + DEP, "credited once only");
        assertEq(escrow.totalOutstanding(), PRICE + DEP);
    }

    function test_Revert_UnknownEscrow() public {
        Sure2PEscrowV4.CancelRequest memory c;
        vm.expectRevert(abi.encodeWithSelector(Sure2PEscrowV4.UnknownEscrow.selector, 5));
        escrow.cancelFunding(5, c, "", "");
    }

    // ------------------------------------------------------------ deadline / mismatches

    function test_Revert_DeadlinePassed() public {
        uint256 id = _newEscrow(PRICE);
        Sure2PEscrowV4.CancelRequest memory c = _req(id);
        c.deadline = uint64(block.timestamp - 1);
        _expectCancelRevert(id, c, abi.encodeWithSelector(Sure2PEscrowV4.DeadlinePassed.selector));
        c.deadline = uint64(block.timestamp); // equal is fine (strict >)
        _cancelAs(stranger, id, c);
    }

    function test_Revert_WrongEscrowId() public {
        uint256 id = _newEscrow(PRICE);
        uint256 other = _newEscrow(PRICE);
        Sure2PEscrowV4.CancelRequest memory c = _req(other); // signed for the OTHER escrow
        c.agreementHash = escrow.getEscrow(id).agreementHash;
        _expectCancelRevert(
            id, c, abi.encodeWithSelector(Sure2PEscrowV4.CancelEscrowMismatch.selector, other, id)
        );
        // a fully valid cancel signed for `other` cannot be replayed on `id`
        Sure2PEscrowV4.CancelRequest memory co = _req(other);
        _cancelAs(stranger, other, co);
        _expectCancelRevert(id, co, abi.encodeWithSelector(Sure2PEscrowV4.CancelEscrowMismatch.selector, other, id));
        assertEq(uint8(_state(id)), uint8(Sure2PEscrowV4.State.Funding));
    }

    function test_Revert_WrongNonce_AheadAndBehind() public {
        uint256 id = _newEscrow(PRICE);
        Sure2PEscrowV4.CancelRequest memory c = _req(id);
        c.nonce = 1;
        _expectCancelRevert(id, c, abi.encodeWithSelector(Sure2PEscrowV4.CancelNonceMismatch.selector, 1, 0));
        vm.prank(buyer);
        escrow.bumpCancelNonce(id);
        c.nonce = 0;
        _expectCancelRevert(id, c, abi.encodeWithSelector(Sure2PEscrowV4.CancelNonceMismatch.selector, 0, 1));
    }

    function test_Revert_WrongAgreementHash() public {
        uint256 id = _newEscrow(PRICE);
        uint256 other = _newEscrow(PRICE);
        Sure2PEscrowV4.CancelRequest memory c = _req(id);
        bytes32 otherHash = escrow.getEscrow(other).agreementHash;
        c.agreementHash = otherHash;
        _expectCancelRevert(
            id, c,
            abi.encodeWithSelector(
                Sure2PEscrowV4.CancelAgreementMismatch.selector, otherHash, escrow.getEscrow(id).agreementHash
            )
        );
    }

    // ------------------------------------------------------------ signature validity

    function test_Revert_BadBuyerSignature() public {
        uint256 id = _newEscrow(PRICE);
        Sure2PEscrowV4.CancelRequest memory c = _req(id);
        (, uint256 pk) = makeAddrAndKey("mallory");
        vm.expectRevert(_sigErr(buyer));
        escrow.cancelFunding(id, c, _sig(c, pk), _sig(c, sellerPk));
    }

    function test_Revert_BadSellerSignature() public {
        uint256 id = _newEscrow(PRICE);
        Sure2PEscrowV4.CancelRequest memory c = _req(id);
        (, uint256 pk) = makeAddrAndKey("mallory");
        vm.expectRevert(_sigErr(seller));
        escrow.cancelFunding(id, c, _sig(c, buyerPk), _sig(c, pk));
    }

    function test_Revert_EmptyAndGarbageSignatures() public {
        uint256 id = _newEscrow(PRICE);
        Sure2PEscrowV4.CancelRequest memory c = _req(id);
        vm.expectRevert(_sigErr(buyer));
        escrow.cancelFunding(id, c, "", "");
        vm.expectRevert(_sigErr(buyer));
        escrow.cancelFunding(id, c, hex"1234", hex"5678");
        vm.expectRevert(_sigErr(seller));
        escrow.cancelFunding(id, c, _sig(c, buyerPk), "");
    }

    function test_Revert_BothSignaturesFromSameParty() public {
        uint256 id = _newEscrow(PRICE);
        Sure2PEscrowV4.CancelRequest memory c = _req(id);
        vm.expectRevert(_sigErr(seller));
        escrow.cancelFunding(id, c, _sig(c, buyerPk), _sig(c, buyerPk));
        vm.expectRevert(_sigErr(buyer));
        escrow.cancelFunding(id, c, _sig(c, sellerPk), _sig(c, sellerPk));
    }

    function test_Revert_SwappedSignatureOrder() public {
        uint256 id = _newEscrow(PRICE);
        Sure2PEscrowV4.CancelRequest memory c = _req(id);
        vm.expectRevert(_sigErr(buyer));
        escrow.cancelFunding(id, c, _sig(c, sellerPk), _sig(c, buyerPk));
    }

    function test_Revert_SignatureOverDifferentFields() public {
        uint256 id = _newEscrow(PRICE);
        Sure2PEscrowV4.CancelRequest memory c = _req(id);
        Sure2PEscrowV4.CancelRequest memory signed = Sure2PEscrowV4.CancelRequest(c.escrowId, c.nonce, c.deadline - 1, c.agreementHash);
        signed.deadline = c.deadline - 1; // signed a different deadline than submitted
        vm.expectRevert(_sigErr(buyer));
        escrow.cancelFunding(id, c, _sig(signed, buyerPk), _sig(signed, sellerPk));
    }

    function test_Revert_SettlementOrAgreementSignaturesCannotCancel() public {
        uint256 id = _newEscrow(PRICE);
        Sure2PEscrowV4.CancelRequest memory c = _req(id);
        // sign a Settlement struct with the same field values: different typehash, must not validate
        Sure2PEscrowV4.Settlement memory s = Sure2PEscrowV4.Settlement({
            escrowId: id, buyerPriceRefund: 0, nonce: c.nonce, deadline: c.deadline, agreementHash: c.agreementHash
        });
        bytes memory bs = Sure2PEscrowV4SigUtils.signSettlement(address(escrow), s, buyerPk);
        bytes memory ss = Sure2PEscrowV4SigUtils.signSettlement(address(escrow), s, sellerPk);
        vm.expectRevert(_sigErr(buyer));
        escrow.cancelFunding(id, c, bs, ss);
    }

    // ------------------------------------------------------------ domain binding

    function _signedWithDomain(bytes32 domain, Sure2PEscrowV4.CancelRequest memory c)
        internal
        view
        returns (bytes memory bs, bytes memory ss)
    {
        bytes32 d = Sure2PEscrowV4SigUtils.cancelDigestWith(domain, c);
        bs = Sure2PEscrowV4SigUtils.sign(buyerPk, d);
        ss = Sure2PEscrowV4SigUtils.sign(sellerPk, d);
    }

    function test_Revert_SignatureForAnotherChain() public {
        uint256 id = _newEscrow(PRICE);
        Sure2PEscrowV4.CancelRequest memory c = _req(id);
        bytes32 dom = Sure2PEscrowV4SigUtils.domainSeparatorWith(address(escrow), "4", block.chainid + 1);
        (bytes memory bs, bytes memory ss) = _signedWithDomain(dom, c);
        vm.expectRevert(_sigErr(buyer));
        escrow.cancelFunding(id, c, bs, ss);
    }

    function test_Revert_SignatureForAnotherContractDomain() public {
        uint256 id = _newEscrow(PRICE);
        Sure2PEscrowV4 other = new Sure2PEscrowV4(
            address(usdc), ISure2PAccountRegistry(address(registry)), penaltyW, owner, arbiter, reviewer
        );
        Sure2PEscrowV4.CancelRequest memory c = _req(id);
        bytes memory bs = Sure2PEscrowV4SigUtils.signCancel(address(other), c, buyerPk);
        bytes memory ss = Sure2PEscrowV4SigUtils.signCancel(address(other), c, sellerPk);
        vm.expectRevert(_sigErr(buyer));
        escrow.cancelFunding(id, c, bs, ss);
    }

    function test_Revert_V3DomainSignature() public {
        uint256 id = _newEscrow(PRICE);
        Sure2PEscrowV4.CancelRequest memory c = _req(id);
        bytes32 dom = Sure2PEscrowV4SigUtils.domainSeparatorWith(address(escrow), "3", block.chainid);
        (bytes memory bs, bytes memory ss) = _signedWithDomain(dom, c);
        vm.expectRevert(_sigErr(buyer));
        escrow.cancelFunding(id, c, bs, ss);
        assertEq(uint8(_state(id)), uint8(Sure2PEscrowV4.State.Funding));
    }

    // ------------------------------------------------------------ bumpCancelNonce

    function test_Bump_BuyerAndSellerEmitAndIncrement() public {
        uint256 id = _newEscrow(PRICE);
        vm.expectEmit(true, false, false, true, address(escrow));
        emit CancelNonceBumped(id, 1);
        vm.prank(buyer);
        escrow.bumpCancelNonce(id);
        assertEq(escrow.cancelNonce(id), 1);

        vm.expectEmit(true, false, false, true, address(escrow));
        emit CancelNonceBumped(id, 2);
        vm.prank(seller);
        escrow.bumpCancelNonce(id);
        assertEq(escrow.cancelNonce(id), 2);
        assertEq(uint8(_state(id)), uint8(Sure2PEscrowV4.State.Funding));
    }

    function test_Bump_InvalidatesOldSignatureThenFreshOneWorks() public {
        uint256 id = _newEscrow(PRICE);
        _fundB(id);
        Sure2PEscrowV4.CancelRequest memory c = _req(id);
        bytes memory bs = _sig(c, buyerPk);
        bytes memory ss = _sig(c, sellerPk);
        vm.prank(seller);
        escrow.bumpCancelNonce(id);
        vm.expectRevert(abi.encodeWithSelector(Sure2PEscrowV4.CancelNonceMismatch.selector, 0, 1));
        escrow.cancelFunding(id, c, bs, ss);

        _cancel(id); // new request, nonce 1
        assertEq(uint8(_state(id)), uint8(Sure2PEscrowV4.State.Cancelled));
        assertEq(escrow.cancelNonce(id), 2);
    }

    function test_Bump_RevertsForOutsidersAndRoleHolders() public {
        uint256 id = _newEscrow(PRICE);
        address[5] memory who = [stranger, owner, arbiter, reviewer, penaltyW];
        for (uint256 i; i < who.length; ++i) {
            vm.prank(who[i]);
            vm.expectRevert(Sure2PEscrowV4.Unauthorized.selector);
            escrow.bumpCancelNonce(id);
        }
        assertEq(escrow.cancelNonce(id), 0);
    }

    function test_Bump_RevertsOutsideFundingState() public {
        uint256 active = _activeEscrow(PRICE);
        vm.prank(buyer);
        vm.expectRevert(_invalidState(Sure2PEscrowV4.State.Active));
        escrow.bumpCancelNonce(active);

        uint256 cancelled = _newEscrow(PRICE);
        _cancel(cancelled);
        vm.prank(seller);
        vm.expectRevert(_invalidState(Sure2PEscrowV4.State.Cancelled));
        escrow.bumpCancelNonce(cancelled);

        uint256 expired = _newEscrow(PRICE);
        skip(25 hours);
        escrow.expireUnfunded(expired);
        vm.prank(buyer);
        vm.expectRevert(_invalidState(Sure2PEscrowV4.State.ExpiredUnfunded));
        escrow.bumpCancelNonce(expired);

        uint256 fin = _ruledClean(PRICE, 0);
        _finalizeUnappealed(fin);
        vm.prank(buyer);
        vm.expectRevert(_invalidState(Sure2PEscrowV4.State.Finalized));
        escrow.bumpCancelNonce(fin);
    }

    function test_Bump_UnknownEscrow() public {
        vm.prank(buyer);
        vm.expectRevert(abi.encodeWithSelector(Sure2PEscrowV4.UnknownEscrow.selector, 3));
        escrow.bumpCancelNonce(3);
    }

    // ------------------------------------------------------------ no one else can cancel

    function test_NoOneElseCanCancelWithoutBothPartySignatures() public {
        uint256 id = _newEscrow(PRICE);
        _fundB(id);
        Sure2PEscrowV4.CancelRequest memory c = _req(id);
        (, uint256 pkOwner) = makeAddrAndKey("owner-key");
        address[5] memory who = [owner, arbiter, reviewer, penaltyW, stranger];
        for (uint256 i; i < who.length; ++i) {
            vm.startPrank(who[i]);
            vm.expectRevert(_sigErr(buyer));
            escrow.cancelFunding(id, c, "", "");
            vm.expectRevert(_sigErr(buyer));
            escrow.cancelFunding(id, c, _sig(c, pkOwner), _sig(c, pkOwner));
            vm.stopPrank();
        }
        // one party's signature alone is not enough, even when that party is the caller
        vm.prank(buyer);
        vm.expectRevert(_sigErr(seller));
        escrow.cancelFunding(id, c, _sig(c, buyerPk), "");
        vm.prank(seller);
        vm.expectRevert(_sigErr(buyer));
        escrow.cancelFunding(id, c, "", _sig(c, sellerPk));
        assertEq(uint8(_state(id)), uint8(Sure2PEscrowV4.State.Funding));
        assertEq(escrow.claimable(id, buyer), 0);
    }

    function test_RoleHoldersReceiveNothingFromCancel() public {
        uint256 id = _newEscrow(PRICE);
        _fundB(id);
        _cancel(id);
        address[4] memory who = [owner, arbiter, reviewer, penaltyW];
        for (uint256 i; i < who.length; ++i) {
            assertEq(escrow.claimable(id, who[i]), 0);
            vm.prank(who[i]);
            vm.expectRevert(Sure2PEscrowV4.NoCredit.selector);
            escrow.claim(id);
        }
    }

    // ------------------------------------------------------------ everything locked after Cancelled

    function test_AfterCancelled_AllActionsRevertButClaimWorks() public {
        uint256 id = _newEscrow(PRICE);
        _fundB(id);
        Sure2PEscrowV4.CancelRequest memory c = _req(id);
        _cancelAs(stranger, id, c);
        bytes memory err = _invalidState(Sure2PEscrowV4.State.Cancelled);
        Sure2PEscrowV4.CancelRequest memory c2 = _req(id);

        vm.prank(buyer);
        vm.expectRevert(err);
        escrow.fundBuyer(id);
        vm.prank(seller);
        vm.expectRevert(err);
        escrow.fundSeller(id);
        vm.expectRevert(err);
        escrow.expireUnfunded(id);
        vm.prank(seller);
        vm.expectRevert(err);
        escrow.declareHandover(id, MANIFEST);
        vm.prank(buyer);
        vm.expectRevert(err);
        escrow.acknowledgeReceipt(id);
        vm.prank(buyer);
        vm.expectRevert(err);
        escrow.confirmBuyerAcceptance(id);
        vm.expectRevert(err);
        escrow.finalizeMutualCompletion(id);
        vm.prank(buyer);
        vm.expectRevert(err);
        escrow.openDispute(id, REASON);
        vm.prank(seller);
        vm.expectRevert(err);
        escrow.openDispute(id, REASON);
        vm.expectRevert(err);
        escrow.flagOverdue(id);
        Sure2PEscrowV4.RulingInput memory ri = _in(id, 0, DEP, DEP, 0);
        vm.prank(arbiter);
        vm.expectRevert(err);
        escrow.issuePreliminaryRuling(id, ri);
        vm.prank(buyer);
        vm.expectRevert(err);
        escrow.appeal(id, REASON);
        vm.expectRevert(err);
        escrow.finalizeRuling(id);
        vm.prank(reviewer);
        vm.expectRevert(err);
        escrow.issueFinalRuling(id, ri);
        vm.prank(buyer);
        vm.expectRevert(err);
        escrow.anchorEvidence(id, keccak256("ev"));
        vm.prank(seller);
        vm.expectRevert(err);
        escrow.anchorEvidence(id, keccak256("ev"));
        vm.prank(buyer);
        vm.expectRevert(err);
        escrow.bumpCancelNonce(id);
        _expectCancelRevert(id, c2, err);
        {
            Sure2PEscrowV4.Settlement memory st = Sure2PEscrowV4.Settlement({
                escrowId: id,
                buyerPriceRefund: 0,
                nonce: 0,
                deadline: uint64(block.timestamp + 1 days),
                agreementHash: c.agreementHash
            });
            bytes memory bs = Sure2PEscrowV4SigUtils.signSettlement(address(escrow), st, buyerPk);
            bytes memory ss = Sure2PEscrowV4SigUtils.signSettlement(address(escrow), st, sellerPk);
            vm.expectRevert(err);
            escrow.executeMutualSettlement(id, st, bs, ss);
        }

        // still true long after every old deadline
        skip(60 days);
        vm.expectRevert(err);
        escrow.expireUnfunded(id);
        vm.prank(buyer);
        vm.expectRevert(err);
        escrow.fundBuyer(id);

        // nothing changed; claim still works
        assertEq(uint8(_state(id)), uint8(Sure2PEscrowV4.State.Cancelled));
        assertEq(escrow.claimable(id, buyer), PRICE + DEP);
        vm.prank(buyer);
        escrow.claim(id);
        assertEq(usdc.balanceOf(address(escrow)), 0);
        assertEq(escrow.totalOutstanding(), 0);
    }

    function test_AfterCancelled_AgreementDataUntouched() public {
        uint256 id = _newEscrow(PRICE);
        Sure2PEscrowV4.Escrow memory before_ = escrow.getEscrow(id);
        _cancel(id);
        Sure2PEscrowV4.Escrow memory after_ = escrow.getEscrow(id);
        assertEq(after_.buyer, before_.buyer);
        assertEq(after_.price, before_.price);
        assertEq(after_.activatedAt, 0);
        assertFalse(after_.sellerHandoverDeclared);
        assertFalse(after_.buyerAccepted);
        assertEq(after_.disputeOpenedBy, address(0));
        assertEq(escrow.outcomeOf(id).decidedBy, address(0));
        (bool bf, bool sf) = escrow.fraudConfirmed(id);
        assertFalse(bf || sf);
        assertFalse(escrow.effectiveOverdue(id));
        assertEq(escrow.overdueTrigger(id), 0);
        assertFalse(escrow.appealOpen(id));
    }
}
