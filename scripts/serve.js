// Tiny static server for the front end: node scripts/serve.js  ->  http://localhost:8080
// (MetaMask does not inject into file:// pages, so open the app over http://localhost.)
const http = require("http"), fs = require("fs"), path = require("path");
const root = path.join(__dirname, "../frontend"), port = process.env.PORT || 8080;
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".png": "image/png" };
http.createServer((req, res) => {
  const p = path.normalize(decodeURIComponent(req.url.split("?")[0])).replace(/^([/\\])+/, "");
  const file = path.join(root, p || "index.html");
  if (!file.startsWith(root)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); return res.end("Not found"); }
    res.writeHead(200, { "Content-Type": types[path.extname(file)] || "application/octet-stream" }); res.end(data);
  });
}).listen(port, () => console.log(`ResearchNotary UI on http://localhost:${port}`));
