// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {PinCheck} from "../src/PinCheck.sol";

/// @notice Deploys a checker in local simulation for constructor and gas checks.
contract DeployPinCheck {
    function run(address owner) external returns (PinCheck) {
        return new PinCheck(owner);
    }
}
