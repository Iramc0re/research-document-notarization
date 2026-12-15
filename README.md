# ResearchNotary: Research Document Notarization DApp

CCA-2 case study, Blockchain Technology (BAI505A), Dept. of AI & ML, BMSIT.
Problem statement 13: Research Document Notarization.

A researcher stores the SHA-256 hash of a paper, report, invention disclosure, dataset or trained model on Ethereum.
Later anyone can hash a copy of the file and check that it existed at the recorded time and has not been changed.
Only the hash goes on-chain, so the document stays private.

## Live deployment (Sepolia testnet)

| | |
| --- | --- |
| Contract | [`0x1E26A98EDFBb7A0db8149FD23a9373860e1b69E9`](https://sepolia.etherscan.io/address/0x1E26A98EDFBb7A0db8149FD23a9373860e1b69E9) |
| Deployment tx | [`0x5c7a9214…8821bb603`](https://sepolia.etherscan.io/tx/0x5c7a9214225510782fda1a0ba00279869f59c6497d989688aa9af0a8821bb603) |
| Deployed with | Remix IDE + MetaMask, 14 Dec 2026 |

**Live web app:** https://iramc0re.github.io/research-document-notarization/
(Verify works without a wallet; connect MetaMask on Sepolia to register.)

## Features

**Core (problem statement)**

| Function | Purpose |
| --- | --- |
| `registerDocument(hash, title)` | Stores hash, owner, timestamp and title. Duplicate hashes are rejected, so the first registrant stays the owner. Emits `DocumentRegistered`. |
| `verifyDocument(hash)` | `true` if registered. Read-only `view`, costs no gas. |
| `getTimestamp(hash)` / `getOwner(hash)` | When and by whom it was registered. |
| `getDocument(hash)` / `getDocumentsByOwner(addr)` | Full record / everything an address registered. |

**Innovations**

| Feature | Functions | Why |
| --- | --- | --- |
| Commit-reveal | `commitDocument`, `revealDocument`, `computeCommitment` | Stops front-running: nobody can copy your hash from the mempool and register it first. Keeps the commit time. |
| Merkle batching | `registerBatch`, `verifyInBatch`, `batchLeaf` | Notarize a whole project (paper, data, code, model) in one transaction. Uses OpenZeppelin `MerkleProof`; compatible with `@openzeppelin/merkle-tree`. |
| Version lineage | `registerNewVersion`, `getVersionHistory` | Draft, revision, final linked on-chain, owner only. |
| ML model provenance | `registerModel`, `verifyModel`, `getModelProvenance` | Binds model weights to dataset, config and git commit of the training code. |
| Co-author signatures | `addCoAuthor`, `getCoAuthors`, `coAuthorDigest` | EIP-712 typed signatures (OpenZeppelin `EIP712` + `ECDSA`): nobody is listed without consent. |

**Web app** (`frontend/`): drag-and-drop pages that hash files in the browser with the Web Crypto API (files never leave the computer),
connect to MetaMask, and cover every feature above, plus a downloadable Merkle proof file and links to Etherscan.

## Libraries reused

- [OpenZeppelin Contracts](https://github.com/OpenZeppelin/openzeppelin-contracts) 5.0.2: `MerkleProof`, `EIP712`, `ECDSA`
- [OpenZeppelin merkle-tree](https://github.com/OpenZeppelin/merkle-tree): standard Merkle trees and proofs in JavaScript
- [ethers.js](https://github.com/ethers-io/ethers.js) v6: wallet and contract calls (bundled in `frontend/vendor/`)
- [solc-js](https://github.com/ethereum/solc-js) 0.8.24 compiler, [Ganache](https://github.com/trufflesuite/ganache) local chain

## Quick start

```bash
npm install
npm test               # compile + 12 contract tests
npm run chain          # terminal 1: local chain on :8545, deploys the contract, prints test keys
npm start              # terminal 2: web app on http://localhost:8080
npm run gas            # gas comparison table -> docs/gas-report.md
```

In MetaMask add the network `http://127.0.0.1:8545`, chain id `1337`, import one of the printed test keys,
open http://localhost:8080, connect, and paste the printed contract address.

### Remix only

Open https://remix.ethereum.org, create `ResearchNotary.sol` with the contents of `contracts/ResearchNotary.sol`
(Remix fetches the `@openzeppelin/contracts` imports itself), compile with 0.8.20 or newer and deploy.
Hash a file with `sha256sum file` (Linux/macOS) or `certutil -hashfile file SHA256` (Windows) and pass `0x<hash>`.

### Sepolia testnet

Either deploy from the web app ("Deploy new" with MetaMask on Sepolia), from Remix ("Injected Provider - MetaMask"), or:

```bash
cp .env.example .env    # SEPOLIA_RPC_URL + PRIVATE_KEY of a test-only wallet
npm run deploy:sepolia  # prints the Etherscan link, saves deployments/sepolia.json
```

Free Sepolia ETH is available from public faucets (Google Cloud Web3, Alchemy, Infura).

### Off-chain helper

```bash
node scripts/notary-tools.js hash paper.pdf
node scripts/notary-tools.js batch paper.pdf data.csv train.py model.pt   # root + proof per file
node scripts/notary-tools.js commit 0x<hash> 0x<yourAddress>               # salt + commitment
```

## Gas comparison (N files one by one vs one Merkle root)

Deployment: 1,855,534 gas. Local Ganache measurement, solc 0.8.24, optimizer 200 runs.

| Files (N) | N x registerDocument (gas) | 1 x registerBatch (gas) | Saving | Proof size (hashes) | verifyInBatch (gas, free as a call) |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | 150,273 | 153,277 | 1.0x | 0 | 27,735 |
| 2 | 300,546 | 153,277 | 2.0x | 1 | 28,520 |
| 5 | 751,365 | 153,277 | 4.9x | 1 | 28,520 |
| 10 | 1,502,730 | 153,277 | 9.8x | 2 | 29,281 |
| 20 | 3,005,436 | 153,265 | 19.6x | 3 | 30,031 |
| 50 | 7,513,578 | 153,265 | 49.0x | 3 | 30,032 |
| 100 | 15,027,072 | 153,277 | 98.0x | 4 | 30,805 |

## Tests

- `test/notary.test.js`: 12 contract tests (registration, duplicates, tampered copy, versions, commit-reveal,
  Merkle batch incl. OpenZeppelin proofs, ML provenance, EIP-712 co-authors).
- `test/e2e/ui.e2e.js`: browser test of the web app with Playwright; screenshots in `docs/screenshots/local/`.

## Layout

```
contracts/ResearchNotary.sol    smart contract
frontend/                       web app (index.html, app.js, style.css, contract.js generated)
scripts/                        compile, local chain, deploy, gas report, notary tools, static server
test/                           contract tests and browser e2e test
docs/figures/                   architecture, transaction flow, commit-reveal/Merkle diagrams
docs/gas-report.md              gas numbers
docs/report/                    case study report (PDF and Word)
docs/screenshots/sepolia/       Sepolia test screenshots (Remix + Etherscan)
```

## Future scope

Ownership transfer, IPFS-pinned encrypted copies, revocation/retraction notices, an ORCID-linked identity,
and a Layer-2 deployment for lower fees.
