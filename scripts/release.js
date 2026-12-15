const { execSync } = require("node:child_process");

const run = (cmd) => execSync(cmd, { stdio: "inherit" });
const read = (cmd) => execSync(cmd, { stdio: "pipe" }).toString().trim();

try {
  run("npm run build");
  run("npx -y wrangler@latest pages deploy dist --project-name opticalhut --commit-dirty=true");

  const status = read("git status --porcelain");
  if (status) {
    run("git add -A");
    const stamp = new Date().toISOString().replace("T", " ").replace(/\..+$/, "");
    run(`git commit -m "Release ${stamp}"`);
    run("git push");
  } else {
    console.log("No git changes to commit.");
  }
} catch (err) {
  console.error("Release failed.");
  process.exit(1);
}
