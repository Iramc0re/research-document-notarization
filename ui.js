/* Presentation-only effects for the landing page (no blockchain logic here). */
(() => {
  const $ = id => document.getElementById(id);
  const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;

  // ---------------------------------------------------- ticker: duplicate for a seamless loop
  const track = document.querySelector(".ticker-track");
  [...track.children].forEach(t => {
    const c = t.cloneNode(true); c.setAttribute("aria-hidden", "true");
    c.querySelectorAll("[id]").forEach(e => { e.classList.add("mirror-" + e.id); e.removeAttribute("id"); });
    track.appendChild(c);
  });

  // ---------------------------------------------------- nav shadow on scroll
  const nav = $("nav");
  const onScroll = () => nav.classList.toggle("scrolled", scrollY > 24);
  addEventListener("scroll", onScroll, { passive: true }); onScroll();

  // ---------------------------------------------------- rotating hero word
  const words = ["prove", "protect", "verify", "timestamp"];
  let wi = 0;
  function setWord(w) {
    const el = $("rotWord"); el.innerHTML = "";
    [...w].forEach((ch, i) => {
      const s = document.createElement("span");
      s.className = "ch"; s.textContent = ch; s.style.animationDelay = i * 45 + "ms";
      el.appendChild(s);
    });
  }
  setWord(words[0]);
  if (!reduce) setInterval(() => setWord(words[++wi % words.length]), 2600);

  // ---------------------------------------------------- dotted sphere
  const cv = $("sphere"), ctx = cv.getContext("2d");
  const pts = [];
  const N = 900, golden = Math.PI * (3 - Math.sqrt(5));
  for (let i = 0; i < N; i++) {
    const y = 1 - (i / (N - 1)) * 2, r = Math.sqrt(1 - y * y), t = golden * i;
    pts.push([Math.cos(t) * r, y, Math.sin(t) * r]);
  }
  let W, H, dpr, angle = 0, mx = 0, my = 0;
  function size() {
    dpr = Math.min(devicePixelRatio || 1, 2);
    W = cv.clientWidth; H = cv.clientHeight;
    cv.width = W * dpr; cv.height = H * dpr; ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }
  addEventListener("resize", size); size();
  addEventListener("pointermove", e => { mx = e.clientX / innerWidth - .5; my = e.clientY / innerHeight - .5; }, { passive: true });
  function draw() {
    ctx.clearRect(0, 0, W, H);
    const R = Math.min(W, H) * 0.42, cx = W * (W > 900 ? 0.72 : 0.5), cy = H * 0.48;
    const a = angle + mx * 0.6, tilt = -0.35 + my * 0.4;
    const ca = Math.cos(a), sa = Math.sin(a), ct = Math.cos(tilt), st = Math.sin(tilt);
    for (const [x, y, z] of pts) {
      const x1 = x * ca - z * sa, z1 = x * sa + z * ca;
      const y2 = y * ct - z1 * st, z2 = y * st + z1 * ct;
      const depth = (z2 + 1) / 2;                       // 0 back … 1 front
      ctx.fillStyle = `rgba(20,20,18,${0.06 + depth * 0.5})`;
      const s = 0.6 + depth * 1.5;
      ctx.fillRect(cx + x1 * R, cy + y2 * R, s, s);
    }
    angle += 0.0025;
    if (!reduce) requestAnimationFrame(draw);
  }
  draw();

  // ---------------------------------------------------- process steps + code
  const CODE = [
    { name: "hash.js", status: "Hashing in browser", code:
`// The file never leaves your computer
const buf    = await file.arrayBuffer();
const digest = await crypto.subtle.digest("SHA-256", buf);
const hash   = ethers.hexlify(new Uint8Array(digest));

console.log(hash);
// 0x9f86d081884c7d659a2feaa0c55ad015…` },
    { name: "ResearchNotary.sol", status: "Stored on Sepolia", code:
`function registerDocument(bytes32 docHash, string calldata title)
    external
{
    // reverts AlreadyRegistered if the hash exists
    _register(docHash, msg.sender, uint64(block.timestamp),
              uint64(block.number), bytes32(0), Kind.Single, 1, title);
}` },
    { name: "verify.js", status: "Free read-only call", code:
`const ok = await notary.verifyDocument(hash);     // view, no gas
if (ok) {
  const owner = await notary.getOwner(hash);
  const time  = await notary.getTimestamp(hash);
  console.log("✓ unchanged, registered by", owner, "at", time);
} else console.log("✗ not registered, or the file was modified");` },
  ];
  const steps = [...document.querySelectorAll(".step")];
  let cur = 0, timer, typer;
  function typeCode(txt) {
    clearInterval(typer);
    const pre = $("codeBody"); let i = 0;
    if (reduce) { pre.textContent = txt; return; }
    typer = setInterval(() => { i += 3; pre.textContent = txt.slice(0, i); if (i >= txt.length) clearInterval(typer); }, 16);
  }
  function go(n) {
    cur = n;
    steps.forEach((s, i) => s.classList.toggle("active", i === n));
    $("codeName").textContent = CODE[n].name; $("codeStatus").textContent = CODE[n].status;
    typeCode(CODE[n].code);
    clearTimeout(timer); timer = setTimeout(() => go((cur + 1) % steps.length), 6000);
  }
  steps.forEach((s, i) => s.onclick = () => go(i));
  go(0);

  // ---------------------------------------------------- use-case carousel
  const ucs = [...document.querySelectorAll(".uc")]; let ui = 0, ucTimer;
  function showUc(n) {
    ui = (n + ucs.length) % ucs.length;
    ucs.forEach((u, i) => u.classList.toggle("active", i === ui));
    $("ucCount").textContent = `${String(ui + 1).padStart(2, "0")} / ${String(ucs.length).padStart(2, "0")}`;
    clearTimeout(ucTimer); ucTimer = setTimeout(() => showUc(ui + 1), 7000);
  }
  $("ucPrev").onclick = () => showUc(ui - 1); $("ucNext").onclick = () => showUc(ui + 1);
  showUc(0);

  // ---------------------------------------------------- install tabs
  const REPO = "https://github.com/Iramc0re/research-document-notarization";
  const PM = {
    npm: ["npm install", "npm test        # compile + 12 contract tests", "npm run chain   # local Ganache + deploy", "npm start       # web app on :8080"],
    yarn: ["yarn install", "yarn test       # compile + 12 contract tests", "yarn chain      # local Ganache + deploy", "yarn start      # web app on :8080"],
    pnpm: ["pnpm install", "pnpm test       # compile + 12 contract tests", "pnpm chain      # local Ganache + deploy", "pnpm start      # web app on :8080"],
  };
  let pm = "npm";
  function showPm(k) {
    pm = k;
    document.querySelectorAll("[data-pm]").forEach(b => b.classList.toggle("active", b.dataset.pm === k));
    $("pmBody").innerHTML = [`<span class="c">$</span> git clone ${REPO}.git`, `<span class="c">$</span> cd research-document-notarization`,
      ...PM[k].map(l => `<span class="c">$</span> ` + l.replace(/(#.*)$/, '<span class="cm">$1</span>'))].join("\n");
  }
  document.querySelectorAll("[data-pm]").forEach(b => b.onclick = () => showPm(b.dataset.pm));
  showPm("npm");
  $("copyCmd").onclick = async () => {
    const text = [`git clone ${REPO}.git`, "cd research-document-notarization", ...PM[pm].map(l => l.replace(/\s+#.*$/, ""))].join("\n");
    try { await navigator.clipboard.writeText(text); $("copyCmd").textContent = "Copied"; } catch { $("copyCmd").textContent = "Select & copy"; }
    setTimeout(() => $("copyCmd").textContent = "Copy", 1800);
  };

  // ---------------------------------------------------- reveal on scroll
  const io = new IntersectionObserver(es => es.forEach(e => { if (e.isIntersecting) { e.target.classList.add("in"); io.unobserve(e.target); } }), { threshold: 0.12 });
  document.querySelectorAll(".section > .wrap > h2, .metrics-head h2, .two-col h2, .feat, .metric, .sec-card, #how-it-works .code-card").forEach(el => { el.classList.add("reveal"); io.observe(el); });
})();
