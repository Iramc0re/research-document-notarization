// End-to-end tests against an in-process Ganache chain. Run: node test/notary.test.js
const assert = require("assert");
const ganache = require("ganache");
const { ethers } = require("ethers");
const { abi, bytecode } = require("../build/ResearchNotary.json");
const { buildTree, proofFor, commitment } = require("../scripts/notary-tools");
const { StandardMerkleTree } = require("@openzeppelin/merkle-tree");
const crypto = require("crypto");
const sha = s => "0x" + crypto.createHash("sha256").update(s).digest("hex");

const MNEMONIC = "test test test test test test test test test test test junk";
// Local wallets for EIP-712 signing (Ganache's eth_signTypedData_v4 is incompatible with ethers v6)
const wallet = i => ethers.HDNodeWallet.fromPhrase(MNEMONIC, undefined, `m/44'/60'/0'/0/${i}`);
let passed = 0;
async function t(name, fn) { await fn(); passed++; console.log("  ✓", name); }
async function reverts(p, errName, iface) {
  try { await (await p).wait?.(); } catch (e) {
    let name = e.revert?.name;
    if (!name) { const d = e.data ?? e.info?.error?.data; try { name = iface.parseError(typeof d === "string" ? d : d?.data)?.name; } catch {} }
    assert.strictEqual(name, errName, e.shortMessage || e.message); return;
  }
  assert.fail("expected revert " + errName);
}

(async () => {
  const provider = new ethers.BrowserProvider(ganache.provider({ logging: { quiet: true }, wallet: { mnemonic: MNEMONIC } }));
  const [alice, bob] = [await provider.getSigner(0), await provider.getSigner(1)];
  const c = await (await new ethers.ContractFactory(abi, bytecode, alice).deploy()).waitForDeployment();
  const iface = c.interface;
  const paper = "Paper: Federated learning for crop disease detection, v1";
  const h1 = sha(paper);

  console.log("ResearchNotary");
  await t("registers a document and stores owner + timestamp", async () => {
    const r = await (await c.registerDocument(h1, "Paper v1")).wait();
    console.log("    gas used registerDocument:", r.gasUsed.toString());
    assert.strictEqual(await c.verifyDocument(h1), true);
    assert.strictEqual(await c.getOwner(h1), await alice.getAddress());
    assert.ok((await c.getTimestamp(h1)) > 0n);
    assert.strictEqual(await c.totalDocuments(), 1n);
  });
  await t("rejects a duplicate registration (even from another account)", async () => {
    await reverts(c.connect(bob).registerDocument.staticCall(h1, "stolen"), "AlreadyRegistered", iface);
  });
  await t("modified copy fails verification", async () => {
    assert.strictEqual(await c.verifyDocument(sha(paper + ".")), false);
  });
  await t("lookups on unknown hash revert with NotRegistered", async () => {
    await reverts(c.getOwner(sha("nope")), "NotRegistered", iface);
  });
  await t("rejects empty hash", async () => {
    await reverts(c.registerDocument.staticCall(ethers.ZeroHash, "x"), "EmptyHash", iface);
  });
  await t("version history links v2 -> v1, only owner can add versions", async () => {
    const h2 = sha(paper + " v2");
    await reverts(c.connect(bob).registerNewVersion.staticCall(h2, h1, "Paper v2"), "NotOwner", iface);
    await (await c.registerNewVersion(h2, h1, "Paper v2")).wait();
    assert.deepStrictEqual([...(await c.getVersionHistory(h2))], [h2, h1]);
    const d = await c.getDocument(h1);
    assert.strictEqual(d.newerVersion, h2);
    await reverts(c.registerNewVersion.staticCall(sha("v2b"), h1, "fork"), "AlreadyHasNewerVersion", iface);
  });
  await t("commit-reveal keeps commit time and blocks copycats", async () => {
    const doc = sha("Invention disclosure: low-power LoRa sensor");
    const salt = ethers.hexlify(ethers.randomBytes(32));
    const aliceAddr = await alice.getAddress();
    const com = commitment(doc, aliceAddr, salt);
    assert.strictEqual(await c.computeCommitment(doc, aliceAddr, salt), com);
    await (await c.commitDocument(com)).wait();
    // Bob saw the salt+hash in Alice's reveal tx; he cannot use her commitment
    await reverts(c.connect(bob).revealDocument.staticCall(doc, salt, "copy"), "UnknownCommitment", iface);
    await provider.send("evm_mine", []);
    await (await c.revealDocument(doc, salt, "Disclosure")).wait();
    assert.strictEqual(await c.getOwner(doc), aliceAddr);
    await reverts(c.revealDocument.staticCall(doc, salt, "again"), "UnknownCommitment", iface);
  });
  await t("Merkle batch: one root for 5 files, each file provable, outsider file rejected", async () => {
    const files = ["paper.pdf", "dataset.csv", "train.py", "model.pt", "README.md"].map(f => sha("content of " + f));
    const levels = buildTree(files), root = levels.at(-1)[0];
    const r = await (await c.registerBatch(root, files.length, "ML project bundle")).wait();
    console.log("    gas used registerBatch (5 files):", r.gasUsed.toString());
    for (let i = 0; i < files.length; i++) assert.strictEqual(await c.verifyInBatch(root, files[i], proofFor(levels, i)), true);
    assert.strictEqual(await c.verifyInBatch(root, sha("tampered model"), proofFor(levels, 3)), false);
    assert.strictEqual(await c.verifyInBatch(h1, files[0], []), false); // h1 is not a batch
  });
  await t("OpenZeppelin StandardMerkleTree proofs verify on-chain too", async () => {
    const files = ["fig1.png", "fig2.png", "appendix.pdf"].map(f => [sha(f)]);
    const tree = StandardMerkleTree.of(files, ["bytes32"]);
    await (await c.registerBatch(tree.root, files.length, "OZ tree batch")).wait();
    for (const [i, v] of tree.entries()) assert.strictEqual(await c.verifyInBatch(tree.root, v[0], tree.getProof(i)), true);
  });
  await t("ML provenance: model + dataset + config + code commit", async () => {
    const model = sha("weights.pt"), data = sha("PlantVillage subset"), cfg = sha("config.yaml");
    const commit = "0x" + "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678";
    await (await c.registerModel(model, data, cfg, commit, "Crop CNN v1", "acc=0.94")).wait();
    const p = await c.getModelProvenance(model);
    assert.strictEqual(p.datasetHash, data); assert.strictEqual(p.codeCommit, commit); assert.strictEqual(p.metrics, "acc=0.94");
    assert.deepStrictEqual([...(await c.verifyModel(model, data, cfg))], [true, true, true]);
    assert.deepStrictEqual([...(await c.verifyModel(model, sha("other data"), cfg))], [true, false, true]);
    assert.deepStrictEqual([...(await c.verifyModel(sha("fake.pt"), data, cfg))], [false, false, false]);
  });
  await t("co-author EIP-712 signature: valid accepted, forged rejected", async () => {
    const net = await provider.getNetwork();
    const domain = { name: "ResearchNotary", version: "1", chainId: net.chainId, verifyingContract: await c.getAddress() };
    const types = { CoAuthorship: [{ name: "docHash", type: "bytes32" }, { name: "owner", type: "address" }] };
    const msg = { docHash: h1, owner: await alice.getAddress() };
    const bobSig = await wallet(1).signTypedData(domain, types, msg);
    const carolSig = await wallet(2).signTypedData(domain, types, msg);
    await reverts(c.addCoAuthor.staticCall(h1, await bob.getAddress(), carolSig), "InvalidSignature", iface);
    await reverts(c.connect(bob).addCoAuthor.staticCall(h1, await bob.getAddress(), bobSig), "NotOwner", iface);
    await (await c.addCoAuthor(h1, await bob.getAddress(), bobSig)).wait();
    assert.deepStrictEqual([...(await c.getCoAuthors(h1))], [await bob.getAddress()]);
    await reverts(c.addCoAuthor.staticCall(h1, await bob.getAddress(), bobSig), "AlreadyCoAuthor", iface);
  });
  await t("lists documents by owner", async () => {
    assert.strictEqual((await c.getDocumentsByOwner(await alice.getAddress())).length, 6);
  });
  console.log(`\n${passed} passing`);
})().catch(e => { console.error(e); process.exit(1); });
