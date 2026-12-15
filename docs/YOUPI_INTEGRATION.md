# YOUPI payment-link integration

OPTILLIO creates payment links from the **Order Hub**. Staff and administrators can choose an amount up to the current outstanding balance and whether it is an advance or balance payment. The generated checkout URL is saved in the order's existing `billing` JSON, so it is immediately shown in the customer portal.

## Required server environment variables

Set these in the Cloudflare Pages project that serves this app. Never expose the merchant key or webhook secret in a `VITE_` variable.

```text
SUPABASE_URL=https://<project>.supabase.co
SUPABASE_SERVICE_ROLE_KEY=<Supabase service-role key>
YOUPI_API_BASE_URL=https://pay.example.com
YOUPI_MERCHANT_ID=<YOUPI merchant UUID>
YOUPI_MERCHANT_KEY=<YOUPI merchant API key>
YOUPI_WEBHOOK_SECRET=<the merchant webhook secret configured in YOUPI>
```

In the YOUPI merchant configuration, point the webhook to:

```text
https://<your-optillio-domain>/api/youpi-webhook
```

The webhook verifies the YOUPI HMAC over the raw request body, deduplicates the gateway `paymentId`, and only then adds a `UPI` payment to the OPTILLIO order ledger. It also records the UTR when YOUPI supplies one.

## Operational notes

- The payment-link endpoint is a Cloudflare Pages Function at `/api/payment-link`; the webhook is `/api/youpi-webhook`.
- The endpoint calculates the current balance again on the server. The browser cannot choose a larger amount or access the merchant key.
- The YOUPI repository labels the project experimental and says it is not a certified, audited, or production-ready payment gateway. Use a reviewed, compliant payment provider for production unless your own security, banking, legal, and reconciliation review approves this deployment.
