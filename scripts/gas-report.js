// Gas comparison: registering N files one by one vs one Merkle root.
// Run: node scripts/gas-report.js   -> prints a table and writes docs/gas-report.md
const fs = require("fs"), path = require("path");
const ganache = require("ganache"), { ethers } = require("ethers");
const { abi, bytecode } = require("../build/ResearchNotary.json");
const { buildTree, proofFor } = require("./notary-tools");

(async () => {
  const provider = new ethers.BrowserProvider(ganache.provider({ logging: { quiet: true }, chain: { hardfork: "shanghai" } }));
  const signer = await provider.getSigner(0);
  const deploy = await new ethers.ContractFactory(abi, bytecode, signer).deploy();
  const deployGas = (await deploy.deploymentTransaction().wait()).gasUsed;
  const c = await deploy.waitForDeployment();
  await (await c.registerDocument(ethers.id("warm-up"), "warm-up")).wait(); // first write pays extra for fresh slots

  const rows = []; let n0 = 0;
  for (const N of [1, 2, 5, 10, 20, 50, 100]) {
    let single = 0n;
    for (let i = 0; i < N; i++) single += (await (await c.registerDocument(ethers.id(`s${n0++}`), "Research file")).wait()).gasUsed;
    const hashes = Array.from({ length: N }, (_, i) => ethers.id(`b${N}-${i}`));
    const levels = buildTree(hashes), root = levels.at(-1)[0];
    const batch = (await (await c.registerBatch(root, N, "Research file")).wait()).gasUsed;
    const proof = proofFor(levels, N - 1);
    const verifyGas = await c.verifyInBatch.estimateGas(root, hashes[N - 1], proof);
    rows.push({ N, single, batch, saving: Number(single) / Number(batch), proof: proof.length, verifyGas });
  }
  const fmt = x => Number(x).toLocaleString("en-US");
  const md = [
    `Deployment: ${fmt(deployGas)} gas. Local Ganache measurement, solc 0.8.24, optimizer 200 runs.`, "",
    "| Files (N) | N x registerDocument (gas) | 1 x registerBatch (gas) | Saving | Proof size (hashes) | verifyInBatch (gas, free as a call) |",
    "| ---: | ---: | ---: | ---: | ---: | ---: |",
    ...rows.map(r => `| ${r.N} | ${fmt(r.single)} | ${fmt(r.batch)} | ${r.saving.toFixed(1)}x | ${r.proof} | ${fmt(r.verifyGas)} |`),
  ].join("\n");
  console.log(md);
  fs.writeFileSync(path.join(__dirname, "../docs/gas-report.md"), "# Gas comparison\n\n" + md + "\n");
})();
