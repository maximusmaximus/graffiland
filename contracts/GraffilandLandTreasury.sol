// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

/**
 * @title GraffilandLandTreasury
 * @notice Per-Land DAO Treasury Vault for SPRAY.LAND on Robinhood Chain.
 *         Enforces full delegation upon Land DAO activation:
 *         - Supported quorum presets: 3-of-5, 5-of-9, 6-of-11
 *         - Original Landholder becomes an ordinary DAO member (no backdoor owner spend)
 *         - Holds native Robinhood Chain gas tokens and ERC-20 tokens per bytes32 parcelId
 *         - Spending and member rotation require EIP-712 quorum signatures from distinct DAO members
 *         - Pull-payment fallback protects settlements if a recipient contract rejects native transfers
 */
contract GraffilandLandTreasury is Ownable, ReentrancyGuard, EIP712 {
    using SafeERC20 for IERC20;

    bytes32 public constant SPEND_PROPOSAL_TYPEHASH =
        keccak256(
            "SpendProposal(bytes32 parcelId,bytes32 proposalId,address token,address recipient,uint256 amount,uint256 deadline,uint256 nonce)"
        );

    bytes32 public constant UPDATE_MEMBERS_TYPEHASH =
        keccak256(
            "UpdateMembersProposal(bytes32 parcelId,bytes32 proposalId,bytes32 membersHash,uint8 threshold,uint256 deadline,uint256 nonce)"
        );

    address public relayer;

    struct LandDao {
        bool active;
        uint8 threshold;
        uint8 memberCap;
        uint256 spendNonce;
        address[] members;
    }

    mapping(bytes32 => LandDao) private _daos;
    mapping(bytes32 => mapping(address => bool)) private _isMember;
    mapping(bytes32 => uint256) private _nativeBalances;
    mapping(bytes32 => mapping(address => uint256)) private _erc20Balances;
    mapping(bytes32 => mapping(bytes32 => bool)) public executedProposals;
    mapping(address => uint256) public pendingNativeWithdrawals;

    event RelayerUpdated(address indexed previousRelayer, address indexed newRelayer);
    event LandDaoActivated(
        bytes32 indexed parcelId,
        uint8 threshold,
        uint8 memberCap,
        address[] members
    );
    event LandDaoMembersUpdated(
        bytes32 indexed parcelId,
        bytes32 indexed proposalId,
        uint8 threshold,
        uint8 memberCap,
        address[] members
    );
    event NativeDeposited(bytes32 indexed parcelId, address indexed depositor, uint256 amount);
    event ERC20Deposited(
        bytes32 indexed parcelId,
        address indexed token,
        address indexed depositor,
        uint256 amount
    );
    event SpendExecuted(
        bytes32 indexed parcelId,
        bytes32 indexed proposalId,
        address indexed token,
        address recipient,
        uint256 amount,
        uint256 nonce,
        bool queuedForPull
    );
    event PendingNativeWithdrawn(address indexed beneficiary, uint256 amount);

    modifier onlyRelayerOrOwner() {
        require(msg.sender == relayer || msg.sender == owner(), "LandTreasury: unauthorized");
        _;
    }

    constructor(
        address initialOwner,
        address initialRelayer
    ) Ownable(initialOwner) EIP712("SPRAY.LAND DAO Treasury", "1") {
        relayer = initialRelayer == address(0) ? initialOwner : initialRelayer;
    }

    function setRelayer(address newRelayer) external onlyOwner {
        require(newRelayer != address(0), "LandTreasury: zero relayer");
        emit RelayerUpdated(relayer, newRelayer);
        relayer = newRelayer;
    }

    function isValidPreset(uint256 memberCount, uint8 threshold) public pure returns (bool) {
        return
            (memberCount == 5 && threshold == 3) ||
            (memberCount == 9 && threshold == 5) ||
            (memberCount == 11 && threshold == 6);
    }

    /**
     * @notice Activates a Land DAO vault once off-chain chat membership and owner delegation are verified.
     *         Cannot be re-invoked for an already active Land — subsequent changes require DAO quorum.
     */
    function activateLandDao(
        bytes32 parcelId,
        address[] calldata members,
        uint8 threshold
    ) external onlyRelayerOrOwner {
        require(parcelId != bytes32(0), "LandTreasury: zero parcelId");
        LandDao storage dao = _daos[parcelId];
        require(!dao.active, "LandTreasury: DAO already active");
        require(isValidPreset(members.length, threshold), "LandTreasury: invalid quorum preset");

        dao.active = true;
        dao.threshold = threshold;
        dao.memberCap = uint8(members.length);
        dao.spendNonce = 0;

        for (uint256 i = 0; i < members.length; i++) {
            address member = members[i];
            require(member != address(0), "LandTreasury: zero member");
            require(!_isMember[parcelId][member], "LandTreasury: duplicate member");
            _isMember[parcelId][member] = true;
            dao.members.push(member);
        }

        emit LandDaoActivated(parcelId, threshold, uint8(members.length), members);
    }

    /**
     * @notice Deposit native Robinhood Chain gas tokens into a Land's treasury vault.
     *         Deposits are permitted before or after DAO activation so land revenue can accrue seamlessly.
     */
    function depositNative(bytes32 parcelId) external payable {
        require(parcelId != bytes32(0), "LandTreasury: zero parcelId");
        require(msg.value > 0, "LandTreasury: zero deposit");
        _nativeBalances[parcelId] += msg.value;
        emit NativeDeposited(parcelId, msg.sender, msg.value);
    }

    /**
     * @notice Deposit ERC-20 tokens into a Land's treasury vault.
     */
    function depositERC20(
        bytes32 parcelId,
        address token,
        uint256 amount
    ) external nonReentrant {
        require(parcelId != bytes32(0), "LandTreasury: zero parcelId");
        require(token != address(0), "LandTreasury: zero token");
        require(amount > 0, "LandTreasury: zero deposit");

        uint256 beforeBal = IERC20(token).balanceOf(address(this));
        IERC20(token).safeTransferFrom(msg.sender, address(this), amount);
        uint256 received = IERC20(token).balanceOf(address(this)) - beforeBal;
        require(received > 0, "LandTreasury: empty transfer");

        _erc20Balances[parcelId][token] += received;
        emit ERC20Deposited(parcelId, token, msg.sender, received);
    }

    /**
     * @notice Executes a DAO-approved treasury disbursement verified by distinct member EIP-712 signatures.
     *         Signers MUST be provided in strictly ascending address order to guarantee uniqueness.
     *         token == address(0) disburses native gas token; non-zero token disburses ERC-20.
     */
    function executeSpend(
        bytes32 parcelId,
        bytes32 proposalId,
        address token,
        address recipient,
        uint256 amount,
        uint256 deadline,
        bytes[] calldata signatures
    ) external nonReentrant {
        LandDao storage dao = _daos[parcelId];
        require(dao.active, "LandTreasury: DAO not active");
        require(proposalId != bytes32(0), "LandTreasury: zero proposalId");
        require(!executedProposals[parcelId][proposalId], "LandTreasury: proposal executed");
        require(block.timestamp <= deadline, "LandTreasury: proposal expired");
        require(recipient != address(0), "LandTreasury: zero recipient");
        require(amount > 0, "LandTreasury: zero amount");

        uint256 currentNonce = dao.spendNonce;
        bytes32 digest = hashSpendProposal(
            parcelId,
            proposalId,
            token,
            recipient,
            amount,
            deadline,
            currentNonce
        );
        _verifyQuorumSignatures(parcelId, dao.threshold, digest, signatures);

        executedProposals[parcelId][proposalId] = true;
        dao.spendNonce = currentNonce + 1;

        bool queuedForPull = false;
        if (token == address(0)) {
            require(_nativeBalances[parcelId] >= amount, "LandTreasury: insufficient native");
            _nativeBalances[parcelId] -= amount;
            (bool ok, ) = payable(recipient).call{value: amount}("");
            if (!ok) {
                pendingNativeWithdrawals[recipient] += amount;
                queuedForPull = true;
            }
        } else {
            require(_erc20Balances[parcelId][token] >= amount, "LandTreasury: insufficient ERC20");
            _erc20Balances[parcelId][token] -= amount;
            IERC20(token).safeTransfer(recipient, amount);
        }

        emit SpendExecuted(
            parcelId,
            proposalId,
            token,
            recipient,
            amount,
            currentNonce,
            queuedForPull
        );
    }

    /**
     * @notice Updates DAO membership and threshold strictly via existing DAO quorum signatures.
     */
    function updateMembers(
        bytes32 parcelId,
        bytes32 proposalId,
        address[] calldata newMembers,
        uint8 newThreshold,
        uint256 deadline,
        bytes[] calldata signatures
    ) external nonReentrant {
        LandDao storage dao = _daos[parcelId];
        require(dao.active, "LandTreasury: DAO not active");
        require(proposalId != bytes32(0), "LandTreasury: zero proposalId");
        require(!executedProposals[parcelId][proposalId], "LandTreasury: proposal executed");
        require(block.timestamp <= deadline, "LandTreasury: proposal expired");
        require(isValidPreset(newMembers.length, newThreshold), "LandTreasury: invalid quorum preset");

        uint256 currentNonce = dao.spendNonce;
        bytes32 membersHash = keccak256(abi.encode(newMembers));
        bytes32 digest = _hashTypedDataV4(
            keccak256(
                abi.encode(
                    UPDATE_MEMBERS_TYPEHASH,
                    parcelId,
                    proposalId,
                    membersHash,
                    newThreshold,
                    deadline,
                    currentNonce
                )
            )
        );
        _verifyQuorumSignatures(parcelId, dao.threshold, digest, signatures);

        executedProposals[parcelId][proposalId] = true;
        dao.spendNonce = currentNonce + 1;

        for (uint256 i = 0; i < dao.members.length; i++) {
            _isMember[parcelId][dao.members[i]] = false;
        }
        delete dao.members;

        dao.threshold = newThreshold;
        dao.memberCap = uint8(newMembers.length);
        for (uint256 i = 0; i < newMembers.length; i++) {
            address member = newMembers[i];
            require(member != address(0), "LandTreasury: zero member");
            require(!_isMember[parcelId][member], "LandTreasury: duplicate member");
            _isMember[parcelId][member] = true;
            dao.members.push(member);
        }

        emit LandDaoMembersUpdated(
            parcelId,
            proposalId,
            newThreshold,
            uint8(newMembers.length),
            newMembers
        );
    }

    /**
     * @notice Pull-payment fallback withdrawal for recipients whose native receive() failed.
     */
    function withdrawPendingNative() external nonReentrant {
        uint256 amount = pendingNativeWithdrawals[msg.sender];
        require(amount > 0, "LandTreasury: nothing pending");
        pendingNativeWithdrawals[msg.sender] = 0;
        (bool ok, ) = payable(msg.sender).call{value: amount}("");
        require(ok, "LandTreasury: withdraw failed");
        emit PendingNativeWithdrawn(msg.sender, amount);
    }

    function hashSpendProposal(
        bytes32 parcelId,
        bytes32 proposalId,
        address token,
        address recipient,
        uint256 amount,
        uint256 deadline,
        uint256 nonce
    ) public view returns (bytes32) {
        return
            _hashTypedDataV4(
                keccak256(
                    abi.encode(
                        SPEND_PROPOSAL_TYPEHASH,
                        parcelId,
                        proposalId,
                        token,
                        recipient,
                        amount,
                        deadline,
                        nonce
                    )
                )
            );
    }

    function domainSeparator() external view returns (bytes32) {
        return _domainSeparatorV4();
    }

    function getDaoConfig(
        bytes32 parcelId
    )
        external
        view
        returns (bool active, uint8 threshold, uint8 memberCap, uint256 spendNonce, uint256 memberCount)
    {
        LandDao storage dao = _daos[parcelId];
        return (dao.active, dao.threshold, dao.memberCap, dao.spendNonce, dao.members.length);
    }

    function getDaoMembers(bytes32 parcelId) external view returns (address[] memory) {
        return _daos[parcelId].members;
    }

    function isDaoMember(bytes32 parcelId, address account) external view returns (bool) {
        return _isMember[parcelId][account];
    }

    function getNativeBalance(bytes32 parcelId) external view returns (uint256) {
        return _nativeBalances[parcelId];
    }

    function getERC20Balance(bytes32 parcelId, address token) external view returns (uint256) {
        return _erc20Balances[parcelId][token];
    }

    function _verifyQuorumSignatures(
        bytes32 parcelId,
        uint8 threshold,
        bytes32 digest,
        bytes[] calldata signatures
    ) internal view {
        require(signatures.length >= threshold, "LandTreasury: quorum not met");
        address lastSigner = address(0);
        for (uint256 i = 0; i < signatures.length; i++) {
            address signer = ECDSA.recover(digest, signatures[i]);
            require(signer > lastSigner, "LandTreasury: unsorted or duplicate signer");
            require(_isMember[parcelId][signer], "LandTreasury: signer not DAO member");
            lastSigner = signer;
        }
    }
}
