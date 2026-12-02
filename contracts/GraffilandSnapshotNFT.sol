// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ERC721} from "@openzeppelin/contracts/token/ERC721/ERC721.sol";
import {ERC721Enumerable} from "@openzeppelin/contracts/token/ERC721/extensions/ERC721Enumerable.sol";
import {ERC721URIStorage} from "@openzeppelin/contracts/token/ERC721/extensions/ERC721URIStorage.sol";
import {ERC721Royalty} from "@openzeppelin/contracts/token/ERC721/extensions/ERC721Royalty.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";

/**
 * @title GraffilandSnapshotNFT
 * @notice Dedicated ERC-721 collection for SPRAY.LAND Camera Snapshots on Robinhood Chain.
 *         Separate collection from 3D Artworks (GraffilandNFT) and Virtual Land Deeds (GraffilandLandDeed),
 *         carrying the exact same ERC-2981 royalty percentages:
 *         5% Platform + 3% Land Steward + 2% Human Contributors (10% total via GraffilandRoyaltyRouter,
 *         or 5% default platform fee when no router is set).
 *         Supports gas-sponsored auto-minting up to `maxAutoMintsPerAccount` (default 10) per account.
 */
contract GraffilandSnapshotNFT is ERC721, ERC721Enumerable, ERC721URIStorage, ERC721Royalty, Ownable {
    uint96 public constant RESALE_FEE_BPS = 500; // 5.00% Platform base fee
    uint96 public constant AGENT_STEWARD_FEE_BPS = 300; // 3.00% Land Steward fee
    uint96 public constant HUMAN_CONTRIBUTOR_FEE_BPS = 200; // 2.00% Human Contributor pool
    uint96 public constant TOTAL_TX_FEE_BPS = 1000; // 10.00% Combined split via GraffilandRoyaltyRouter

    uint256 private _nextTokenId = 1;
    uint256 public maxAutoMintsPerAccount = 10;
    address public relayer;
    address public defaultRoyaltyReceiver;
    address public royaltyRouter;
    string private _contractMetadataURI = "https://api.spray.land/api/contract/snapshots.json";

    struct SnapshotRecord {
        bytes32 landParcelId;
        bytes32 sculptureIdHash;
        address creator;
        int32 latE6;
        int32 lngE6;
        uint64 capturedAt;
    }

    mapping(uint256 => SnapshotRecord) public snapshotRecords;
    mapping(address => uint256) public autoMintCount;

    event SnapshotMinted(
        uint256 indexed tokenId,
        address indexed recipient,
        bytes32 indexed landParcelId,
        bytes32 sculptureIdHash,
        string tokenURI,
        int32 latE6,
        int32 lngE6
    );
    event RoyaltyRouterUpdated(address indexed previousRouter, address indexed newRouter);
    event RelayerUpdated(address indexed previousRelayer, address indexed newRelayer);
    event RoyaltyReceiverUpdated(address indexed previousReceiver, address indexed newReceiver);
    event MaxAutoMintsUpdated(uint256 previousMax, uint256 newMax);
    event ContractURIUpdated();

    modifier onlyRelayerOrOwner() {
        require(msg.sender == relayer || msg.sender == owner(), "GraffilandSnapshotNFT: unauthorized minter");
        _;
    }

    constructor(
        address initialOwner,
        address initialRelayer,
        address royaltyReceiver
    ) ERC721("SPRAY.LAND Camera Snapshots", "SSNAP") Ownable(initialOwner) {
        require(royaltyReceiver != address(0), "GraffilandSnapshotNFT: zero royalty receiver");
        relayer = initialRelayer == address(0) ? initialOwner : initialRelayer;
        defaultRoyaltyReceiver = royaltyReceiver;
        _setDefaultRoyalty(royaltyReceiver, RESALE_FEE_BPS);
    }

    function setRelayer(address newRelayer) external onlyOwner {
        require(newRelayer != address(0), "GraffilandSnapshotNFT: zero relayer");
        emit RelayerUpdated(relayer, newRelayer);
        relayer = newRelayer;
    }

    function setDefaultRoyaltyReceiver(address newReceiver) external onlyOwner {
        require(newReceiver != address(0), "GraffilandSnapshotNFT: zero receiver");
        emit RoyaltyReceiverUpdated(defaultRoyaltyReceiver, newReceiver);
        defaultRoyaltyReceiver = newReceiver;
        _setDefaultRoyalty(newReceiver, RESALE_FEE_BPS);
    }

    function setRoyaltyRouter(address newRouter) external onlyOwner {
        emit RoyaltyRouterUpdated(royaltyRouter, newRouter);
        royaltyRouter = newRouter;
    }

    function setMaxAutoMintsPerAccount(uint256 newMax) external onlyOwner {
        require(newMax > 0, "GraffilandSnapshotNFT: zero max auto mints");
        emit MaxAutoMintsUpdated(maxAutoMintsPerAccount, newMax);
        maxAutoMintsPerAccount = newMax;
    }

    function contractURI() external view returns (string memory) {
        return _contractMetadataURI;
    }

    function setContractURI(string calldata newContractURI) external onlyOwner {
        _contractMetadataURI = newContractURI;
        emit ContractURIUpdated();
    }

    /**
     * @notice Gas-sponsored auto-mint called by platform relayer for an opted-in creator's
     *         camera snapshot, capped at `maxAutoMintsPerAccount` (10 by default) per wallet.
     */
    function mintSnapshot(
        address recipient,
        string calldata metadataURI,
        bytes32 landParcelId,
        bytes32 sculptureIdHash,
        int32 latE6,
        int32 lngE6
    ) external onlyRelayerOrOwner returns (uint256 tokenId) {
        require(recipient != address(0), "GraffilandSnapshotNFT: zero recipient");
        require(bytes(metadataURI).length > 0, "GraffilandSnapshotNFT: empty URI");
        require(
            autoMintCount[recipient] < maxAutoMintsPerAccount,
            "GraffilandSnapshotNFT: auto-mint quota reached"
        );

        autoMintCount[recipient] += 1;
        tokenId = _nextTokenId++;
        _safeMint(recipient, tokenId);
        _setTokenURI(tokenId, metadataURI);

        if (royaltyRouter != address(0)) {
            _setTokenRoyalty(tokenId, royaltyRouter, TOTAL_TX_FEE_BPS);
        } else {
            _setTokenRoyalty(tokenId, defaultRoyaltyReceiver, RESALE_FEE_BPS);
        }

        snapshotRecords[tokenId] = SnapshotRecord({
            landParcelId: landParcelId,
            sculptureIdHash: sculptureIdHash,
            creator: recipient,
            latE6: latE6,
            lngE6: lngE6,
            capturedAt: uint64(block.timestamp)
        });

        emit SnapshotMinted(
            tokenId,
            recipient,
            landParcelId,
            sculptureIdHash,
            metadataURI,
            latE6,
            lngE6
        );
    }

    function remainingAutoMints(address account) external view returns (uint256) {
        uint256 used = autoMintCount[account];
        if (used >= maxAutoMintsPerAccount) return 0;
        return maxAutoMintsPerAccount - used;
    }

    function tokensOfOwner(address ownerAddr) external view returns (uint256[] memory tokenIds) {
        uint256 count = balanceOf(ownerAddr);
        tokenIds = new uint256[](count);
        for (uint256 i = 0; i < count; i++) {
            tokenIds[i] = tokenOfOwnerByIndex(ownerAddr, i);
        }
    }

    function _update(address to, uint256 tokenId, address auth)
        internal
        override(ERC721, ERC721Enumerable)
        returns (address)
    {
        return super._update(to, tokenId, auth);
    }

    function _increaseBalance(address account, uint128 value)
        internal
        override(ERC721, ERC721Enumerable)
    {
        super._increaseBalance(account, value);
    }

    function tokenURI(uint256 tokenId)
        public
        view
        override(ERC721, ERC721URIStorage)
        returns (string memory)
    {
        return super.tokenURI(tokenId);
    }

    function supportsInterface(bytes4 interfaceId)
        public
        view
        override(ERC721, ERC721Enumerable, ERC721URIStorage, ERC721Royalty)
        returns (bool)
    {
        return super.supportsInterface(interfaceId);
    }
}
