const fs = require("fs");
const path = require("path");

const sourceFile = path.join(__dirname, "..", "node_modules", "peerjs", "dist", "peerjs.min.js");
const vendorDir = path.join(__dirname, "..", "vendor");
const targetFile = path.join(vendorDir, "peerjs.min.js");

if (!fs.existsSync(sourceFile)) {
  throw new Error(`Missing PeerJS client bundle: ${sourceFile}`);
}

fs.mkdirSync(vendorDir, { recursive: true });
fs.copyFileSync(sourceFile, targetFile);
