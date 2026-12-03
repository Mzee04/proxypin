// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {PinCheck} from "./PinCheck.sol";

interface IERC20TransferFrom {
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
}

/// @notice Strict USDC router. A session allowlisted only to `pay` cannot move tokens
/// without `PinCheck.check` succeeding in the same transaction.
/// @dev This contract is not the deployed mainnet PinCheck. PinCheck.sol stays unchanged.
contract PinCheckRouter {
    struct Payout {
        address to;
        uint256 amount;
    }

    /// @notice Maximum recipients in one `pay` call.
    uint256 public constant MAX_PAYOUTS = 64;
    uint256 private constant WEEK = 1 weeks;
    uint256 private constant LOCKED = 2;

    /// @notice Checker whose `check` must pass before any pull.
    PinCheck public immutable checker;
    /// @notice Token pulled with `transferFrom`. Fixed to the token chosen at deployment.
    address public immutable token;
    uint256 private locked;
    /// @notice Batch ids that have already settled. A repeat in the same Unix week reverts.
    mapping(bytes32 batchId => bool settled) public settled;

    error InvalidChecker();
    error InvalidToken();
    error EmptyBatch();
    error BatchTooLarge(uint256 count, uint256 max);
    error ZeroAmount(uint256 index);
    error BadRecipient(uint256 index, address recipient);
    error DuplicateRecipient(address recipient);
    error AlreadySettled(bytes32 batchId);
    error Reentrancy();
    error TransferFailed(uint256 index, address recipient);

    event PayoutSent(bytes32 indexed batchId, address indexed to, uint256 amount);
    event BatchSettled(bytes32 indexed batchId, address indexed payer, uint256 week, uint256 total, uint256 count);

    /// @notice Deploys a router bound to one checker and one token.
    constructor(PinCheck checker_, address token_) {
        if (address(checker_) == address(0) || address(checker_).code.length == 0) revert InvalidChecker();
        if (token_ == address(0) || token_.code.length == 0) revert InvalidToken();
        checker = checker_;
        token = token_;
    }

    /// @notice The id `pay` would store for this payer and payout list at the current block timestamp.
    function preview(address payer, Payout[] calldata payouts) external view returns (bytes32) {
        return _batchId(payer, payouts);
    }

    /// @notice Checks the pinned token, then pulls `payouts` from the caller.
    /// @dev The caller must have approved this router. Identical payouts settle once per Unix week.
    function pay(Payout[] calldata payouts) external returns (bytes32 batchId) {
        if (locked == LOCKED) revert Reentrancy();
        locked = LOCKED;

        if (payouts.length == 0) revert EmptyBatch();
        if (payouts.length > MAX_PAYOUTS) revert BatchTooLarge(payouts.length, MAX_PAYOUTS);

        batchId = _batchId(msg.sender, payouts);
        if (settled[batchId]) revert AlreadySettled(batchId);

        uint256 total;
        for (uint256 i; i < payouts.length; ++i) {
            address to = payouts[i].to;
            uint256 amount = payouts[i].amount;
            if (amount == 0) revert ZeroAmount(i);
            if (to == address(0) || to == msg.sender || to == address(this) || to == token || to == address(checker)) {
                revert BadRecipient(i, to);
            }
            for (uint256 j; j < i; ++j) {
                if (payouts[j].to == to) revert DuplicateRecipient(to);
            }
            total += amount;
        }

        // The flag rolls back if `check` or a pull reverts, so a failed attempt can be retried.
        settled[batchId] = true;
        checker.check(token);

        for (uint256 i; i < payouts.length; ++i) {
            _pull(msg.sender, payouts[i].to, payouts[i].amount, i);
            emit PayoutSent(batchId, payouts[i].to, payouts[i].amount);
        }
        emit BatchSettled(batchId, msg.sender, block.timestamp / WEEK, total, payouts.length);
        locked = 0;
    }

    function _batchId(address payer, Payout[] calldata payouts) private view returns (bytes32) {
        return keccak256(abi.encode(block.chainid, payer, token, block.timestamp / WEEK, payouts));
    }

    function _pull(address from, address to, uint256 amount, uint256 index) private {
        (bool ok, bytes memory result) = token.call(abi.encodeCall(IERC20TransferFrom.transferFrom, (from, to, amount)));
        if (!ok) {
            assembly {
                revert(add(result, 32), mload(result))
            }
        }
        if (result.length != 32 || abi.decode(result, (uint256)) != 1) revert TransferFailed(index, to);
    }
}
