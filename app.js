/* ResearchNotary web front end.
 * Plain JavaScript + ethers v6 (vendor/ethers.umd.min.js) + MetaMask.
 * Files are hashed locally with the Web Crypto API (SHA-256) and never uploaded.
 */
const { ethers } = window;
const $ = id => document.getElementById(id);

const EXPLORERS = { 1n: "https://etherscan.io", 11155111n: "https://sepolia.etherscan.io", 17000n: "https://holesky.etherscan.io" };
// Known deployments (see deployments/sepolia.json)
const DEPLOYED = { 11155111n: "0x1E26A98EDFBb7A0db8149FD23a9373860e1b69E9" };
const NETWORK_NAMES = { 1n: "Ethereum Mainnet", 11155111n: "Sepolia testnet", 17000n: "Holesky testnet", 1337n: "Local (Ganache)", 31337n: "Local (Hardhat)" };

// Read-only access without a wallet: anyone can verify a document.
// URL parameters ?rpc=…&contract=… override these (used for local testing).
const params = new URLSearchParams(location.search);
const READ_RPC = params.get("rpc") || "https://ethereum-sepolia-rpc.publicnode.com";
const READ_CONTRACT = params.get("contract") || DEPLOYED[11155111n];

let provider, signer, contract, account, chainId;
const state = { regHash: null, verNewHash: null, batch: null, cr: null, model: {} };
const KIND = ["File", "Batch", "ML model"];

// ---------------------------------------------------------------- helpers
function toast(msg, ms = 3500) {
  const t = $("toast"); t.textContent = msg; t.classList.add("show");
  clearTimeout(t._h); t._h = setTimeout(() => t.classList.remove("show"), ms);
}
const short = h => h ? h.slice(0, 10) + "…" + h.slice(-8) : "–";
const fmtTime = ts => new Date(Number(ts) * 1000).toLocaleString();
const explorer = () => EXPLORERS[chainId];
const txLink = h => explorer() ? `<a href="${explorer()}/tx/${h}" target="_blank" rel="noopener">${short(h)}</a>` : `<code>${h}</code>`;
const addrLink = a => explorer() ? `<a href="${explorer()}/address/${a}" target="_blank" rel="noopener">${short(a)}</a>` : `<code>${a}</code>`;
const esc = s => String(s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
function show(id, cls, html) { $(id).innerHTML = `<div class="result ${cls}">${html}</div>`; }

async function sha256(file) {
  const buf = await file.arrayBuffer();
  const digest = await crypto.subtle.digest("SHA-256", buf);
  return ethers.hexlify(new Uint8Array(digest));
}

// Merkle tree: leaf encoding = OpenZeppelin StandardMerkleTree (ResearchNotary.batchLeaf),
// nodes = sorted-pair keccak256 as in OpenZeppelin MerkleProof.
const leaf = h => ethers.keccak256(ethers.keccak256(ethers.AbiCoder.defaultAbiCoder().encode(["bytes32"], [h])));
const pair = (a, b) => BigInt(a) < BigInt(b)
  ? ethers.keccak256(ethers.solidityPacked(["bytes32", "bytes32"], [a, b]))
  : ethers.keccak256(ethers.solidityPacked(["bytes32", "bytes32"], [b, a]));
function buildTree(hashes) {
  let level = hashes.map(leaf); const levels = [level];
  while (level.length > 1) {
    const next = [];
    for (let i = 0; i < level.length; i += 2) next.push(i + 1 < level.length ? pair(level[i], level[i + 1]) : level[i]);
    levels.push(next); level = next;
  }
  return levels;
}
function proofFor(levels, index) {
  const proof = [];
  for (let l = 0; l < levels.length - 1; l++) {
    if ((index ^ 1) < levels[l].length) proof.push(levels[l][index ^ 1]);
    index >>= 1;
  }
  return proof;
}

// Turn a contract revert into plain words
function explain(err) {
  let name = err?.revert?.name;
  if (!name && contract) {
    const data = err?.data ?? err?.info?.error?.data ?? err?.error?.data;
    try { name = contract.interface.parseError(typeof data === "string" ? data : data?.data)?.name; } catch {}
  }
  const args = err?.revert?.args;
  switch (name) {
    case "AlreadyRegistered": return `This document is already registered by ${args ? short(args[1]) : "someone"}${args ? " on " + fmtTime(args[2]) : ""}. Duplicate registrations are rejected.`;
    case "NotRegistered": return "This hash is not registered.";
    case "NotOwner": return "Only the owner of the previous version can add a new version.";
    case "AlreadyHasNewerVersion": return "That version already has a newer version. Use the latest version as the previous hash.";
    case "UnknownCommitment": return "No matching commitment from this account. Commit first, using the same file and salt.";
    case "RevealTooEarly": return "Wait for at least one more block after the commit, then reveal.";
    case "CommitmentExists": return "This commitment was already submitted.";
    case "EmptyHash": return "Choose a file first.";
    case "InvalidFileCount": return "A batch needs at least one file.";
    case "InvalidSignature": return "The signature does not match this co-author, document and owner.";
    case "AlreadyCoAuthor": return "That address is already listed (or is the owner).";
  }
  if (err?.code === "ACTION_REJECTED") return "You rejected the transaction in MetaMask.";
  return err?.shortMessage || err?.message || String(err);
}

function needContract() {
  if (!contract) { toast("Still connecting to the blockchain… try again in a moment, or connect MetaMask."); return false; }
  return true;
}
function needSigner() {
  if (!signer) { toast("Connect MetaMask to send transactions. Verifying works without a wallet."); return false; }
  return needContract();
}

// Dry-run with eth_call first so a revert comes back with a readable reason,
// then send the real transaction through MetaMask.
async function send(outId, label, method, args) {
  if (!needSigner()) return null;
  try {
    show(outId, "info", `${label}: checking…`);
    await contract[method].staticCall(...args);
    show(outId, "info", `${label}: confirm in MetaMask…`);
    const tx = await contract[method](...args);
    show(outId, "info", `${label}: waiting for the block… tx ${txLink(tx.hash)}`);
    const rc = await tx.wait();
    refreshTotal();
    return rc;
  } catch (e) {
    show(outId, "bad", `<span class="big">✗ Failed</span>${esc(explain(e))}`);
    return null;
  }
}

// ---------------------------------------------------------------- wallet + contract
async function connect() {
  if (!window.ethereum) { toast("MetaMask not found. Install it from metamask.io and reload.", 6000); return; }
  provider = new ethers.BrowserProvider(window.ethereum);
  await provider.send("eth_requestAccounts", []);
  signer = await provider.getSigner();
  account = await signer.getAddress();
  chainId = (await provider.getNetwork()).chainId;
  if (!DEPLOYED[chainId] && !localStorage.getItem("rn.contract." + chainId) && !params.get("contract")) {
    try {   // offer to switch MetaMask to Sepolia, where the contract lives
      await window.ethereum.request({ method: "wallet_switchEthereumChain", params: [{ chainId: "0xaa36a7" }] });
      return; // the page reloads on chainChanged
    } catch { toast("Switch MetaMask to the Sepolia test network to use the deployed contract.", 6000); }
  }
  $("account").textContent = short(account);
  $("netName").textContent = NETWORK_NAMES[chainId] || `chain ${chainId}`;
  $("connectBtn").textContent = short(account).replace(/….*/, "…" + account.slice(-4));
  $("connectBtn").classList.add("connected");
  const saved = params.get("contract") || localStorage.getItem("rn.contract." + chainId) || DEPLOYED[chainId];
  if (saved) { $("contractAddr").value = saved; await useContract(saved); }
  loadHome();
}

async function initReadOnly() {
  try {
    const p = new ethers.JsonRpcProvider(READ_RPC);
    const cid = (await p.getNetwork()).chainId;
    if (signer) return;                       // wallet connected meanwhile
    provider = p; chainId = cid;
    contract = new ethers.Contract(READ_CONTRACT, window.NOTARY.abi, provider);
    $("contractAddr").value = READ_CONTRACT;
    $("netName").textContent = (NETWORK_NAMES[chainId] || `chain ${chainId}`) + " · read-only";
    $("account").textContent = "no wallet";
    refreshTotal(); loadHome();
  } catch (e) {
    $("netName").textContent = "offline";
    setStatus(false, "Network unreachable · connect a wallet");
    show("homeActivity", "bad", "Could not reach the blockchain. Connect MetaMask to continue.");
  }
}

async function useContract(addr) {
  addr = (addr || $("contractAddr").value).trim();
  if (!signer) { toast("Connect MetaMask first."); return; }
  if (!ethers.isAddress(addr)) { toast("That is not a valid address."); return; }
  if ((await provider.getCode(addr)) === "0x") { toast("No contract at that address on this network."); return; }
  contract = new ethers.Contract(addr, window.NOTARY.abi, signer);
  localStorage.setItem("rn.contract." + chainId, addr);
  toast("Using contract " + short(addr));
  refreshTotal(); refreshButtons();
}

async function deploy() {
  if (!signer) { toast("Connect MetaMask first."); return; }
  try {
    toast("Confirm the deployment in MetaMask…", 6000);
    const f = new ethers.ContractFactory(window.NOTARY.abi, window.NOTARY.bytecode, signer);
    const c = await f.deploy();
    toast("Deploying… waiting for the block", 20000);
    await c.waitForDeployment();
    const addr = await c.getAddress();
    $("contractAddr").value = addr;
    await useContract(addr);
    toast("Deployed at " + addr, 8000);
  } catch (e) { toast(explain(e), 6000); }
}

async function refreshTotal() {
  if (!contract) return;
  try { $("totalDocs").textContent = (await contract.totalDocuments()).toString(); } catch {}
}
function refreshButtons() {
  $("regBtn").disabled = !state.regHash;
  $("verNewBtn").disabled = !state.verNewHash;
  $("batchBtn").disabled = !state.batch;
  $("batchProofBtn").disabled = !state.batch;
  $("crCommitBtn").disabled = !state.cr;
  $("crRevealBtn").disabled = !state.cr;
}

// ---------------------------------------------------------------- UI wiring
document.querySelectorAll(".tabs button").forEach(b => b.onclick = () => {
  document.querySelectorAll(".tabs button").forEach(x => x.classList.toggle("active", x === b));
  document.querySelectorAll(".panel").forEach(p => p.classList.toggle("active", p.id === "tab-" + b.dataset.tab));
  if (b.dataset.tab === "mine") loadMine();
  if (b.dataset.tab === "home") loadHome();
});
document.querySelectorAll(".drop").forEach(d => {
  d.addEventListener("dragover", () => d.classList.add("over"));
  d.addEventListener("dragleave", () => d.classList.remove("over"));
  d.addEventListener("drop", () => d.classList.remove("over"));
  d.querySelector("input").addEventListener("change", e => {
    const files = [...e.target.files];
    d.classList.toggle("has-file", files.length > 0);
    d.querySelector("span").textContent = files.length > 1 ? `${files.length} files selected` : files[0]?.name || "Drop a file";
  });
});

$("connectBtn").onclick = () => connect().catch(e => toast(explain(e)));
$("useContractBtn").onclick = () => useContract().catch(e => toast(explain(e)));
$("deployBtn").onclick = deploy;
if (window.ethereum) {
  window.ethereum.on?.("accountsChanged", () => location.reload());
  window.ethereum.on?.("chainChanged", () => location.reload());
}

// Register
$("regFile").onchange = async e => {
  const f = e.target.files[0]; if (!f) return;
  state.regHash = await sha256(f);
  $("regHash").textContent = state.regHash;
  if (!$("regTitle").value) $("regTitle").value = f.name;
  refreshButtons();
};
$("regBtn").onclick = async () => {
  const rc = await send("regOut", "Registering", "registerDocument", [state.regHash, $("regTitle").value]);
  if (rc) show("regOut", "ok", `<span class="big">✓ Registered</span>
    Hash <code>${state.regHash}</code><br>Owner ${addrLink(account)} · Block ${rc.blockNumber} · Gas used ${rc.gasUsed}<br>
    Transaction ${txLink(rc.hash)}`);
};

// Verify
$("verFile").onchange = async e => { const f = e.target.files[0]; if (f) $("verHash").value = await sha256(f); };
$("verBtn").onclick = async () => {
  if (!needContract()) return;
  const h = $("verHash").value.trim();
  if (!ethers.isHexString(h, 32)) { toast("Choose a file or paste a 0x… 32-byte hash."); return; }
  try {
    if (!(await contract.verifyDocument(h))) {
      show("verOut", "bad", `<span class="big">✗ Not found</span>This exact file was never registered. If it is supposed to be registered, it has been modified: even a one-character change gives a different hash.<br>Hash <code>${h}</code>`);
      return;
    }
    const d = await contract.getDocument(h);
    const history = await contract.getVersionHistory(h);
    const co = await contract.getCoAuthors(h);
    let extra = "";
    if (Number(d.kind) === 2) {
      const m = await contract.getModelProvenance(h);
      extra = `ML model · dataset <code>${short(m.datasetHash)}</code> · config <code>${short(m.configHash)}</code> · code commit <code>${m.codeCommit.slice(2, 12)}</code>${m.metrics ? " · " + esc(m.metrics) : ""}<br>`;
    }
    show("verOut", "ok", `<span class="big">✓ Authentic and unmodified</span>
      <b>${esc(d.title)}</b>${Number(d.kind) === 1 ? ` (batch of ${d.fileCount} files)` : ""}<br>
      Registered by ${addrLink(d.owner)}<br>
      ${co.length ? `Co-authors (signed): ${co.map(addrLink).join(", ")}<br>` : ""}${extra}
      Existed by ${fmtTime(d.timestamp)} (block ${d.blockNumber})<br>
      ${history.length > 1 ? `Version ${history.length} of this document; earlier: ${history.slice(1).map(short).join(" ← ")}<br>` : ""}
      ${d.newerVersion !== ethers.ZeroHash ? `⚠ A newer version exists: <code>${short(d.newerVersion)}</code>` : "This is the latest version."}`);
  } catch (e) { show("verOut", "bad", esc(explain(e))); }
};

// New version
$("verNewFile").onchange = async e => {
  const f = e.target.files[0]; if (!f) return;
  state.verNewHash = await sha256(f);
  $("verNewHash").textContent = state.verNewHash;
  if (!$("verNewTitle").value) $("verNewTitle").value = f.name;
  refreshButtons();
};
$("verNewBtn").onclick = async () => {
  const prev = $("verPrev").value.trim();
  if (!ethers.isHexString(prev, 32)) { toast("Paste the previous version's hash."); return; }
  const rc = await send("verNewOut", "Registering version", "registerNewVersion", [state.verNewHash, prev, $("verNewTitle").value]);
  if (rc) show("verNewOut", "ok", `<span class="big">✓ New version linked</span><code>${short(state.verNewHash)}</code> → <code>${short(prev)}</code><br>Transaction ${txLink(rc.hash)}`);
};

// Batch
$("batchFiles").onchange = async e => {
  const files = [...e.target.files]; if (!files.length) return;
  const hashes = await Promise.all(files.map(sha256));
  const levels = buildTree(hashes);
  state.batch = { files: files.map((f, i) => ({ name: f.name, size: f.size, hash: hashes[i], proof: proofFor(levels, i) })), root: levels.at(-1)[0] };
  $("batchRoot").textContent = state.batch.root;
  const tb = $("batchTable"); tb.classList.remove("hidden");
  tb.querySelector("tbody").innerHTML = state.batch.files.map(f => `<tr><td>${esc(f.name)}</td><td><code>${f.hash}</code></td></tr>`).join("");
  refreshButtons();
};
$("batchBtn").onclick = async () => {
  const b = state.batch;
  const rc = await send("batchOut", "Registering batch", "registerBatch", [b.root, b.files.length, $("batchTitle").value || "Project batch"]);
  if (rc) {
    b.tx = rc.hash; b.contract = await contract.getAddress(); b.chainId = chainId.toString();
    show("batchOut", "ok", `<span class="big">✓ ${b.files.length} files notarized in one transaction</span>
      Root <code>${b.root}</code><br>Gas used ${rc.gasUsed} · Transaction ${txLink(rc.hash)}<br>
      Now download the proof file and keep it with the project.`);
  }
};
$("batchProofBtn").onclick = () => {
  const b = state.batch;
  const blob = new Blob([JSON.stringify({ type: "ResearchNotary batch proof", title: $("batchTitle").value, ...b }, null, 2)], { type: "application/json" });
  const a = Object.assign(document.createElement("a"), { href: URL.createObjectURL(blob), download: "notary-batch-proof.json" });
  a.click(); URL.revokeObjectURL(a.href);
};
$("proofCheckBtn").onclick = async () => {
  if (!needContract()) return;
  const pf = $("proofFile").files[0], f = $("proofCheckFile").files[0];
  if (!pf || !f) { toast("Choose the proof file and the file to check."); return; }
  try {
    const proofData = JSON.parse(await pf.text());
    const h = await sha256(f);
    const entry = proofData.files.find(x => x.hash === h) || proofData.files.find(x => x.name === f.name);
    const ok = entry && await contract.verifyInBatch(proofData.root, h, entry.proof);
    if (ok) show("proofOut", "ok", `<span class="big">✓ ${esc(f.name)} belongs to the notarized batch</span>Root <code>${short(proofData.root)}</code>, proof of ${entry.proof.length} hashes checked on-chain.`);
    else show("proofOut", "bad", `<span class="big">✗ Not part of the batch</span>${entry ? "The file has been modified since it was notarized." : "This file is not listed in the proof file."}`);
  } catch (e) { show("proofOut", "bad", esc(explain(e))); }
};

// Commit-reveal
$("crFile").onchange = async e => {
  const f = e.target.files[0]; if (!f || !signer) { if (!signer) toast("Connect MetaMask first: the commitment includes your address."); return; }
  const hash = await sha256(f);
  const key = "rn.salt." + account + "." + hash;
  const salt = localStorage.getItem(key) || ethers.hexlify(ethers.randomBytes(32));
  localStorage.setItem(key, salt);
  const commitment = ethers.keccak256(ethers.solidityPacked(["bytes32", "address", "bytes32"], [hash, account, salt]));
  state.cr = { hash, salt, commitment, key };
  $("crHash").textContent = hash; $("crSalt").textContent = salt; $("crCommit").textContent = commitment;
  if (!$("crTitle").value) $("crTitle").value = f.name;
  refreshButtons();
};
$("crCommitBtn").onclick = async () => {
  const rc = await send("crOut", "Committing", "commitDocument", [state.cr.commitment]);
  if (rc) show("crOut", "ok", `<span class="big">✓ Commitment recorded in block ${rc.blockNumber}</span>The hash is still hidden. Wait for the next block, then press Reveal.<br>Transaction ${txLink(rc.hash)}`);
};
$("crRevealBtn").onclick = async () => {
  const { hash, salt, key } = state.cr;
  const rc = await send("crOut", "Revealing", "revealDocument", [hash, salt, $("crTitle").value]);
  if (rc) {
    localStorage.removeItem(key);
    const ts = await contract.getTimestamp(hash);
    show("crOut", "ok", `<span class="big">✓ Revealed and registered</span>Timestamp kept from the commit: ${fmtTime(ts)}<br>Transaction ${txLink(rc.hash)}`);
  }
};

// My documents
async function loadMine() {
  if (!contract) return;
  if (!account) { $("mineTable").querySelector("tbody").innerHTML = "<tr><td colspan=5>Connect MetaMask to see the documents registered from your account.</td></tr>"; return; }
  const tb = $("mineTable").querySelector("tbody");
  tb.innerHTML = "<tr><td colspan=5>Loading…</td></tr>";
  try {
    const hashes = await contract.getDocumentsByOwner(account);
    const rows = await Promise.all([...hashes].reverse().map(async h => {
      const d = await contract.getDocument(h);
      const hist = await contract.getVersionHistory(h);
      return `<tr><td>${esc(d.title)}</td><td><code title="${h}">${short(h)}</code></td>
        <td>${Number(d.kind) === 1 ? `Batch (${d.fileCount})` : KIND[Number(d.kind)]}</td><td>${fmtTime(d.timestamp)}</td>
        <td>v${hist.length}${d.newerVersion !== ethers.ZeroHash ? " (superseded)" : ""}</td></tr>`;
    }));
    tb.innerHTML = rows.join("") || "<tr><td colspan=5>Nothing registered from this account yet.</td></tr>";
  } catch (e) { tb.innerHTML = `<tr><td colspan=5>${esc(explain(e))}</td></tr>`; }
}
$("mineBtn").onclick = loadMine;

// ML model provenance
for (const [inp, out, key] of [["mWeights", "mWeightsHash", "model"], ["mData", "mDataHash", "data"], ["mCfg", "mCfgHash", "cfg"]]) {
  $(inp).addEventListener("change", async e => {
    const f = e.target.files[0]; if (!f) return;
    state.model[key] = await sha256(f); $(out).textContent = state.model[key];
    if (key === "model" && !$("mTitle").value) $("mTitle").value = f.name;
  });
}
$("mRegBtn").onclick = async () => {
  const { model, data, cfg } = state.model;
  if (!model || !data) { toast("Choose at least the model weights and the dataset."); return; }
  let commit = $("mCommit").value.trim().replace(/^0x/, "");
  if (commit && !/^[0-9a-fA-F]{40}$/.test(commit)) { toast("The git commit must be 40 hex characters."); return; }
  commit = "0x" + (commit || "0".repeat(40));
  const rc = await send("mOut", "Registering model", "registerModel", [model, data, cfg || ethers.ZeroHash, commit, $("mTitle").value, $("mMetrics").value]);
  if (rc) show("mOut", "ok", `<span class="big">✓ Model provenance notarized</span>Model <code>${short(model)}</code> ← dataset <code>${short(data)}</code>${cfg ? `, config <code>${short(cfg)}</code>` : ""}, code ${commit.slice(2, 12)}<br>Transaction ${txLink(rc.hash)}`);
};
$("mVerBtn").onclick = async () => {
  if (!needContract()) return;
  const { model, data, cfg } = state.model;
  if (!model) { toast("Choose the model weights file."); return; }
  try {
    const [m, d, c] = await contract.verifyModel(model, data || ethers.ZeroHash, cfg || ethers.ZeroHash);
    const tick = ok => ok ? "✓ matches" : "✗ does not match";
    if (!m) return show("mOut", "bad", `<span class="big">✗ Model not registered</span>These weights were never notarized, or the file was changed.`);
    const all = d && (c || !cfg);
    show("mOut", all ? "ok" : "bad", `<span class="big">${all ? "✓ Model and training inputs verified" : "⚠ Model is registered, but an input differs"}</span>
      Model weights: ✓ registered<br>Dataset: ${data ? tick(d) : "not checked"}<br>Config: ${cfg ? tick(c) : "not checked"}`);
  } catch (e) { show("mOut", "bad", esc(explain(e))); }
};

// Co-authors (EIP-712)
$("caSignBtn").onclick = async () => {
  if (!needSigner()) return;
  const docHash = $("caSignHash").value.trim(), owner = $("caSignOwner").value.trim();
  if (!ethers.isHexString(docHash, 32) || !ethers.isAddress(owner)) { toast("Enter the document hash and the owner's address."); return; }
  try {
    const domain = { name: "ResearchNotary", version: "1", chainId, verifyingContract: await contract.getAddress() };
    const types = { CoAuthorship: [{ name: "docHash", type: "bytes32" }, { name: "owner", type: "address" }] };
    const sig = await signer.signTypedData(domain, types, { docHash, owner });
    show("caSignOut", "ok", `<span class="big">✓ Signed</span>Send these to the owner:<br>Co-author <code>${account}</code><br>Signature <textarea class="sig" rows="3" readonly>${sig}</textarea>`);
  } catch (e) { show("caSignOut", "bad", esc(explain(e))); }
};
$("caAddBtn").onclick = async () => {
  const docHash = $("caHash").value.trim(), addr = $("caAddr").value.trim(), sig = $("caSig").value.trim();
  if (!ethers.isHexString(docHash, 32) || !ethers.isAddress(addr) || !ethers.isHexString(sig)) { toast("Fill in the hash, the co-author address and the signature."); return; }
  const rc = await send("caOut", "Adding co-author", "addCoAuthor", [docHash, addr, sig]);
  if (rc) show("caOut", "ok", `<span class="big">✓ Co-author added</span>${addrLink(addr)} is now listed on <code>${short(docHash)}</code><br>Transaction ${txLink(rc.hash)}`);
};

// Home: live stats and recent registrations read from contract events
async function loadHome() {
  if (!contract) return;
  const addr = await contract.getAddress();
  $("homeContract").innerHTML = explorer() ? `<a href="${explorer()}/address/${addr}#code" target="_blank" rel="noopener">${short(addr)}</a>` : `<code>${short(addr)}</code>`;
  $("homeNetwork").textContent = NETWORK_NAMES[chainId] || `chain ${chainId}`;
  try {
    const total = (await contract.totalDocuments()).toString();
    $("homeTotal").textContent = total; $("liveTotal").textContent = total;
    document.querySelectorAll(".mirror-homeTotal").forEach(e => e.textContent = total);
  } catch {}
  try {
    const latest = await provider.getBlockNumber();
    $("liveBlock").textContent = "#" + latest.toLocaleString();
    setStatus(true, (NETWORK_NAMES[chainId] || `chain ${chainId}`) + " reachable · contract online");
    let events = [];
    for (let i = 0, to = latest; i < 6 && events.length < 8 && to > 0; i++, to -= 10000) {
      const from = Math.max(0, to - 9999);
      events = (await contract.queryFilter(contract.filters.DocumentRegistered(), from, to)).concat(events);
    }
    events = events.slice(-8).reverse();
    if (!events.length) { $("homeActivity").innerHTML = `<p class="hint">No registrations in the last ~60,000 blocks.</p>`; return; }
    $("homeActivity").innerHTML = `<table><thead><tr><th>Title</th><th>Document hash</th><th>Owner</th><th>Registered</th><th></th></tr></thead><tbody>${
      events.map(ev => `<tr><td>${esc(ev.args.title)}</td><td><code title="${ev.args.docHash}">${short(ev.args.docHash)}</code></td>
        <td>${addrLink(ev.args.owner)}</td><td>${fmtTime(ev.args.timestamp)}</td><td>${txLink(ev.transactionHash)}</td></tr>`).join("")}</tbody></table>`;
  } catch (e) {
    $("homeActivity").innerHTML = `<p class="hint">Recent activity is unavailable from this network provider (${esc(e.shortMessage || e.message)}).</p>`;
  }
}
document.querySelectorAll("[data-goto]").forEach(b => b.onclick = e => {
  e.preventDefault();
  document.querySelector(`.tabs button[data-tab=${b.dataset.goto}]`).click();
  $("app").scrollIntoView({ behavior: "smooth", block: "start" });
});
function setStatus(ok, text) {
  for (const id of ["netDot", "footDot"]) { const d = $(id); if (d) { d.classList.toggle("ok", ok); d.classList.toggle("bad", !ok); } }
  if ($("footStatus")) $("footStatus").textContent = text;
}

// Start in read-only mode; connecting MetaMask upgrades to full access.
if (window.ethereum?.selectedAddress) connect().catch(() => initReadOnly()); else initReadOnly();
