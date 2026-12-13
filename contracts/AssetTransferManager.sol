// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

interface IERC20Minimal {
    function transfer(address to, uint256 amount) external returns (bool);
}

/**
 * @title AssetTransferManager
 * @notice Controlled execution of SUPPORTED blockchain-native asset transfers
 *         (native ETH and ERC-20 held in escrow by this contract), plus a
 *         record of NFT transfers executed by their holder.
 *         It must never be used for assets that require an external legal
 *         transfer (property, bank accounts, securities, vehicles).
 * @dev    Authorisation (executor, governance vote, step-up) is enforced
 *         off-chain by the DecentraWill backend; on-chain the platform signer
 *         is the only caller. Every transfer case executes at most once
 *         (replay protection), keyed by an opaque hash of the case id.
 */
contract AssetTransferManager {
    enum TransferState { SUBMITTED, EXECUTED, CANCELLED }

    struct TransferRecord {
        address token; // address(0) for native ETH
        address from;
        address to;
        uint256 amount;
        TransferState state;
        uint256 timestamp;
    }

    address public owner;
    bool private locked;
    mapping(bytes32 => TransferRecord) public transfers;
    /// Replay protection: a transfer case executes at most once.
    mapping(bytes32 => bool) public executedCases;

    event TransferExecuted(bytes32 indexed transferCaseHash, address indexed token, address indexed to, uint256 amount);
    event NativeEthTransferExecuted(bytes32 indexed transferCaseHash, address indexed to, uint256 amount);
    event TransferRecorded(bytes32 indexed transferCaseHash, address indexed token, address from, address indexed to, uint256 amount);
    event OwnershipTransferred(address indexed previousOwner, address indexed newOwner);

    modifier onlyOwner() {
        require(msg.sender == owner, "Unauthorized");
        _;
    }

    modifier once(bytes32 transferCaseHash) {
        require(!executedCases[transferCaseHash], "Transfer already executed");
        executedCases[transferCaseHash] = true;
        _;
    }

    modifier nonReentrant() {
        require(!locked, "Reentrant call");
        locked = true;
        _;
        locked = false;
    }

    constructor() {
        owner = msg.sender;
    }

    receive() external payable {}

    function transferOwnership(address newOwner) external onlyOwner {
        require(newOwner != address(0), "Invalid address");
        emit OwnershipTransferred(owner, newOwner);
        owner = newOwner;
    }

    function executeNativeTransfer(bytes32 transferCaseHash, address payable to, uint256 amount)
        external
        onlyOwner
        once(transferCaseHash)
        nonReentrant
    {
        require(to != address(0) && amount > 0, "Invalid transfer");
        require(address(this).balance >= amount, "Insufficient contract balance");
        // Effects before interaction.
        transfers[transferCaseHash] = TransferRecord(address(0), address(this), to, amount, TransferState.EXECUTED, block.timestamp);
        (bool success, ) = to.call{value: amount}("");
        require(success, "ETH transfer failed");
        emit NativeEthTransferExecuted(transferCaseHash, to, amount);
    }

    function executeTokenTransfer(bytes32 transferCaseHash, address token, address to, uint256 amount)
        external
        onlyOwner
        once(transferCaseHash)
        nonReentrant
    {
        require(token != address(0) && to != address(0) && amount > 0, "Invalid transfer");
        transfers[transferCaseHash] = TransferRecord(token, address(this), to, amount, TransferState.EXECUTED, block.timestamp);
        // Tolerates tokens that return nothing as well as those returning a bool.
        (bool success, bytes memory data) = token.call(abi.encodeWithSelector(IERC20Minimal.transfer.selector, to, amount));
        require(success && (data.length == 0 || abi.decode(data, (bool))), "Token transfer failed");
        emit TransferExecuted(transferCaseHash, token, to, amount);
    }

    /// @notice Records an authorised NFT (ERC-721/1155) transfer performed by the holder wallet.
    function recordTransferExecution(bytes32 transferCaseHash, address token, address from, address to, uint256 amount)
        external
        onlyOwner
        once(transferCaseHash)
    {
        require(to != address(0), "Invalid recipient");
        transfers[transferCaseHash] = TransferRecord(token, from, to, amount, TransferState.EXECUTED, block.timestamp);
        emit TransferRecorded(transferCaseHash, token, from, to, amount);
    }

    function isExecuted(bytes32 transferCaseHash) external view returns (bool) {
        return executedCases[transferCaseHash];
    }
}
