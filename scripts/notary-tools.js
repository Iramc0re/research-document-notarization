// Off-chain helpers: SHA-256 of a file, Merkle tree + proofs, commit-reveal commitment.
// Usage:
//   node scripts/notary-tools.js hash <file>
//   node scripts/notary-tools.js batch <file1> <file2> ...      (prints root and a proof per file)
//   node scripts/notary-tools.js commit <docHash> <yourAddress>  (prints a random salt and the commitment)
const fs = require("fs"), crypto = require("crypto");
const { keccak256, solidityPacked, hexlify, randomBytes, AbiCoder } = require("ethers");

const sha256File = f => "0x" + crypto.createHash("sha256").update(fs.readFileSync(f)).digest("hex");
// Leaf encoding matches OpenZeppelin StandardMerkleTree / ResearchNotary.batchLeaf: keccak256(keccak256(abi.encode(h)))
const leaf = h => keccak256(keccak256(AbiCoder.defaultAbiCoder().encode(["bytes32"], [h])));
const pair = (a, b) => (BigInt(a) < BigInt(b) ? keccak256(solidityPacked(["bytes32", "bytes32"], [a, b]))
                                              : keccak256(solidityPacked(["bytes32", "bytes32"], [b, a])));

function buildTree(fileHashes) {
  let level = fileHashes.map(leaf); const levels = [level];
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
    const sib = index ^ 1;
    if (sib < levels[l].length) proof.push(levels[l][sib]);
    index >>= 1;
  }
  return proof;
}
const commitment = (docHash, addr, salt) => keccak256(solidityPacked(["bytes32", "address", "bytes32"], [docHash, addr, salt]));

module.exports = { sha256File, buildTree, proofFor, commitment, leaf };

if (require.main === module) {
  const [cmd, ...args] = process.argv.slice(2);
  if (cmd === "hash") console.log(sha256File(args[0]));
  else if (cmd === "batch") {
    const hashes = args.map(sha256File), levels = buildTree(hashes);
    console.log("Merkle root:", levels.at(-1)[0], "files:", hashes.length);
    hashes.forEach((h, i) => console.log(`\n${args[i]}\n  fileHash: ${h}\n  proof: ${JSON.stringify(proofFor(levels, i))}`));
  } else if (cmd === "commit") {
    const salt = hexlify(randomBytes(32));
    console.log("salt (keep secret until reveal):", salt, "\ncommitment:", commitment(args[0], args[1], salt));
  } else console.log("commands: hash <file> | batch <files...> | commit <docHash> <address>");
}
