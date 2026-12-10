// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Sure2PEscrowV4} from "../Sure2PEscrowV4.sol";
import {Sure2PEscrowV4Base} from "./Sure2PEscrowV4.Base.t.sol";
import {Sure2PEscrowV4SigUtils} from "./mocks/Sure2PEscrowV4SigUtils.sol";

/// @dev Fuzzing of the cancel path: conservation over random funding combinations, stale signatures, nonce bumps,
/// deadline boundary, digest independence and the worked-example arithmetic.
contract Sure2PEscrowV4FuzzTest is Sure2PEscrowV4Base {
    function _fundSides(uint256 id, bool b, bool s) internal {
        if (b) _fundB(id);
        if (s) _fundS(id);
    }

    function testFuzz_Cancel_ConservationOverRandomFunding(uint256 price, bool fb, bool fs, uint256 relayerSeed) public {
        price = bound(price, 1, 1e13);
        uint256 dep = _dep(price);
        uint256 id = _newEscrow(price);
        // another live escrow so global accounting is not trivially per-escrow
        uint256 other = _newEscrow(price);
        _fundB(other);
        uint256 otherOutstanding = price + dep;

        _fundSides(id, fb, fs);
        uint256 funded = (fb ? price + dep : 0) + (fs ? dep : 0);
        assertEq(escrow.totalOutstanding(), funded + otherOutstanding);

        if (fb && fs) {
            // fully funded: Active, cancel must be rejected and nothing moves
            Sure2PEscrowV4.CancelRequest memory c = _req(id);
            bytes memory bs = _sig(c, buyerPk);
            bytes memory ss = _sig(c, sellerPk);
            vm.expectRevert(_invalidState(Sure2PEscrowV4.State.Active));
            escrow.cancelFunding(id, c, bs, ss);
            (uint256 b0, uint256 s0, uint256 p0) = _credits(id);
            assertEq(b0 + s0 + p0, 0);
            return;
        }

        address relayer = address(uint160(bound(relayerSeed, 1, type(uint160).max)));
        _cancelAs(relayer, id, _req(id));

        (uint256 b, uint256 s, uint256 p) = _credits(id);
        assertEq(b, fb ? price + dep : 0, "buyer credit");
        assertEq(s, fs ? dep : 0, "seller credit");
        assertEq(p, 0, "penalty wallet credit");
        assertEq(b + s + p, funded, "sum of credits == funded");
        assertEq(escrow.totalOutstanding(), funded + otherOutstanding, "cancel does not change outstanding");
        assertGe(usdc.balanceOf(address(escrow)), escrow.totalOutstanding());
        assertEq(uint8(_state(id)), uint8(Sure2PEscrowV4.State.Cancelled));

        uint256 bb = usdc.balanceOf(buyer);
        uint256 sb = usdc.balanceOf(seller);
        if (b > 0) {
            vm.prank(buyer);
            escrow.claim(id);
        }
        if (s > 0) {
            vm.prank(seller);
            escrow.claim(id);
        }
        assertEq(usdc.balanceOf(buyer) - bb, b);
        assertEq(usdc.balanceOf(seller) - sb, s);
        assertEq(escrow.totalOutstanding(), otherOutstanding);
        assertEq(usdc.balanceOf(address(escrow)), otherOutstanding, "only the unrelated escrow's money remains");
        assertGe(usdc.balanceOf(address(escrow)), escrow.totalOutstanding());
    }

    function testFuzz_Cancel_SignedBeforeFundingCreditsWhatIsFundedAtExecution(uint256 price, uint8 mode) public {
        price = bound(price, 1, 1e13);
        uint256 dep = _dep(price);
        uint256 id = _newEscrow(price);
        Sure2PEscrowV4.CancelRequest memory c = _req(id);
        bytes memory bs = _sig(c, buyerPk);
        bytes memory ss = _sig(c, sellerPk);
        mode = uint8(bound(mode, 0, 2));
        if (mode == 1) _fundB(id);
        if (mode == 2) _fundS(id);
        escrow.cancelFunding(id, c, bs, ss);
        (uint256 b, uint256 s,) = _credits(id);
        assertEq(b, mode == 1 ? price + dep : 0);
        assertEq(s, mode == 2 ? dep : 0);
    }

    function testFuzz_Cancel_NonceBumpsInvalidateOldSignatures(uint8 bumps, bool bySeller) public {
        bumps = uint8(bound(bumps, 1, 8));
        uint256 id = _newEscrow(PRICE);
        Sure2PEscrowV4.CancelRequest memory c = _req(id);
        bytes memory bs = _sig(c, buyerPk);
        bytes memory ss = _sig(c, sellerPk);
        for (uint8 i; i < bumps; ++i) {
            vm.prank(bySeller ? seller : buyer);
            escrow.bumpCancelNonce(id);
        }
        assertEq(escrow.cancelNonce(id), bumps);
        vm.expectRevert(abi.encodeWithSelector(Sure2PEscrowV4.CancelNonceMismatch.selector, 0, uint256(bumps)));
        escrow.cancelFunding(id, c, bs, ss);
        _cancel(id);
        assertEq(uint8(_state(id)), uint8(Sure2PEscrowV4.State.Cancelled));
        assertEq(escrow.cancelNonce(id), uint256(bumps) + 1);
    }

    function testFuzz_Cancel_DeadlineBoundary(uint256 signedIn, uint256 elapsed) public {
        signedIn = bound(signedIn, 0, 3 days);
        elapsed = bound(elapsed, 0, 3 days);
        uint256 id = _newEscrow(PRICE);
        Sure2PEscrowV4.CancelRequest memory c = _req(id);
        c.deadline = uint64(block.timestamp + signedIn);
        bytes memory bs = _sig(c, buyerPk);
        bytes memory ss = _sig(c, sellerPk);
        vm.warp(block.timestamp + elapsed);
        if (elapsed > signedIn) {
            vm.expectRevert(Sure2PEscrowV4.DeadlinePassed.selector);
            escrow.cancelFunding(id, c, bs, ss);
            assertEq(uint8(_state(id)), uint8(Sure2PEscrowV4.State.Funding));
        } else {
            escrow.cancelFunding(id, c, bs, ss);
            assertEq(uint8(_state(id)), uint8(Sure2PEscrowV4.State.Cancelled));
        }
    }

    function testFuzz_Cancel_RaceWithExpiry(uint256 dt, bool fundedBuyer) public {
        dt = bound(dt, 0, 2 days);
        uint256 id = _newEscrow(PRICE);
        if (fundedBuyer) _fundB(id);
        Sure2PEscrowV4.CancelRequest memory c = _req(id);
        c.deadline = uint64(block.timestamp + 30 days);
        bytes memory bs = _sig(c, buyerPk);
        bytes memory ss = _sig(c, sellerPk);
        vm.warp(block.timestamp + dt);
        uint256 funded = fundedBuyer ? PRICE + DEP : 0;
        if (dt > 24 hours) {
            escrow.expireUnfunded(id);
            vm.expectRevert(_invalidState(Sure2PEscrowV4.State.ExpiredUnfunded));
            escrow.cancelFunding(id, c, bs, ss);
        } else {
            vm.expectRevert(Sure2PEscrowV4.DeadlineNotPassed.selector);
            escrow.expireUnfunded(id);
            escrow.cancelFunding(id, c, bs, ss);
            vm.expectRevert(_invalidState(Sure2PEscrowV4.State.Cancelled));
            escrow.expireUnfunded(id);
        }
        // exactly one terminal transition: credited once
        (uint256 b, uint256 s,) = _credits(id);
        assertEq(b + s, funded);
    }

    function testFuzz_HashCancel_MatchesIndependentDigest(uint256 eid, uint256 nonce, uint64 deadline, bytes32 h) public view {
        Sure2PEscrowV4.CancelRequest memory c =
            Sure2PEscrowV4.CancelRequest({escrowId: eid, nonce: nonce, deadline: deadline, agreementHash: h});
        assertEq(escrow.hashCancel(c), Sure2PEscrowV4SigUtils.cancelDigest(address(escrow), c));
    }

    function testFuzz_Cancel_ForeignKeysNeverCancel(uint256 pk1, uint256 pk2) public {
        uint256 n = 115792089237316195423570985008687907852837564279074904382605163141518161494336;
        pk1 = bound(pk1, 1, n);
        pk2 = bound(pk2, 1, n);
        vm.assume(pk1 != buyerPk && pk2 != sellerPk);
        uint256 id = _newEscrow(PRICE);
        _fundB(id);
        Sure2PEscrowV4.CancelRequest memory c = _req(id);
        vm.expectRevert(abi.encodeWithSelector(Sure2PEscrowV4.InvalidSignature.selector, buyer));
        escrow.cancelFunding(id, c, _sig(c, pk1), _sig(c, sellerPk));
        vm.expectRevert(abi.encodeWithSelector(Sure2PEscrowV4.InvalidSignature.selector, seller));
        escrow.cancelFunding(id, c, _sig(c, buyerPk), _sig(c, pk2));
        assertEq(uint8(_state(id)), uint8(Sure2PEscrowV4.State.Funding));
    }

    function testFuzz_WorkedExample_PriceAndDepositArithmetic(uint256 price) public {
        price = bound(price, 1, 1e13);
        uint256 id = _newEscrow(price);
        _fundS(id);
        _cancel(id);
        assertEq(escrow.claimable(id, seller), (price + 3) / 4);
    }
}
