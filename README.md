# OPTILLIO

Independent OPTILLIO optical-store management application. This clone has no connection to the original application's database, credentials, payment QR, Drive folder, or deployment.

## Run Locally

**Prerequisites:**  Node.js


1. Install dependencies:
   `npm install`
2. Copy `.env.example` to `.env.local`, then set `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` from your new Supabase project.
3. Install the database from scratch using [supabase/SQL_SETUP_GUIDE.md](supabase/SQL_SETUP_GUIDE.md). New orders begin at `OPT-ORD-000001`.
4. Run the app:
   `npm run dev`

## Optional integrations

The Drive backup scripts, WhatsApp API, YOUPI payment links, and UPI QR are deliberately unconfigured. Add new credentials only through environment variables for the new OPTILLIO deployment.

To run the optional order export/upload script after configuring it:

`npm run sync:orders:drive`

## WhatsApp Business API (Order Auto-Send)

Order creation now triggers a secure server-side WhatsApp send via Cloudflare Pages Function:
`/api/whatsapp-send-order`

Set these environment variables in Cloudflare Pages project settings:

- `WHATSAPP_ACCESS_TOKEN`
- `WHATSAPP_PHONE_NUMBER_ID`
- `WHATSAPP_GRAPH_VERSION` (optional, default: `v21.0`)
- `WHATSAPP_TEMPLATE_NAME` (optional but recommended for business-initiated sends)
- `WHATSAPP_TEMPLATE_LANG` (optional, default: `en`)

Recommended production template body placeholders (9 vars):
`{{1}}` customer name
`{{2}}` store name
`{{3}}` order number
`{{4}}` status
`{{5}}` direct tracking URL
`{{6}}` customer login URL
`{{7}}` phone
`{{8}}` order reference
`{{9}}` store name

Important: do not put WhatsApp access tokens in frontend `VITE_` variables.
# Staff/Admin IP Allowlist

You can restrict staff/admin login to store Wi-Fi public IPs (or CIDR ranges).

Set env var:

`VITE_LOGIN_IP_ALLOWLIST=1.2.3.4,5.6.7.0/24`

Notes:
- Applies to staff/admin login only.
- Customer login is not blocked by this rule.
- If allowlist is empty, IP restriction is skipped.
