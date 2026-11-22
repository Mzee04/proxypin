// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {PinCheck} from "../src/PinCheck.sol";
import {MockImpl, AtomicBatcher} from "../src/test-helpers/Mocks.sol";
import {Vm} from "./PinCheck.t.sol";

interface CircleProxy {
    function implementation() external view returns (address);
    function admin() external view returns (address);
    function symbol() external view returns (string memory);
    function decimals() external view returns (uint8);
    function balanceOf(address who) external view returns (uint256);
    function transfer(address to, uint256 amount) external returns (bool);
}

contract PinCheckForkTest {
    Vm constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));
    uint256 constant BLOCK = 83_385_240;
    address constant USDC = 0xcebA9300f2b948710d2653dD7B07f33A8B32118C;
    address constant IMPL = 0xdA06D4e3F59fE2C8ff3077A9D50D5BE5E231BEcD;
    address constant ADMIN = 0x2973D27f9873babb7f2c48716234b901D4E7b494;
    // Recipient in a USDC Transfer log in blocks 83,385,140 through 83,385,240.
    address constant HOLDER = address(bytes20(hex"cd437749e43a154c07f3553504c68fbfd56b8778"));
    bytes32 constant ZOS_IMPL = 0x7050c9e0f4ca769c69bd3a8ef740bc37934f8e2c036e5a723fd8ee048ed3f8c3;
    bytes32 constant ZOS_ADMIN = keccak256("org.zeppelinos.proxy.admin");
    bytes32 constant PROXY_HASH = 0x14254a76b7b2554180021c6390e814e73dee647ae91b7198da08de5145214493;
    bytes32 constant IMPL_HASH = 0x890d68bf730a782527f375e398501e45fb397df58571497d2c11678c24e1d903;
    bytes constant SUFFIX = hex"63656c6f5f74657374313233340d0080218021802180218021802180218021";
    CircleProxy constant token = CircleProxy(USDC);
    PinCheck checker;

    event log_named_uint(string key, uint256 value);

    function setUp() public {
        string memory rpc = vm.envOr("CELO_RPC_URL", string(""));
        vm.skip(bytes(rpc).length == 0, "CELO_RPC_URL is unset");
        vm.createSelectFork(rpc, BLOCK);
        require(block.chainid == 42220, "expected Celo mainnet");
        require(keccak256("org.zeppelinos.proxy.implementation") == ZOS_IMPL, "ZOS implementation constant differs");
        vm.prank(address(101));
        require(token.implementation() == IMPL, "unexpected USDC implementation getter");
        vm.prank(address(101));
        require(token.admin() == ADMIN, "unexpected USDC admin getter");
        require(vm.load(USDC, ZOS_IMPL) == bytes32(uint256(uint160(IMPL))), "unexpected ZOS implementation slot");
        require(vm.load(USDC, ZOS_ADMIN) == bytes32(uint256(uint160(ADMIN))), "unexpected ZOS admin slot");
        require(keccak256(bytes(token.symbol())) == keccak256("USDC") && token.decimals() == 6, "unexpected token");
        require(USDC.codehash == PROXY_HASH && IMPL.codehash == IMPL_HASH, "unexpected USDC code hashes");
        checker = new PinCheck(address(this));
        checker.setPin(USDC, PinCheck.Pin(IMPL, ADMIN, PROXY_HASH, IMPL_HASH, true));
    }

    function testForkCheckPassesAndReportsGas() public {
        uint256 beforeGas = gasleft();
        checker.check(USDC);
        emit log_named_uint("PinCheck.check call gas", beforeGas - gasleft());
    }

    function testForkWrongImplHash() public {
        checker.setPin(USDC, PinCheck.Pin(IMPL, ADMIN, PROXY_HASH, bytes32(0), true));
        vm.expectRevert(abi.encodeWithSelector(PinCheck.ImplCodehashMismatch.selector, USDC, bytes32(0), IMPL_HASH));
        checker.check(USDC);
    }

    function testForkSuffixedCallsAndUpgradeRollback() public {
        AtomicBatcher batcher = new AtomicBatcher();
        address recipient = address(200);
        require(token.balanceOf(HOLDER) >= 2, "fork holder balance too low");
        vm.prank(HOLDER);
        require(token.transfer(address(batcher), 2), "funding failed");
        uint256 recipientBefore = token.balanceOf(recipient);
        AtomicBatcher.Call[] memory calls = new AtomicBatcher.Call[](2);
        calls[0] = AtomicBatcher.Call(address(checker), bytes.concat(abi.encodeCall(checker.check, (USDC)), SUFFIX));
        calls[1] = AtomicBatcher.Call(USDC, bytes.concat(abi.encodeCall(token.transfer, (recipient, 1)), SUFFIX));
        batcher.execute(calls);
        require(
            token.balanceOf(address(batcher)) == 1 && token.balanceOf(recipient) == recipientBefore + 1,
            "suffixed transfer did not settle"
        );

        address replacement = address(new MockImpl());
        vm.store(USDC, ZOS_IMPL, bytes32(uint256(uint160(replacement))));
        bytes memory errorData = abi.encodeWithSelector(PinCheck.ImplMismatch.selector, USDC, IMPL, replacement);
        vm.expectRevert(errorData);
        checker.check(USDC);
        vm.expectRevert(errorData);
        batcher.execute(calls);
        vm.store(USDC, ZOS_IMPL, bytes32(uint256(uint160(IMPL))));
        require(
            token.balanceOf(address(batcher)) == 1 && token.balanceOf(recipient) == recipientBefore + 1,
            "upgrade batch changed balances"
        );
    }
}
