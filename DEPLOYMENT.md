# Deployment Switchboard

This repo supports quick switching between Netlify and Cloudflare Pages with a single command.

## One-time setup

### Netlify
- Get a Netlify access token and set an environment variable:
  - PowerShell: `$env:NETLIFY_AUTH_TOKEN="<token>"`
- The site ID is already embedded in `package.json` for production deploys.

### Cloudflare Pages
- Create a Pages project (once) in the Cloudflare dashboard.
- For Git integration, choose the `main` production branch and use these build settings:
  - Build command: `npm ci && npm run build`
  - Build output directory: `dist`
  - Root directory: leave blank
- Pages automatically deploys the `functions/` directory as server-side API endpoints, including `/api/payment-link`, `/api/webhook`, `/api/whatsapp-send-order`, and `/api/youpi-webhook`.
- Set this environment variable to your project name:
  - PowerShell: `$env:CF_PAGES_PROJECT_NAME="opticalhut"`
- For a CLI deploy, authenticate with `npx wrangler login`, or set a restricted `CLOUDFLARE_API_TOKEN` outside the repository. The token needs Cloudflare Pages edit permission for the target account.
- In **Settings → Environment variables**, set the runtime secrets used by the Pages Functions (production and preview as appropriate):
  - `SUPABASE_URL`
  - `SUPABASE_SERVICE_ROLE_KEY`
  - `YOUPI_API_BASE_URL`, `YOUPI_MERCHANT_ID`, `YOUPI_MERCHANT_KEY`, `YOUPI_WEBHOOK_SECRET` (if Youpi payments are enabled)
  - `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_WEBHOOK_VERIFY_TOKEN` (if WhatsApp is enabled)
  - Optional: `WHATSAPP_GRAPH_VERSION`, `WHATSAPP_TEMPLATE_NAME`, `WHATSAPP_TEMPLATE_LANG`
- Client-side `VITE_*` values are embedded into the public JavaScript at build time. Only place public values there, such as the Supabase URL and anon key; never put service-role, payment, WhatsApp, or Cloudflare tokens in `VITE_*` variables.

## Deploy commands

### Netlify
- Build + deploy: `npm run deploy:netlify:build`
- Deploy only (uses existing `dist`): `npm run deploy:netlify`
- Branch / preview deploy (recommended for testing): `npx -y node@20 ./node_modules/netlify-cli/bin/run.js deploy --dir=dist --site 2d8d6e80-2865-4794-a181-5fd0f1f4635c --alias <branch-name>`

### Cloudflare Pages
- Build + deploy: `npm run deploy:cf:build`
- Deploy only (uses existing `dist`): `npm run deploy:cf`
- Build + deploy with snapshot for rollback: `npm run deploy:cf:build:snapshot`
- Roll back to latest snapshot: `npm run deploy:cf:snapshot`
- Roll back to a specific snapshot: `npm run deploy:cf:snapshot -- <snapshot-folder-name>`
- Branch / preview deploy (recommended for testing): `npx -y wrangler@latest pages deploy dist --project-name <project-name> --branch <branch-name>`

## One-command switch (few clicks away)
- Set provider once:
  - Netlify: `$env:DEPLOY_PROVIDER="netlify"`
  - Cloudflare: `$env:DEPLOY_PROVIDER="cf"`
- Then run: `npm run deploy:active`

## Switching providers quickly
1. Run the provider deploy command you want.
2. Point your DNS to the active provider (Cloudflare Pages or Netlify) in your DNS manager.
3. Verify the site and repeat if you need to switch back.

## Notes
- Both providers use the same build output directory: `dist`.
- Keep `netlify.toml` for Netlify builds and routing. Cloudflare Pages will ignore it.
- For SPA routing on Cloudflare Pages, add a `_redirects` or `_routes.json` if needed.
- Snapshots are saved to `deployments/` and can be re-deployed at any time.
- Static caching headers are defined in `public/_headers` for Cloudflare Pages.
- Image compression runs during build via `vite-plugin-imagemin` (no effect on local dev).
