// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {PinCheck} from "../src/PinCheck.sol";
import {MockImpl, MockProxy, ShortGetter, AtomicBatcher} from "../src/test-helpers/Mocks.sol";

interface Vm {
    function prank(address caller) external;
    function expectRevert(bytes calldata data) external;
    function envOr(string calldata key, string calldata fallbackValue) external returns (string memory);
    function createSelectFork(string calldata rpc, uint256 blockNumber) external returns (uint256);
    function load(address target, bytes32 slot) external view returns (bytes32);
    function store(address target, bytes32 slot, bytes32 value) external;
    function skip(bool skipTest, string calldata reason) external;
}

contract PinCheckTest {
    Vm constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));
    address constant ADMIN = address(101);
    PinCheck checker;
    MockProxy proxy;
    MockImpl impl;
    PinCheck.Pin pin;

    function setUp() public {
        checker = new PinCheck(address(this));
        impl = new MockImpl();
        proxy = new MockProxy(address(impl), ADMIN);
        pin = PinCheck.Pin(address(impl), ADMIN, address(proxy).codehash, address(impl).codehash, true);
        checker.setPin(address(proxy), pin);
    }

    function testOwnerOnly() public {
        address caller = address(102);
        bytes memory err = abi.encodeWithSelector(PinCheck.Unauthorized.selector, caller);
        vm.expectRevert(err);
        vm.prank(caller);
        checker.setPin(address(proxy), pin);
        vm.expectRevert(err);
        vm.prank(caller);
        checker.clearPin(address(proxy));
        checker.clearPin(address(proxy));
        vm.expectRevert(abi.encodeWithSelector(PinCheck.NoPin.selector, address(proxy)));
        checker.check(address(proxy));
    }

    function testMatchingPinAndCheckMany() public {
        checker.check(address(proxy));
        address[] memory tokens = new address[](2);
        tokens[0] = address(proxy);
        tokens[1] = address(proxy);
        checker.checkMany(tokens);
        tokens[1] = address(102);
        vm.expectRevert(abi.encodeWithSelector(PinCheck.NoPin.selector, tokens[1]));
        checker.checkMany(tokens);
    }

    function testMissingPin() public {
        vm.expectRevert(abi.encodeWithSelector(PinCheck.NoPin.selector, address(103)));
        checker.check(address(103));
    }

    function testProxyCodehashMismatch() public {
        pin.proxyCodehash = bytes32(0);
        checker.setPin(address(proxy), pin);
        vm.expectRevert(
            abi.encodeWithSelector(
                PinCheck.ProxyCodehashMismatch.selector, address(proxy), bytes32(0), address(proxy).codehash
            )
        );
        checker.check(address(proxy));
    }

    function testAdminMismatch() public {
        pin.admin = address(103);
        checker.setPin(address(proxy), pin);
        vm.expectRevert(abi.encodeWithSelector(PinCheck.AdminMismatch.selector, address(proxy), pin.admin, ADMIN));
        checker.check(address(proxy));
    }

    function testZeroAdminSkipsCheck() public {
        pin.admin = address(0);
        checker.setPin(address(proxy), pin);
        checker.check(address(proxy));
    }

    function testImplCodehashMismatch() public {
        pin.implCodehash = bytes32(0);
        checker.setPin(address(proxy), pin);
        vm.expectRevert(
            abi.encodeWithSelector(
                PinCheck.ImplCodehashMismatch.selector, address(proxy), bytes32(0), address(impl).codehash
            )
        );
        checker.check(address(proxy));
    }

    function testGetterMissing() public {
        assertGetterFailed(address(impl));
    }

    function testGetterShort() public {
        assertGetterFailed(address(new ShortGetter()));
    }

    function testAtomicBatchRejectsChangedImplementation() public {
        AtomicBatcher batcher = new AtomicBatcher();
        proxy.mint(address(batcher), 100);
        AtomicBatcher.Call[] memory calls = new AtomicBatcher.Call[](3);
        calls[0] = AtomicBatcher.Call(address(checker), abi.encodeCall(checker.check, (address(proxy))));
        calls[1] = AtomicBatcher.Call(address(proxy), abi.encodeCall(proxy.transfer, (address(101), 20)));
        calls[2] = AtomicBatcher.Call(address(proxy), abi.encodeCall(proxy.transfer, (address(102), 30)));
        address replacement = address(new MockImpl());
        proxy.setImplementation(replacement);
        vm.expectRevert(
            abi.encodeWithSelector(PinCheck.ImplMismatch.selector, address(proxy), address(impl), replacement)
        );
        batcher.execute(calls);
        require(proxy.balanceOf(address(batcher)) == 100, "sender balance changed");
        require(proxy.balanceOf(address(101)) == 0 && proxy.balanceOf(address(102)) == 0, "recipient balance changed");
        proxy.setImplementation(address(impl));
        batcher.execute(calls);
        require(proxy.balanceOf(address(batcher)) == 50, "sender balance did not decrease");
        require(proxy.balanceOf(address(101)) == 20 && proxy.balanceOf(address(102)) == 30, "transfers did not settle");
    }

    function assertGetterFailed(address target) private {
        pin.proxyCodehash = target.codehash;
        checker.setPin(target, pin);
        vm.expectRevert(abi.encodeWithSelector(PinCheck.GetterFailed.selector, target));
        checker.check(target);
    }
}
