// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";

/// @dev Minimal ERC-1271 contract wallet: a signature is valid iff it is an ECDSA signature by `signer`.
/// `exec` lets the signer drive arbitrary calls (approve, fund, claim) from the wallet address.
contract Sure2PEscrowV4Wallet {
    address public immutable signer;
    bytes4 internal constant MAGIC = 0x1626ba7e;

    constructor(address signer_) {
        signer = signer_;
    }

    function isValidSignature(bytes32 hash, bytes calldata sig) external view returns (bytes4) {
        (address rec, ECDSA.RecoverError err,) = ECDSA.tryRecover(hash, sig);
        return (err == ECDSA.RecoverError.NoError && rec == signer) ? MAGIC : bytes4(0xffffffff);
    }

    function exec(address target, bytes calldata data) external returns (bytes memory ret) {
        require(msg.sender == signer, "not signer");
        bool ok;
        (ok, ret) = target.call(data);
        if (!ok) {
            assembly {
                revert(add(ret, 32), mload(ret))
            }
        }
    }
}
