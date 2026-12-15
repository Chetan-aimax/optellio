const { execSync } = require("node:child_process");

const provider = (process.env.DEPLOY_PROVIDER || "").toLowerCase().trim();

const run = (cmd) => {
  execSync(cmd, { stdio: "inherit" });
};

if (!provider) {
  console.error("DEPLOY_PROVIDER is not set. Use 'netlify' or 'cf'.");
  process.exit(1);
}

if (provider === "netlify") {
  run("npm run deploy:netlify:build");
  process.exit(0);
}

if (provider === "cf") {
  if (!process.env.CF_PAGES_PROJECT_NAME) {
    console.error("CF_PAGES_PROJECT_NAME is not set.");
    process.exit(1);
  }
  run("npm run deploy:cf:build");
  process.exit(0);
}

console.error("Unknown DEPLOY_PROVIDER. Use 'netlify' or 'cf'.");
process.exit(1);
