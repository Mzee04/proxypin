// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {PinCheck} from "../src/PinCheck.sol";
import {PinCheckRouter} from "../src/PinCheckRouter.sol";
import {AtomicBatcher, MockImpl, MockProxy} from "../src/test-helpers/Mocks.sol";

interface RouterVm {
    function prank(address caller) external;
    function warp(uint256 timestamp) external;
    function expectRevert(bytes calldata data) external;
    function assume(bool condition) external;
}

contract FalseToken {
    address public implementation;
    address public admin;

    constructor(address impl, address admin_) {
        implementation = impl;
        admin = admin_;
    }

    function transferFrom(address, address, uint256) external pure returns (bool) {
        return false;
    }
}

contract ReentrantToken {
    address public implementation;
    address public admin;
    PinCheckRouter router;

    constructor(address impl, address admin_) {
        implementation = impl;
        admin = admin_;
    }

    function setRouter(PinCheckRouter router_) external {
        router = router_;
    }

    function transferFrom(address, address, uint256) external returns (bool) {
        PinCheckRouter.Payout[] memory again = new PinCheckRouter.Payout[](1);
        again[0] = PinCheckRouter.Payout(address(0xBEEF), 1);
        router.pay(again);
        return true;
    }
}

contract PinCheckRouterTest {
    RouterVm constant vm = RouterVm(address(uint160(uint256(keccak256("hevm cheat code")))));
    uint256 constant WEEK = 1 weeks;
    uint256 constant TS = 1_699_488_000;
    address constant PAYER = address(0x1001);
    address constant RECIPIENT = address(0x4004);
    address constant SECOND = address(0x4005);

    PinCheck checker;
    MockImpl impl;
    MockProxy token;
    PinCheckRouter router;
    PinCheck.Pin pin;

    function setUp() public {
        checker = new PinCheck(address(this));
        impl = new MockImpl();
        token = new MockProxy(address(impl), address(0xA11CE));
        pin = PinCheck.Pin(address(impl), address(0xA11CE), address(token).codehash, address(impl).codehash, true);
        checker.setPin(address(token), pin);
        router = new PinCheckRouter(checker, address(token));
        vm.warp(TS);
    }

    function testPayChecksPinThenPullsAndBlocksReplay() public {
        token.mint(PAYER, 50);
        vm.prank(PAYER);
        token.approve(address(router), 50);
        PinCheckRouter.Payout[] memory payouts = _two();

        vm.prank(PAYER);
        bytes32 batchId = router.pay(payouts);

        require(batchId == router.preview(PAYER, payouts), "preview differs from pay");
        require(router.settled(batchId), "batch was not settled");
        require(token.balanceOf(PAYER) == 0, "payer balance");
        require(token.balanceOf(RECIPIENT) == 20, "first recipient");
        require(token.balanceOf(SECOND) == 30, "second recipient");
        require(token.allowance(PAYER, address(router)) == 0, "allowance left");

        vm.prank(PAYER);
        vm.expectRevert(abi.encodeWithSelector(PinCheckRouter.AlreadySettled.selector, batchId));
        router.pay(payouts);
        require(token.balanceOf(RECIPIENT) == 20 && token.balanceOf(SECOND) == 30, "replay moved tokens");
    }

    function testDirectTransferBypassesABrokenPinAndRouterDoesNot() public {
        pin.proxyCodehash = bytes32(uint256(1));
        checker.setPin(address(token), pin);
        token.mint(address(this), 10);
        token.approve(address(router), 10);

        AtomicBatcher batcher = new AtomicBatcher();
        token.mint(address(batcher), 7);
        AtomicBatcher.Call[] memory calls = new AtomicBatcher.Call[](1);
        calls[0] = AtomicBatcher.Call(address(token), abi.encodeCall(token.transfer, (RECIPIENT, 7)));
        batcher.execute(calls);
        require(token.balanceOf(RECIPIENT) == 7, "v1 transfer skipped the pin");

        PinCheckRouter.Payout[] memory payouts = new PinCheckRouter.Payout[](1);
        payouts[0] = PinCheckRouter.Payout(SECOND, 4);
        vm.expectRevert(
            abi.encodeWithSelector(
                PinCheck.ProxyCodehashMismatch.selector, address(token), bytes32(uint256(1)), address(token).codehash
            )
        );
        router.pay(payouts);
        require(token.balanceOf(address(this)) == 10, "router moved tokens without a matching pin");
        require(token.balanceOf(SECOND) == 0, "recipient was paid without a matching pin");
        require(!router.settled(router.preview(address(this), payouts)), "failed check consumed the batch");

        pin.proxyCodehash = address(token).codehash;
        checker.setPin(address(token), pin);
        router.pay(payouts);
        require(token.balanceOf(SECOND) == 4, "retry after the pin was restored did not pay");
    }

    function testSamePayoutsSettleAgainNextWeek() public {
        token.mint(PAYER, 40);
        vm.prank(PAYER);
        token.approve(address(router), 40);
        PinCheckRouter.Payout[] memory payouts = new PinCheckRouter.Payout[](1);
        payouts[0] = PinCheckRouter.Payout(RECIPIENT, 20);

        vm.prank(PAYER);
        bytes32 first = router.pay(payouts);
        vm.warp(TS + WEEK);
        vm.prank(PAYER);
        bytes32 second = router.pay(payouts);
        require(first != second, "week did not change the batch id");
        require(token.balanceOf(RECIPIENT) == 40, "next week did not pay");
    }

    function testRejectsEmptyDuplicateZeroAndUnsafeRecipients() public {
        PinCheckRouter.Payout[] memory empty = new PinCheckRouter.Payout[](0);
        vm.expectRevert(abi.encodeWithSelector(PinCheckRouter.EmptyBatch.selector));
        router.pay(empty);

        PinCheckRouter.Payout[] memory zero = new PinCheckRouter.Payout[](1);
        zero[0] = PinCheckRouter.Payout(RECIPIENT, 0);
        vm.expectRevert(abi.encodeWithSelector(PinCheckRouter.ZeroAmount.selector, uint256(0)));
        router.pay(zero);

        PinCheckRouter.Payout[] memory dup = new PinCheckRouter.Payout[](2);
        dup[0] = PinCheckRouter.Payout(RECIPIENT, 1);
        dup[1] = PinCheckRouter.Payout(RECIPIENT, 1);
        vm.expectRevert(abi.encodeWithSelector(PinCheckRouter.DuplicateRecipient.selector, RECIPIENT));
        router.pay(dup);

        address[5] memory bad = [address(0), address(this), address(router), address(token), address(checker)];
        for (uint256 i; i < bad.length; ++i) {
            PinCheckRouter.Payout[] memory payouts = new PinCheckRouter.Payout[](1);
            payouts[0] = PinCheckRouter.Payout(bad[i], 1);
            vm.expectRevert(abi.encodeWithSelector(PinCheckRouter.BadRecipient.selector, uint256(0), bad[i]));
            router.pay(payouts);
        }
    }

    function testRejectsOversizedBatchAndMissingAllowance() public {
        PinCheckRouter.Payout[] memory payouts = new PinCheckRouter.Payout[](65);
        for (uint256 i; i < payouts.length; ++i) {
            payouts[i] = PinCheckRouter.Payout(address(uint160(0x1000 + i)), 1);
        }
        vm.expectRevert(abi.encodeWithSelector(PinCheckRouter.BatchTooLarge.selector, uint256(65), uint256(64)));
        router.pay(payouts);

        PinCheckRouter.Payout[] memory one = new PinCheckRouter.Payout[](1);
        one[0] = PinCheckRouter.Payout(RECIPIENT, 5);
        token.mint(address(this), 5);
        vm.expectRevert(abi.encodeWithSignature("Error(string)", "allowance"));
        router.pay(one);
        require(token.balanceOf(RECIPIENT) == 0, "failed pull paid the recipient");
        require(!router.settled(router.preview(address(this), one)), "failed pull consumed the batch");
    }

    function testFalseReturnDoesNotSettle() public {
        FalseToken fake = new FalseToken(address(impl), address(0xA11CE));
        PinCheck.Pin memory fakePin = pin;
        fakePin.proxyCodehash = address(fake).codehash;
        checker.setPin(address(fake), fakePin);
        PinCheckRouter fakeRouter = new PinCheckRouter(checker, address(fake));
        PinCheckRouter.Payout[] memory payouts = new PinCheckRouter.Payout[](1);
        payouts[0] = PinCheckRouter.Payout(RECIPIENT, 1);
        vm.expectRevert(abi.encodeWithSelector(PinCheckRouter.TransferFailed.selector, uint256(0), RECIPIENT));
        fakeRouter.pay(payouts);
        require(!fakeRouter.settled(fakeRouter.preview(address(this), payouts)), "false transfer settled");
    }

    function testReentrantPullReverts() public {
        ReentrantToken fake = new ReentrantToken(address(impl), address(0xA11CE));
        PinCheck.Pin memory fakePin = pin;
        fakePin.proxyCodehash = address(fake).codehash;
        checker.setPin(address(fake), fakePin);
        PinCheckRouter fakeRouter = new PinCheckRouter(checker, address(fake));
        fake.setRouter(fakeRouter);
        PinCheckRouter.Payout[] memory payouts = new PinCheckRouter.Payout[](1);
        payouts[0] = PinCheckRouter.Payout(RECIPIENT, 1);
        vm.expectRevert(abi.encodeWithSelector(PinCheckRouter.Reentrancy.selector));
        fakeRouter.pay(payouts);
        require(!fakeRouter.settled(fakeRouter.preview(address(this), payouts)), "reentrant pay settled");
    }

    function testBatchIdEncodingMatchesOffChainVector() public pure {
        PinCheckRouter.Payout[] memory payouts = new PinCheckRouter.Payout[](1);
        payouts[0] = PinCheckRouter.Payout(address(0x4000000000000000000000000000000000000004), 10_000);
        bytes32 id = keccak256(
            abi.encode(
                uint256(42220),
                address(0x1000000000000000000000000000000000000001),
                address(0xcebA9300f2b948710d2653dD7B07f33A8B32118C),
                uint256(2810),
                payouts
            )
        );
        require(id == 0xac9c37c0449a94b69103e519a59a374c8a2fe8db4084f70e90d03e4480f5fac6, "batch id vector");
    }

    function testImmutableDeclarationOrder() public view {
        bytes memory code = address(router).code;
        require(wordAt(code, 170) == bytes32(uint256(uint160(address(checker)))), "lower immutable is not the checker");
        require(wordAt(code, 283) == bytes32(uint256(uint160(address(token)))), "higher immutable is not the token");
    }

    function wordAt(bytes memory code, uint256 start) private pure returns (bytes32 word) {
        require(code.length >= start + 32, "code is shorter than the immutable offset");
        assembly {
            word := mload(add(add(code, 32), start))
        }
    }

    function testConstructorRejectsEmptyCode() public {
        vm.expectRevert(abi.encodeWithSelector(PinCheckRouter.InvalidChecker.selector));
        new PinCheckRouter(PinCheck(address(0x1234)), address(token));
        vm.expectRevert(abi.encodeWithSelector(PinCheckRouter.InvalidToken.selector));
        new PinCheckRouter(checker, address(0x1234));
    }

    function testFuzzPayOncePerWeek(uint96 amount, address recipient) public {
        vm.assume(amount > 0);
        vm.assume(
            recipient != address(0) && recipient != PAYER && recipient != address(router) && recipient != address(token)
                && recipient != address(checker) && recipient.code.length == 0
        );
        uint256 week = block.timestamp / WEEK;
        vm.warp((week + 1) * WEEK);
        token.mint(PAYER, amount);
        vm.prank(PAYER);
        token.approve(address(router), amount);
        PinCheckRouter.Payout[] memory payouts = new PinCheckRouter.Payout[](1);
        payouts[0] = PinCheckRouter.Payout(recipient, amount);
        vm.prank(PAYER);
        bytes32 batchId = router.pay(payouts);
        require(token.balanceOf(recipient) == amount, "fuzz recipient");
        require(router.settled(batchId), "fuzz settled");
        vm.prank(PAYER);
        vm.expectRevert(abi.encodeWithSelector(PinCheckRouter.AlreadySettled.selector, batchId));
        router.pay(payouts);
    }

    function _two() private pure returns (PinCheckRouter.Payout[] memory payouts) {
        payouts = new PinCheckRouter.Payout[](2);
        payouts[0] = PinCheckRouter.Payout(RECIPIENT, 20);
        payouts[1] = PinCheckRouter.Payout(SECOND, 30);
    }
}
