// Browser end-to-end test of the web app with a stand-in for MetaMask that forwards to the local chain.
// Needs: npm run chain (terminal 1), npm start (terminal 2), npm i -D playwright && npx playwright install chromium
// Run: node test/e2e/ui.e2e.js   -> screenshots in docs/screenshots/local/
const { chromium } = require("playwright");
const path = require("path");
const F = p => path.join(__dirname, "fixtures", p), SS = path.join(__dirname, "../../docs/screenshots/local/");
const PROOF = path.join(require("os").tmpdir(), "notary-proof.json");
(async () => {
  require("fs").mkdirSync(SS, { recursive: true });
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  page.on("console", m => m.type() === "error" && console.log("console error:", m.text()));
  page.on("pageerror", e => console.log("page error:", e.message));
  await page.addInitScript(() => {
    let id = 0;
    const rpc = async (method, params = []) => {
      if (method === "eth_requestAccounts") method = "eth_accounts";
      if (method === "eth_signTypedData_v4" && typeof params[1] === "string") params = [params[0], JSON.parse(params[1])];
      const r = await fetch("http://127.0.0.1:8545", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }) });
      let j = await r.json();
      if (method === "eth_accounts" && !j.error) { const k = Number(localStorage.getItem("acct") || 0); j.result = [j.result[k]]; } if (j.error) { const e = new Error(j.error.message); e.code = j.error.code; e.data = j.error.data; throw e; } return j.result;
    };
    window.ethereum = { isMetaMask: true, request: ({ method, params }) => rpc(method, params), on() {} };
  });
  await page.goto("http://localhost:8080/?rpc=http://127.0.0.1:8545&contract=0x5FbDB2315678afecb367f032d93F642f64180aa3");
  await page.click("#connectBtn"); await page.waitForTimeout(800);
  await page.fill("#contractAddr", "0x5FbDB2315678afecb367f032d93F642f64180aa3"); await page.click("#useContractBtn"); await page.waitForTimeout(800);
  const step = async (name) => { await page.waitForTimeout(1200); await page.screenshot({ path: path.join(SS, name + ".png"), fullPage: true }); };
  const txt = async s => (await page.textContent(s)).replace(/\s+/g, " ").trim();

  await page.click("[data-tab=register]");
  await page.setInputFiles("#regFile", F("paper.txt")); await page.waitForTimeout(300);
  await page.click("#regBtn"); await page.waitForSelector("#regOut .ok, #regOut .bad"); await step("01_register");
  console.log("register:", await txt("#regOut"));
  await page.click("#regBtn"); await page.waitForSelector("#regOut .bad"); await step("02_duplicate");
  console.log("duplicate:", await txt("#regOut"));

  await page.click("[data-tab=verify]");
  await page.setInputFiles("#verFile", F("paper.txt")); await page.waitForTimeout(300); await page.click("#verBtn");
  await page.waitForSelector("#verOut .result"); await step("03_verify_ok"); console.log("verify:", await txt("#verOut"));
  await page.setInputFiles("#verFile", F("paper_modified.txt")); await page.waitForTimeout(300); await page.click("#verBtn");
  await page.waitForTimeout(800); await step("04_verify_modified"); console.log("verify modified:", await txt("#verOut"));

  const h1 = await page.inputValue("#verHash");
  await page.setInputFiles("#verFile", F("paper.txt")); await page.waitForTimeout(300);
  const orig = await page.inputValue("#verHash");
  await page.click("[data-tab=version]"); await page.fill("#verPrev", orig);
  await page.setInputFiles("#verNewFile", F("paper_v2.txt")); await page.waitForTimeout(300); await page.click("#verNewBtn");
  await page.waitForSelector("#verNewOut .ok, #verNewOut .bad"); await step("05_new_version"); console.log("version:", await txt("#verNewOut"));

  await page.click("[data-tab=batch]");
  await page.setInputFiles("#batchFiles", [F("paper.txt"), F("data.csv"), F("train.py"), F("model.bin")]); await page.waitForTimeout(500);
  await page.fill("#batchTitle", "Federated learning project bundle");
  await page.click("#batchBtn"); await page.waitForSelector("#batchOut .ok, #batchOut .bad"); console.log("batch:", await txt("#batchOut"));
  const [dl] = await Promise.all([page.waitForEvent("download"), page.click("#batchProofBtn")]);
  await dl.saveAs(PROOF);
  await page.setInputFiles("#proofFile", PROOF); await page.setInputFiles("#proofCheckFile", F("model.bin"));
  await page.click("#proofCheckBtn"); await page.waitForSelector("#proofOut .result"); await step("06_batch"); console.log("proof:", await txt("#proofOut"));
  require("fs").writeFileSync(F("model.bin"), "MODEL tampered");
  await page.setInputFiles("#proofCheckFile", F("model.bin")); await page.click("#proofCheckBtn"); await page.waitForTimeout(800);
  console.log("proof tampered:", await txt("#proofOut"));
  require("fs").writeFileSync(F("model.bin"), "MODEL\n");

  await page.click("[data-tab=commit]");
  await page.setInputFiles("#crFile", F("invention.txt")); await page.waitForTimeout(300);
  await page.click("#crCommitBtn"); await page.waitForSelector("#crOut .ok, #crOut .bad"); console.log("commit:", await txt("#crOut"));
  await fetch("http://127.0.0.1:8545",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({jsonrpc:"2.0",id:1,method:"evm_mine",params:[]})});
  await page.click("#crRevealBtn"); await page.waitForTimeout(1500); await step("07_commit_reveal"); console.log("reveal:", await txt("#crOut"));

  await page.click("[data-tab=model]");
  await page.setInputFiles("#mWeights", F("weights.pt")); await page.setInputFiles("#mData", F("dataset.csv")); await page.setInputFiles("#mCfg", F("config.yaml"));
  await page.waitForTimeout(400); await page.fill("#mCommit", "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678"); await page.fill("#mMetrics", "accuracy=0.94");
  await page.click("#mRegBtn"); await page.waitForSelector("#mOut .ok, #mOut .bad"); console.log("model reg:", await txt("#mOut"));
  await page.click("#mVerBtn"); await page.waitForTimeout(800); await step("09_model_verify"); console.log("model verify:", await txt("#mOut"));
  await page.setInputFiles("#mData", F("paper.txt")); await page.waitForTimeout(400); await page.click("#mVerBtn"); await page.waitForTimeout(800);
  console.log("model wrong data:", await txt("#mOut"));

  // co-author: account 1 signs, account 0 (owner) submits
  const owner = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266";
  await page.evaluate(() => localStorage.setItem("acct", "1")); await page.reload(); await page.click("#connectBtn"); await page.waitForTimeout(1200);
  await page.click("[data-tab=coauthor]"); await page.fill("#caSignHash", orig); await page.fill("#caSignOwner", owner);
  await page.click("#caSignBtn"); await page.waitForSelector("#caSignOut .result"); console.log("sign:", (await txt("#caSignOut")).slice(0, 120));
  const sig = await page.inputValue("#caSignOut textarea"); const co = await page.textContent("#account");
  const coFull = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";
  await page.evaluate(() => localStorage.setItem("acct", "0")); await page.reload(); await page.click("#connectBtn"); await page.waitForTimeout(1200);
  await page.click("[data-tab=coauthor]"); await page.fill("#caHash", orig); await page.fill("#caAddr", coFull); await page.fill("#caSig", sig);
  await page.click("#caAddBtn"); await page.waitForSelector("#caOut .ok, #caOut .bad"); await step("10_coauthor"); console.log("coauthor add:", await txt("#caOut"));
  await page.click("[data-tab=verify]"); await page.setInputFiles("#verFile", F("paper.txt")); await page.waitForTimeout(300); await page.click("#verBtn");
  await page.waitForTimeout(900); console.log("verify w/ coauthor:", await txt("#verOut"));

  await page.click("[data-tab=mine]"); await page.waitForTimeout(1500); await step("08_my_documents");
  console.log("mine rows:", await page.$$eval("#mineTable tbody tr", r => r.length), "total:", await txt("#totalDocs"));
  await browser.close();
})().catch(e => { console.error(e); process.exit(1); });
