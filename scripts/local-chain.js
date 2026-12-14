// Local test blockchain for development: node scripts/local-chain.js
// Starts Ganache on http://127.0.0.1:8545 (chain id 1337), deploys ResearchNotary and prints
// the contract address plus test accounts you can import into MetaMask.
const ganache = require("ganache"), { ethers } = require("ethers");
const { abi, bytecode } = require("../build/ResearchNotary.json");
const MNEMONIC = "test test test test test test test test test test test junk";
(async () => {
  const server = ganache.server({ chain: { chainId: 1337 }, wallet: { mnemonic: MNEMONIC, totalAccounts: 3 }, logging: { quiet: true } });
  await server.listen(8545);
  const provider = new ethers.JsonRpcProvider("http://127.0.0.1:8545");
  const signer = await provider.getSigner(0);
  const c = await (await new ethers.ContractFactory(abi, bytecode, signer).deploy()).waitForDeployment();
  console.log("Ganache running on http://127.0.0.1:8545  (chain id 1337)");
  console.log("ResearchNotary deployed at:", await c.getAddress());
  console.log("\nTest accounts (import a private key into MetaMask, network RPC http://127.0.0.1:8545, chain id 1337):");
  for (let i = 0; i < 3; i++) {
    const w = ethers.HDNodeWallet.fromPhrase(MNEMONIC, undefined, `m/44'/60'/0'/0/${i}`);
    console.log(`  ${w.address}  key ${w.privateKey}`);
  }
})();
