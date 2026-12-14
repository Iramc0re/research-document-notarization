// Deploy ResearchNotary to the Sepolia testnet.
// 1. cp .env.example .env and fill in SEPOLIA_RPC_URL and PRIVATE_KEY (a test wallet with Sepolia ETH only!)
// 2. npm run compile && npm run deploy:sepolia
// Prints the contract address and the Etherscan link, and saves deployments/sepolia.json.
// (You can also deploy from Remix with "Injected Provider - MetaMask", or with the "Deploy new" button in the web app.)
require("dotenv").config();
const fs = require("fs"), path = require("path"), { ethers } = require("ethers");
const { abi, bytecode } = require("../build/ResearchNotary.json");
(async () => {
  const { SEPOLIA_RPC_URL, PRIVATE_KEY } = process.env;
  if (!SEPOLIA_RPC_URL || !PRIVATE_KEY) throw new Error("Set SEPOLIA_RPC_URL and PRIVATE_KEY in .env");
  const provider = new ethers.JsonRpcProvider(SEPOLIA_RPC_URL);
  const { chainId } = await provider.getNetwork();
  if (chainId !== 11155111n) throw new Error(`RPC is chain ${chainId}, expected Sepolia (11155111)`);
  const wallet = new ethers.Wallet(PRIVATE_KEY, provider);
  console.log("Deployer:", wallet.address, "balance:", ethers.formatEther(await provider.getBalance(wallet.address)), "SepoliaETH");
  const c = await new ethers.ContractFactory(abi, bytecode, wallet).deploy();
  console.log("Tx:", `https://sepolia.etherscan.io/tx/${c.deploymentTransaction().hash}`);
  await c.waitForDeployment();
  const address = await c.getAddress();
  console.log("ResearchNotary deployed at", address, `\nhttps://sepolia.etherscan.io/address/${address}`);
  fs.mkdirSync(path.join(__dirname, "../deployments"), { recursive: true });
  fs.writeFileSync(path.join(__dirname, "../deployments/sepolia.json"), JSON.stringify({ address, tx: c.deploymentTransaction().hash, deployer: wallet.address, date: new Date().toISOString() }, null, 2));
})().catch(e => { console.error(e.message); process.exit(1); });
