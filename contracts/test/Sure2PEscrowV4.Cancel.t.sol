// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Vm} from "forge-std/Vm.sol";
import {Sure2PEscrowV4} from "../Sure2PEscrowV4.sol";
import {Sure2PEscrowV4Base} from "./Sure2PEscrowV4.Base.t.sol";
import {Sure2PEscrowV4SigUtils} from "./mocks/Sure2PEscrowV4SigUtils.sol";
import {Sure2PEscrowV4Wallet} from "./mocks/Sure2PEscrowV4Wallet.sol";

/// @dev cancelFunding happy paths: funded combinations, relayer, ERC-1271, timing, hashCancel, enum layout.
contract Sure2PEscrowV4CancelTest is Sure2PEscrowV4Base {
    event FundingCancelled(uint256 indexed escrowId, uint256 buyerRefund, uint256 sellerRefund);
    event CreditAssigned(uint256 indexed escrowId, address indexed account, uint256 amount);
    event Claimed(uint256 indexed escrowId, address indexed account, uint256 amount);

    // ------------------------------------------------------------ enum / typehash / hash

    function test_Enum_NumericValuesUnchangedAndCancelledIsNine() public pure {
        assertEq(uint8(Sure2PEscrowV4.State.None), 0);
        assertEq(uint8(Sure2PEscrowV4.State.Funding), 1);
        assertEq(uint8(Sure2PEscrowV4.State.Active), 2);
        assertEq(uint8(Sure2PEscrowV4.State.Overdue), 3);
        assertEq(uint8(Sure2PEscrowV4.State.Disputed), 4);
        assertEq(uint8(Sure2PEscrowV4.State.PreliminaryRuling), 5);
        assertEq(uint8(Sure2PEscrowV4.State.Appealed), 6);
        assertEq(uint8(Sure2PEscrowV4.State.Finalized), 7);
        assertEq(uint8(Sure2PEscrowV4.State.ExpiredUnfunded), 8);
        assertEq(uint8(Sure2PEscrowV4.State.Cancelled), 9);
    }

    function test_Domain_VersionIs4() public view {
        assertEq(escrow.domainSeparator(), Sure2PEscrowV4SigUtils.domainSeparatorWith(address(escrow), "4", block.chainid));
    }

    function test_CancelTypehash_MatchesSpec() public view {
        assertEq(
            escrow.CANCEL_TYPEHASH(),
            keccak256("CancelFunding(uint256 escrowId,uint256 nonce,uint64 deadline,bytes32 agreementHash)")
        );
    }

    function test_HashCancel_MatchesIndependentDigest() public {
        uint256 id = _newEscrow(PRICE);
        Sure2PEscrowV4.CancelRequest memory c = _req(id);
        assertEq(escrow.hashCancel(c), Sure2PEscrowV4SigUtils.cancelDigest(address(escrow), c));
        bytes32 manual = keccak256(
            abi.encodePacked(
                "\x19\x01",
                escrow.domainSeparator(),
                keccak256(abi.encode(escrow.CANCEL_TYPEHASH(), c.escrowId, c.nonce, c.deadline, c.agreementHash))
            )
        );
        assertEq(escrow.hashCancel(c), manual);
        // every field is bound
        Sure2PEscrowV4.CancelRequest memory d = _copy(c);
        d.nonce = 1;
        assertTrue(escrow.hashCancel(d) != escrow.hashCancel(c));
        d = _copy(c);
        d.deadline += 1;
        assertTrue(escrow.hashCancel(d) != escrow.hashCancel(c));
        d = _copy(c);
        d.escrowId += 1;
        assertTrue(escrow.hashCancel(d) != escrow.hashCancel(c));
        d = _copy(c);
        d.agreementHash = bytes32(uint256(1));
        assertTrue(escrow.hashCancel(d) != escrow.hashCancel(c));
    }

    function _copy(Sure2PEscrowV4.CancelRequest memory c) internal pure returns (Sure2PEscrowV4.CancelRequest memory) {
        return Sure2PEscrowV4.CancelRequest(c.escrowId, c.nonce, c.deadline, c.agreementHash);
    }

    // ------------------------------------------------------------ nobody funded

    function test_Cancel_NobodyFunded() public {
        uint256 id = _newEscrow(PRICE);
        vm.recordLogs();
        vm.expectEmit(true, false, false, true, address(escrow));
        emit FundingCancelled(id, 0, 0);
        _cancel(id);

        assertEq(uint8(_state(id)), uint8(Sure2PEscrowV4.State.Cancelled));
        (uint256 b, uint256 s, uint256 p) = _credits(id);
        assertEq(b + s + p, 0, "no credits");
        assertEq(escrow.totalOutstanding(), 0);
        assertEq(escrow.cancelNonce(id), 1);
        assertEq(usdc.balanceOf(address(escrow)), 0);

        // exactly one escrow event (FundingCancelled), no CreditAssigned
        Vm.Log[] memory logs = vm.getRecordedLogs();
        uint256 n;
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].emitter == address(escrow)) {
                ++n;
                assertEq(logs[i].topics[0], FundingCancelled.selector);
            }
        }
        assertEq(n, 1);

        vm.prank(buyer);
        vm.expectRevert(Sure2PEscrowV4.NoCredit.selector);
        escrow.claim(id);
        vm.prank(seller);
        vm.expectRevert(Sure2PEscrowV4.NoCredit.selector);
        escrow.claim(id);
    }

    // ------------------------------------------------------------ only seller funded (worked example)

    function test_Cancel_OnlySellerFunded_CreditsExactDepositAndClaimDrains() public {
        uint256 id = _newEscrow(PRICE);
        _fundS(id);
        assertEq(escrow.totalOutstanding(), DEP);

        vm.expectEmit(true, true, false, true, address(escrow));
        emit CreditAssigned(id, seller, DEP);
        vm.expectEmit(true, false, false, true, address(escrow));
        emit FundingCancelled(id, 0, DEP);
        _cancel(id);

        assertEq(uint8(_state(id)), uint8(Sure2PEscrowV4.State.Cancelled));
        (uint256 b, uint256 s, uint256 p) = _credits(id);
        assertEq(b, 0);
        assertEq(s, DEP);
        assertEq(p, 0);
        assertEq(escrow.totalOutstanding(), DEP, "cancel does not change outstanding");
        assertEq(usdc.balanceOf(address(escrow)), DEP);

        vm.prank(buyer);
        vm.expectRevert(Sure2PEscrowV4.NoCredit.selector);
        escrow.claim(id);

        uint256 sb = usdc.balanceOf(seller);
        vm.expectEmit(true, true, false, true, address(escrow));
        emit Claimed(id, seller, DEP);
        vm.prank(seller);
        escrow.claim(id);
        assertEq(usdc.balanceOf(seller) - sb, DEP);
        assertEq(usdc.balanceOf(address(escrow)), 0, "drained");
        assertEq(escrow.totalOutstanding(), 0);
        vm.prank(seller);
        vm.expectRevert(Sure2PEscrowV4.NoCredit.selector);
        escrow.claim(id);
    }

    // ------------------------------------------------------------ only buyer funded

    function test_Cancel_OnlyBuyerFunded_CreditsPricePlusDeposit() public {
        uint256 id = _newEscrow(PRICE);
        _fundB(id);

        vm.expectEmit(true, true, false, true, address(escrow));
        emit CreditAssigned(id, buyer, PRICE + DEP);
        vm.expectEmit(true, false, false, true, address(escrow));
        emit FundingCancelled(id, PRICE + DEP, 0);
        _cancel(id);

        (uint256 b, uint256 s, uint256 p) = _credits(id);
        assertEq(b, PRICE + DEP);
        assertEq(s, 0);
        assertEq(p, 0);
        assertEq(escrow.totalOutstanding(), PRICE + DEP);

        uint256 bb = usdc.balanceOf(buyer);
        vm.prank(buyer);
        escrow.claim(id);
        assertEq(usdc.balanceOf(buyer) - bb, PRICE + DEP);
        assertEq(usdc.balanceOf(address(escrow)), 0);
        assertEq(escrow.totalOutstanding(), 0);
        vm.prank(seller);
        vm.expectRevert(Sure2PEscrowV4.NoCredit.selector);
        escrow.claim(id);
    }

    function test_Cancel_OddPriceRoundedDeposit() public {
        uint256 id = _newEscrow(101); // deposit 26
        _fundB(id);
        _cancel(id);
        assertEq(escrow.claimable(id, buyer), 101 + 26);
        assertEq(escrow.claimable(id, seller), 0);
    }

    // ------------------------------------------------------------ signatures made before funding stay valid

    function test_Cancel_SignaturesMadeBeforeFundingCreditActualFundingAtExecution() public {
        uint256 id = _newEscrow(PRICE);
        Sure2PEscrowV4.CancelRequest memory c = _req(id);
        bytes memory bs = _sig(c, buyerPk);
        bytes memory ss = _sig(c, sellerPk);

        _fundS(id); // funding happens AFTER the signatures were made; nonce unchanged
        assertEq(escrow.cancelNonce(id), 0);

        vm.prank(stranger);
        escrow.cancelFunding(id, c, bs, ss);
        (uint256 b, uint256 s,) = _credits(id);
        assertEq(b, 0);
        assertEq(s, DEP, "credits what was funded at execution time");
    }

    function test_Cancel_SignaturesMadeBeforeFunding_BothFundedThenRevert_OneFundedThenOk() public {
        uint256 id = _newEscrow(PRICE);
        Sure2PEscrowV4.CancelRequest memory c = _req(id);
        bytes memory bs = _sig(c, buyerPk);
        bytes memory ss = _sig(c, sellerPk);
        _fundB(id);
        // other side funds first on another escrow? here: seller funds -> Active -> stale cancel reverts
        _fundS(id);
        vm.expectRevert(_invalidState(Sure2PEscrowV4.State.Active));
        escrow.cancelFunding(id, c, bs, ss);
        assertEq(escrow.claimable(id, buyer) + escrow.claimable(id, seller), 0);
    }

    // ------------------------------------------------------------ relayer

    function test_Cancel_ByRelayerCreditsOnlyFundedWallets() public {
        uint256 id = _newEscrow(PRICE);
        _fundB(id);
        address relayer = makeAddr("relayer");
        _cancelAs(relayer, id, _req(id));
        assertEq(uint8(_state(id)), uint8(Sure2PEscrowV4.State.Cancelled));
        assertEq(escrow.claimable(id, relayer), 0);
        assertEq(escrow.claimable(id, buyer), PRICE + DEP);
    }

    function test_Cancel_ByPartyAndByOwnerRelayerBothFineWithSignatures() public {
        uint256 a = _newEscrow(PRICE);
        _cancelAs(buyer, a, _req(a));
        assertEq(uint8(_state(a)), uint8(Sure2PEscrowV4.State.Cancelled));
        uint256 b = _newEscrow(PRICE);
        _cancelAs(seller, b, _req(b));
        assertEq(uint8(_state(b)), uint8(Sure2PEscrowV4.State.Cancelled));
        uint256 c = _newEscrow(PRICE);
        _cancelAs(owner, c, _req(c)); // relaying a fully signed cancel is allowed; owner gains nothing
        assertEq(escrow.claimable(c, owner), 0);
    }

    // ------------------------------------------------------------ ERC-1271 contract wallets

    function _walletEscrow(bool buyerIsWallet, bool sellerIsWallet)
        internal
        returns (uint256 id, Sure2PEscrowV4Wallet bw, Sure2PEscrowV4Wallet sw)
    {
        bw = new Sure2PEscrowV4Wallet(buyer);
        sw = new Sure2PEscrowV4Wallet(seller);
        address b = buyerIsWallet ? address(bw) : buyer;
        address s = sellerIsWallet ? address(sw) : seller;
        id = _create(_agreementFor(b, s, PRICE));
        if (buyerIsWallet) {
            usdc.mint(address(bw), 1e12);
            vm.startPrank(buyer);
            bw.exec(address(usdc), abi.encodeWithSignature("approve(address,uint256)", address(escrow), type(uint256).max));
            vm.stopPrank();
        }
        if (sellerIsWallet) {
            usdc.mint(address(sw), 1e12);
            vm.startPrank(seller);
            sw.exec(address(usdc), abi.encodeWithSignature("approve(address,uint256)", address(escrow), type(uint256).max));
            vm.stopPrank();
        }
    }

    function test_Cancel_Erc1271_BothWallets() public {
        (uint256 id, Sure2PEscrowV4Wallet bw, Sure2PEscrowV4Wallet sw) = _walletEscrow(true, true);
        vm.prank(buyer);
        bw.exec(address(escrow), abi.encodeCall(escrow.fundBuyer, (id)));
        _cancel(id); // both parties are contract wallets validated through ERC-1271
        assertEq(uint8(_state(id)), uint8(Sure2PEscrowV4.State.Cancelled));
        assertEq(escrow.claimable(id, address(bw)), PRICE + DEP);
        assertEq(escrow.claimable(id, address(sw)), 0);

        uint256 before_ = usdc.balanceOf(address(bw));
        vm.prank(buyer);
        bw.exec(address(escrow), abi.encodeCall(escrow.claim, (id)));
        assertEq(usdc.balanceOf(address(bw)) - before_, PRICE + DEP);
        assertEq(usdc.balanceOf(address(escrow)), 0);
    }

    function test_Cancel_Erc1271_SellerWalletOnlySellerFunded() public {
        (uint256 id,, Sure2PEscrowV4Wallet sw) = _walletEscrow(false, true);
        vm.prank(seller);
        sw.exec(address(escrow), abi.encodeCall(escrow.fundSeller, (id)));
        _cancel(id);
        assertEq(escrow.claimable(id, address(sw)), DEP);
        vm.prank(seller);
        sw.exec(address(escrow), abi.encodeCall(escrow.claim, (id)));
        assertEq(usdc.balanceOf(address(escrow)), 0);
    }

    function test_Cancel_Erc1271_WalletRejectsForeignSignature() public {
        (uint256 id, Sure2PEscrowV4Wallet bw,) = _walletEscrow(true, false);
        Sure2PEscrowV4.CancelRequest memory c = _req(id);
        (, uint256 otherPk) = makeAddrAndKey("someoneElse");
        bytes memory bad = _sig(c, otherPk); // not the wallet's signer
        bytes memory ss = _sig(c, sellerPk);
        vm.expectRevert(abi.encodeWithSelector(Sure2PEscrowV4.InvalidSignature.selector, address(bw)));
        escrow.cancelFunding(id, c, bad, ss);
        // the correct signer works
        escrow.cancelFunding(id, c, _sig(c, buyerPk), ss);
        assertEq(uint8(_state(id)), uint8(Sure2PEscrowV4.State.Cancelled));
    }

    // ------------------------------------------------------------ timing / racing expiry

    function test_Cancel_ExactlyAtFundingDeadlineSucceedsWhileStillFunding() public {
        uint256 id = _newEscrow(PRICE);
        _fundB(id);
        uint64 dl = escrow.getEscrow(id).fundingDeadline;
        vm.warp(dl);
        vm.expectRevert(Sure2PEscrowV4.DeadlineNotPassed.selector);
        escrow.expireUnfunded(id); // expiry not yet possible at the deadline second
        _cancel(id); // signed deadline == fundingDeadline, allowed at block.timestamp == deadline
        assertEq(uint8(_state(id)), uint8(Sure2PEscrowV4.State.Cancelled));
        assertEq(escrow.claimable(id, buyer), PRICE + DEP);
    }

    function test_Cancel_OneSecondAfterSignedDeadlineReverts() public {
        uint256 id = _newEscrow(PRICE);
        Sure2PEscrowV4.CancelRequest memory c = _req(id);
        bytes memory bs = _sig(c, buyerPk);
        bytes memory ss = _sig(c, sellerPk);
        vm.warp(uint256(c.deadline) + 1);
        vm.expectRevert(Sure2PEscrowV4.DeadlinePassed.selector);
        escrow.cancelFunding(id, c, bs, ss);
        // expiry works as in V3, and the cancel stays dead afterwards
        escrow.expireUnfunded(id);
        vm.expectRevert(_invalidState(Sure2PEscrowV4.State.ExpiredUnfunded));
        escrow.cancelFunding(id, c, bs, ss);
    }

    function test_Cancel_AfterExpireUnfundedReverts() public {
        uint256 id = _newEscrow(PRICE);
        _fundS(id);
        Sure2PEscrowV4.CancelRequest memory c = _req(id);
        c.deadline = uint64(block.timestamp + 10 days); // a deadline far beyond the funding window
        bytes memory bs = _sig(c, buyerPk);
        bytes memory ss = _sig(c, sellerPk);
        skip(24 hours + 1);
        escrow.expireUnfunded(id);
        vm.expectRevert(_invalidState(Sure2PEscrowV4.State.ExpiredUnfunded));
        escrow.cancelFunding(id, c, bs, ss);
        assertEq(escrow.claimable(id, seller), DEP); // credited once, by expiry only
    }

    function test_Cancel_LongerSignedDeadlineStillWorksPastFundingDeadlineUntilExpired() public {
        // Documented by the design: only the signed deadline and state gate a cancel, so while nobody has
        // called expireUnfunded a jointly signed cancel is still honoured. It cannot double-credit.
        uint256 id = _newEscrow(PRICE);
        _fundB(id);
        Sure2PEscrowV4.CancelRequest memory c = _req(id);
        c.deadline = uint64(block.timestamp + 10 days);
        skip(24 hours + 5);
        _cancelAs(stranger, id, c);
        assertEq(uint8(_state(id)), uint8(Sure2PEscrowV4.State.Cancelled));
        assertEq(escrow.claimable(id, buyer), PRICE + DEP);
        vm.expectRevert(_invalidState(Sure2PEscrowV4.State.Cancelled));
        escrow.expireUnfunded(id);
    }

    // ------------------------------------------------------------ independence of escrows

    function test_Cancel_OtherEscrowsUntouchedAndNonceIsPerEscrow() public {
        uint256 a = _newEscrow(PRICE);
        uint256 b = _newEscrow(PRICE);
        _fundB(b);
        _cancel(a);
        assertEq(escrow.cancelNonce(a), 1);
        assertEq(escrow.cancelNonce(b), 0);
        assertEq(uint8(_state(b)), uint8(Sure2PEscrowV4.State.Funding));
        _fundS(b);
        assertEq(uint8(_state(b)), uint8(Sure2PEscrowV4.State.Active));
    }

    function test_Cancel_SettlementNonceNotAffected() public {
        uint256 id = _newEscrow(PRICE);
        _cancel(id);
        assertEq(escrow.getEscrow(id).settlementNonce, 0);
    }

    function test_Cancel_CancelledAgreementHashStaysUsed() public {
        Sure2PEscrowV4.Agreement memory a = _agreementFor(buyer, seller, PRICE);
        uint256 id = _create(a);
        _cancel(id);
        bytes32 d = Sure2PEscrowV4SigUtils.agreementDigest(address(escrow), a);
        bytes memory bs = Sure2PEscrowV4SigUtils.sign(buyerPk, d);
        bytes memory ss = Sure2PEscrowV4SigUtils.sign(sellerPk, d);
        vm.expectRevert(Sure2PEscrowV4.AgreementHashUsed.selector);
        escrow.createEscrow(a, bs, ss);
    }
}
