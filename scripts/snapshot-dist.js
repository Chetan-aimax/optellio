const fs = require("node:fs");
const path = require("node:path");

const cwd = process.cwd();
const dist = path.join(cwd, "dist");

if (!fs.existsSync(dist)) {
  console.error("dist folder not found. Run the build first.");
  process.exit(1);
}

const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const snapshotsRoot = path.join(cwd, "deployments");
const snapshotDir = path.join(snapshotsRoot, stamp);

fs.mkdirSync(snapshotsRoot, { recursive: true });
fs.cpSync(dist, snapshotDir, { recursive: true });

console.log(`Snapshot created: ${snapshotDir}`);
