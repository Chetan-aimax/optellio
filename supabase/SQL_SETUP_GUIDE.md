# OPTILLIO database setup

Use a **new, empty Supabase project**. This clone deliberately does not share the former app's database, credentials, Google Drive folder, payment configuration, or UPI QR.

## One-paste setup (recommended)

In the Supabase SQL Editor, paste and run the complete contents of
`OPTILLIO_COMPLETE_SETUP.sql`. It contains `supabase_schema.sql` followed by
every migration below in the required order. It is intended only for a fresh
project: the base schema drops existing OPTILLIO tables.

Do not also run the individual files after the complete setup script.

## Individual files

In the Supabase SQL Editor, run the following files in this exact order. Copy the complete contents of one file, run it successfully, and then continue to the next one.

1. `../supabase_schema.sql`
2. `migrations/20260803000000_immutable_order_invoice_numbers.sql`
3. `migrations/20260804000000_add_order_delivery_stamp_columns.sql`
4. `migrations/20260807000000_invoice_numbers_at_issue.sql`
5. `migrations/20260919000000_enable_realtime_for_live_tables.sql`
6. `migrations/20260920000000_add_inventory_label_fields.sql`
7. `migrations/20261031000000_atomic_order_payments.sql`
8. `migrations/20261031010000_individual_lens_job_tracking.sql`
9. `migrations/20261031020000_force_new_lens_job_tracking.sql`
10. `migrations/20261031030000_inventory_barcode_print_tracking.sql`
11. `migrations/20261106000000_job_cover_unit_tracking.sql`
12. `migrations/20261114000000_single_pair_plain_job_code.sql`

The schema seeds one editable initial account: `OPTILLIO Admin` at store `OPTILLIO`, with phone `0000000000`. Change it in the `users` table before operational use.

Order numbers are created by the `next_order_number()` database function and begin at `OPT-ORD-000001`. Do not manually edit `ordernumber`; the migrations enforce immutability.

After the SQL is installed, copy `.env.example` to `.env.local` and set the new project's URL and anon key. For server-side payment links and backup scripts, set their documented environment variables in your hosting provider; no previous app credentials are included in this clone.
