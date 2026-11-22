// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @notice Compares a proxy's public getters and code hashes with owner-approved values.
contract PinCheck {
    /// @notice Expected proxy settings. A zero admin skips the admin check.
    struct Pin {
        address impl;
        address admin;
        bytes32 proxyCodehash;
        bytes32 implCodehash;
        bool active;
    }

    /// @notice Account allowed to manage pins.
    address public immutable owner;
    /// @notice Owner-approved values indexed by token address.
    mapping(address token => Pin) public pins;

    /// @notice The caller does not own this checker.
    error Unauthorized(address caller);
    /// @notice The constructor requires a nonzero owner.
    error InvalidOwner();
    /// @notice No active pin exists for the token.
    error NoPin(address token);
    /// @notice The proxy is missing or its code hash differs.
    error ProxyCodehashMismatch(address token, bytes32 expected, bytes32 actual);
    /// @notice A required getter failed or did not return an ABI address.
    error GetterFailed(address token);
    /// @notice The implementation address differs.
    error ImplMismatch(address token, address expected, address actual);
    /// @notice The admin address differs.
    error AdminMismatch(address token, address expected, address actual);
    /// @notice The implementation is missing or its code hash differs.
    error ImplCodehashMismatch(address token, bytes32 expected, bytes32 actual);

    /// @notice An owner stored a pin.
    event PinSet(address indexed token, Pin pin);
    /// @notice An owner removed a pin.
    event PinCleared(address indexed token);
    /// @notice A pin matched during a successful transaction.
    event PinChecked(address indexed token, address indexed impl, uint256 blockNumber);

    /// @notice Creates a checker managed by the supplied owner.
    constructor(address owner_) {
        if (owner_ == address(0)) revert InvalidOwner();
        owner = owner_;
    }

    /// @notice Restricts pin management to the owner.
    modifier onlyOwner() {
        if (msg.sender != owner) revert Unauthorized(msg.sender);
        _;
    }

    /// @notice Stores all expected values for a token.
    function setPin(address token, Pin calldata pin) external onlyOwner {
        pins[token] = pin;
        emit PinSet(token, pin);
    }

    /// @notice Removes a pin so future checks revert.
    function clearPin(address token) external onlyOwner {
        delete pins[token];
        emit PinCleared(token);
    }

    /// @notice Reverts if the proxy's getters or code hashes differ from the pin.
    function check(address token) public {
        Pin memory pin = pins[token];
        if (!pin.active) revert NoPin(token);
        bytes32 proxyHash = token.codehash;
        if (token.code.length == 0 || proxyHash != pin.proxyCodehash) {
            revert ProxyCodehashMismatch(token, pin.proxyCodehash, proxyHash);
        }
        address impl = readGetter(token, 0x5c60da1b);
        if (impl != pin.impl) revert ImplMismatch(token, pin.impl, impl);
        if (pin.admin != address(0)) {
            address admin = readGetter(token, 0xf851a440);
            if (admin != pin.admin) revert AdminMismatch(token, pin.admin, admin);
        }
        bytes32 implHash = impl.codehash;
        if (impl.code.length == 0 || implHash != pin.implCodehash) {
            revert ImplCodehashMismatch(token, pin.implCodehash, implHash);
        }
        emit PinChecked(token, impl, block.number);
    }

    /// @notice Checks all tokens and reverts the entire call on the first mismatch.
    function checkMany(address[] calldata tokens) external {
        for (uint256 i; i < tokens.length; ++i) check(tokens[i]);
    }

    /// @dev Reads a getter and rejects malformed ABI addresses.
    function readGetter(address token, bytes4 selector) private view returns (address) {
        (bool ok, bytes memory result) = token.staticcall(abi.encodeWithSelector(selector));
        if (!ok || result.length != 32) revert GetterFailed(token);
        uint256 word = abi.decode(result, (uint256));
        if (word > type(uint160).max) revert GetterFailed(token);
        return address(uint160(word));
    }
}
