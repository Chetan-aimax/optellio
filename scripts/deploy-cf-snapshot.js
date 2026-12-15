const fs = require("node:fs");
const path = require("node:path");
const { execSync } = require("node:child_process");

const project = (process.env.CF_PAGES_PROJECT_NAME || "").trim();
if (!project) {
  console.error("CF_PAGES_PROJECT_NAME is not set.");
  process.exit(1);
}

const snapshotsRoot = path.join(process.cwd(), "deployments");
if (!fs.existsSync(snapshotsRoot)) {
  console.error("No deployments folder found. Create a snapshot first.");
  process.exit(1);
}

const arg = process.argv[2];
let snapshotDir = arg ? path.join(snapshotsRoot, arg) : "";

if (!snapshotDir || !fs.existsSync(snapshotDir)) {
  const entries = fs
    .readdirSync(snapshotsRoot, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();

  if (entries.length === 0) {
    console.error("No snapshots available in deployments/");
    process.exit(1);
  }

  snapshotDir = path.join(snapshotsRoot, entries[entries.length - 1]);
}

const cmd = `npx -y wrangler@latest pages deploy "${snapshotDir}" --project-name ${project} --commit-dirty=true`;
execSync(cmd, { stdio: "inherit" });
