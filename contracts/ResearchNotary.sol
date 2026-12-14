// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {MerkleProof} from "@openzeppelin/contracts/utils/cryptography/MerkleProof.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";

/// @title ResearchNotary
/// @notice Proves that a research document (paper, report, invention disclosure,
///         dataset or trained model) existed at a given time and has not changed.
///         Only the document's cryptographic hash (e.g. SHA-256) is stored on-chain,
///         never the document itself.
/// @dev Core functions: registerDocument, verifyDocument, getTimestamp, getOwner.
///      Extensions: version lineage, commit-reveal registration (front-running
///      protection), Merkle-root batch registration for multi-file projects,
///      ML model provenance (weights + dataset + config + code commit) and
///      EIP-712 co-author signatures. Uses OpenZeppelin Contracts v5.
contract ResearchNotary is EIP712 {
    // ------------------------------------------------------------------
    // Data
    // ------------------------------------------------------------------

    enum Kind { Single, Batch, Model }

    struct Document {
        address owner;            // who registered the hash
        uint64 timestamp;         // block time of registration (or of commit)
        uint64 blockNumber;       // block of registration (or of commit)
        bytes32 previousVersion;  // hash of the earlier version, 0 if none
        Kind kind;                // single file or Merkle root of many files
        uint32 fileCount;         // number of files (1 for Single)
        string title;             // short human-readable label
    }

    struct ModelProvenance {
        bytes32 datasetHash;      // SHA-256 of the training dataset (or its Merkle root)
        bytes32 configHash;       // SHA-256 of the training config / hyper-parameters file
        bytes20 codeCommit;       // git commit id of the training code (40 hex chars)
        string metrics;           // reported results, e.g. "acc=0.94, f1=0.92"
    }

    struct Commitment {
        address committer;
        uint64 timestamp;
        uint64 blockNumber;
    }

    /// @dev document hash => record. owner == address(0) means "not registered".
    mapping(bytes32 => Document) private documents;

    /// @dev owner => list of document hashes they registered
    mapping(address => bytes32[]) private ownerDocuments;

    /// @dev commitment hash => commitment info (commit-reveal scheme)
    mapping(bytes32 => Commitment) private commitments;

    /// @dev hash of a document => hash of its newer version (0 if latest)
    mapping(bytes32 => bytes32) private nextVersion;

    /// @dev model hash => provenance record
    mapping(bytes32 => ModelProvenance) private models;

    /// @dev document hash => co-authors who signed it (EIP-712)
    mapping(bytes32 => address[]) private coAuthors;
    mapping(bytes32 => mapping(address => bool)) public isCoAuthor;

    bytes32 public constant COAUTHOR_TYPEHASH = keccak256("CoAuthorship(bytes32 docHash,address owner)");

    uint256 public totalDocuments;

    /// @notice A reveal must happen at least this many blocks after the commit.
    uint256 public constant MIN_REVEAL_DELAY = 1;

    // ------------------------------------------------------------------
    // Events
    // ------------------------------------------------------------------

    event DocumentRegistered(
        bytes32 indexed docHash,
        address indexed owner,
        uint256 timestamp,
        string title
    );
    event NewVersionRegistered(
        bytes32 indexed docHash,
        bytes32 indexed previousVersion,
        address indexed owner
    );
    event DocumentCommitted(bytes32 indexed commitment, address indexed committer, uint256 timestamp);
    event ModelRegistered(bytes32 indexed modelHash, bytes32 indexed datasetHash, bytes20 codeCommit, address indexed owner);
    event CoAuthorAdded(bytes32 indexed docHash, address indexed coAuthor);
    event BatchRegistered(bytes32 indexed merkleRoot, address indexed owner, uint256 fileCount, string title);

    // ------------------------------------------------------------------
    // Errors
    // ------------------------------------------------------------------

    error EmptyHash();
    error AlreadyRegistered(bytes32 docHash, address owner, uint256 timestamp);
    error NotRegistered(bytes32 docHash);
    error NotOwner(bytes32 docHash);
    error AlreadyHasNewerVersion(bytes32 docHash);
    error CommitmentExists();
    error UnknownCommitment();
    error RevealTooEarly();
    error InvalidFileCount();
    error InvalidSignature();
    error AlreadyCoAuthor(address coAuthor);

    constructor() EIP712("ResearchNotary", "1") {}

    // ------------------------------------------------------------------
    // Core functions
    // ------------------------------------------------------------------

    /// @notice Register the hash of a document. Rejects duplicates.
    /// @param docHash SHA-256 (or keccak256) hash of the document, as bytes32
    /// @param title   short label, e.g. "Thesis draft v1"
    function registerDocument(bytes32 docHash, string calldata title) external {
        _register(docHash, msg.sender, uint64(block.timestamp), uint64(block.number), bytes32(0), Kind.Single, 1, title);
    }

    /// @notice Returns true if the hash has been registered.
    /// @dev Anyone re-hashes their copy of the file and calls this. A modified
    ///      file gives a different hash and therefore returns false.
    function verifyDocument(bytes32 docHash) external view returns (bool) {
        return documents[docHash].owner != address(0);
    }

    /// @notice Returns the Unix time when the hash was registered.
    function getTimestamp(bytes32 docHash) external view returns (uint256) {
        Document storage d = _get(docHash);
        return d.timestamp;
    }

    /// @notice Returns the address that registered the hash.
    function getOwner(bytes32 docHash) external view returns (address) {
        Document storage d = _get(docHash);
        return d.owner;
    }

    /// @notice Returns the full record for a hash.
    function getDocument(bytes32 docHash)
        external
        view
        returns (
            address owner,
            uint256 timestamp,
            uint256 blockNumber,
            bytes32 previousVersion,
            bytes32 newerVersion,
            Kind kind,
            uint256 fileCount,
            string memory title
        )
    {
        Document storage d = _get(docHash);
        return (d.owner, d.timestamp, d.blockNumber, d.previousVersion, nextVersion[docHash], d.kind, d.fileCount, d.title);
    }

    /// @notice All hashes registered by an address.
    function getDocumentsByOwner(address owner) external view returns (bytes32[] memory) {
        return ownerDocuments[owner];
    }

    // ------------------------------------------------------------------
    // Extension 1: version history
    // ------------------------------------------------------------------

    /// @notice Register a new version of a document you own, linked to the old one.
    function registerNewVersion(bytes32 newHash, bytes32 previousHash, string calldata title) external {
        Document storage prev = _get(previousHash);
        if (prev.owner != msg.sender) revert NotOwner(previousHash);
        if (nextVersion[previousHash] != bytes32(0)) revert AlreadyHasNewerVersion(previousHash);

        _register(newHash, msg.sender, uint64(block.timestamp), uint64(block.number), previousHash, prev.kind, prev.fileCount, title);
        nextVersion[previousHash] = newHash;
        emit NewVersionRegistered(newHash, previousHash, msg.sender);
    }

    /// @notice Follow version links back to the first version.
    /// @return history hashes from the given version back to the original
    function getVersionHistory(bytes32 docHash) external view returns (bytes32[] memory history) {
        uint256 n;
        bytes32 cur = docHash;
        while (cur != bytes32(0)) {
            _get(cur);
            n++;
            cur = documents[cur].previousVersion;
        }
        history = new bytes32[](n);
        cur = docHash;
        for (uint256 i = 0; i < n; i++) {
            history[i] = cur;
            cur = documents[cur].previousVersion;
        }
    }

    // ------------------------------------------------------------------
    // Extension 2: commit-reveal (front-running protection)
    // ------------------------------------------------------------------
    //
    // Problem: a registerDocument transaction is visible in the mempool before
    // it is mined. An attacker can copy the hash and register it first with a
    // higher gas price, claiming the document as theirs.
    //
    // Fix: first publish commitment = keccak256(abi.encodePacked(docHash, msg.sender, salt)).
    // The commitment reveals nothing about the hash. At least one block later,
    // call revealDocument(docHash, salt, title). The registration keeps the
    // time of the commit, and a copied commitment is useless to anyone else
    // because msg.sender is part of it.

    /// @notice Helper to compute a commitment off-chain or in Remix.
    function computeCommitment(bytes32 docHash, address committer, bytes32 salt) public pure returns (bytes32) {
        return keccak256(abi.encodePacked(docHash, committer, salt));
    }

    function commitDocument(bytes32 commitment) external {
        if (commitment == bytes32(0)) revert EmptyHash();
        if (commitments[commitment].committer != address(0)) revert CommitmentExists();
        commitments[commitment] = Commitment(msg.sender, uint64(block.timestamp), uint64(block.number));
        emit DocumentCommitted(commitment, msg.sender, block.timestamp);
    }

    function revealDocument(bytes32 docHash, bytes32 salt, string calldata title) external {
        bytes32 commitment = computeCommitment(docHash, msg.sender, salt);
        Commitment memory c = commitments[commitment];
        if (c.committer != msg.sender) revert UnknownCommitment();
        if (block.number < c.blockNumber + MIN_REVEAL_DELAY) revert RevealTooEarly();

        delete commitments[commitment];
        _register(docHash, msg.sender, c.timestamp, c.blockNumber, bytes32(0), Kind.Single, 1, title);
    }

    // ------------------------------------------------------------------
    // Extension 3: Merkle-root batch registration
    // ------------------------------------------------------------------
    //
    // A research project has many files (paper, dataset, code, trained model).
    // Hash each file, build a Merkle tree off-chain and register only the root:
    // one transaction instead of N. Any single file is later proven to belong
    // to the batch with a short proof (log2 N hashes).
    //
    // Leaf = keccak256(bytes.concat(keccak256(abi.encode(fileHash)))), the
    // OpenZeppelin StandardMerkleTree convention (double hashing prevents
    // second-preimage attacks). Nodes use OpenZeppelin's sorted-pair hashing.

    function registerBatch(bytes32 merkleRoot, uint32 fileCount, string calldata title) external {
        if (fileCount == 0) revert InvalidFileCount();
        _register(merkleRoot, msg.sender, uint64(block.timestamp), uint64(block.number), bytes32(0), Kind.Batch, fileCount, title);
        emit BatchRegistered(merkleRoot, msg.sender, fileCount, title);
    }

    /// @notice True if `fileHash` is part of the registered batch `merkleRoot`.
    function verifyInBatch(bytes32 merkleRoot, bytes32 fileHash, bytes32[] calldata proof) external view returns (bool) {
        Document storage d = documents[merkleRoot];
        if (d.owner == address(0) || d.kind != Kind.Batch) return false;
        return MerkleProof.verifyCalldata(proof, merkleRoot, batchLeaf(fileHash));
    }

    function batchLeaf(bytes32 fileHash) public pure returns (bytes32) {
        return keccak256(bytes.concat(keccak256(abi.encode(fileHash))));
    }

    // ------------------------------------------------------------------
    // Extension 4: ML model provenance
    // ------------------------------------------------------------------
    //
    // Notarizes a trained model together with what produced it, so anyone can
    // later check that a given weights file was trained from a given dataset,
    // config and code version, and that it existed before a paper claimed it.

    function registerModel(
        bytes32 modelHash,
        bytes32 datasetHash,
        bytes32 configHash,
        bytes20 codeCommit,
        string calldata title,
        string calldata metrics
    ) external {
        if (datasetHash == bytes32(0)) revert EmptyHash();
        _register(modelHash, msg.sender, uint64(block.timestamp), uint64(block.number), bytes32(0), Kind.Model, 1, title);
        models[modelHash] = ModelProvenance(datasetHash, configHash, codeCommit, metrics);
        emit ModelRegistered(modelHash, datasetHash, codeCommit, msg.sender);
    }

    function getModelProvenance(bytes32 modelHash)
        external
        view
        returns (bytes32 datasetHash, bytes32 configHash, bytes20 codeCommit, string memory metrics)
    {
        Document storage d = _get(modelHash);
        if (d.kind != Kind.Model) revert NotRegistered(modelHash);
        ModelProvenance storage m = models[modelHash];
        return (m.datasetHash, m.configHash, m.codeCommit, m.metrics);
    }

    /// @notice Check a model and its training inputs in one call.
    function verifyModel(bytes32 modelHash, bytes32 datasetHash, bytes32 configHash)
        external
        view
        returns (bool modelOk, bool datasetOk, bool configOk)
    {
        Document storage d = documents[modelHash];
        if (d.owner == address(0) || d.kind != Kind.Model) return (false, false, false);
        ModelProvenance storage m = models[modelHash];
        return (true, m.datasetHash == datasetHash, m.configHash == configHash);
    }

    // ------------------------------------------------------------------
    // Extension 5: co-author signatures (EIP-712)
    // ------------------------------------------------------------------
    //
    // A co-author signs the typed message CoAuthorship(docHash, owner) in their
    // wallet, off-chain and for free. The owner submits the signature and the
    // contract checks it, so nobody can be listed as a co-author without
    // their consent.

    function coAuthorDigest(bytes32 docHash, address owner) public view returns (bytes32) {
        return _hashTypedDataV4(keccak256(abi.encode(COAUTHOR_TYPEHASH, docHash, owner)));
    }

    function addCoAuthor(bytes32 docHash, address coAuthor, bytes calldata signature) external {
        Document storage d = _get(docHash);
        if (d.owner != msg.sender) revert NotOwner(docHash);
        if (isCoAuthor[docHash][coAuthor] || coAuthor == d.owner) revert AlreadyCoAuthor(coAuthor);
        if (ECDSA.recover(coAuthorDigest(docHash, d.owner), signature) != coAuthor) revert InvalidSignature();
        isCoAuthor[docHash][coAuthor] = true;
        coAuthors[docHash].push(coAuthor);
        emit CoAuthorAdded(docHash, coAuthor);
    }

    function getCoAuthors(bytes32 docHash) external view returns (address[] memory) {
        return coAuthors[docHash];
    }

    // ------------------------------------------------------------------
    // Internal
    // ------------------------------------------------------------------

    function _register(
        bytes32 docHash,
        address owner,
        uint64 ts,
        uint64 blockNo,
        bytes32 previousVersion,
        Kind kind,
        uint32 fileCount,
        string calldata title
    ) private {
        if (docHash == bytes32(0)) revert EmptyHash();
        Document storage existing = documents[docHash];
        if (existing.owner != address(0)) revert AlreadyRegistered(docHash, existing.owner, existing.timestamp);

        documents[docHash] = Document(owner, ts, blockNo, previousVersion, kind, fileCount, title);
        ownerDocuments[owner].push(docHash);
        totalDocuments++;
        emit DocumentRegistered(docHash, owner, ts, title);
    }

    function _get(bytes32 docHash) private view returns (Document storage d) {
        d = documents[docHash];
        if (d.owner == address(0)) revert NotRegistered(docHash);
    }
}
