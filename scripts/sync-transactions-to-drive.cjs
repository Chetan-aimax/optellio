const fs = require("node:fs");
const path = require("node:path");
const { createClient } = require("@supabase/supabase-js");
const { google } = require("googleapis");

const CANONICAL_FILE_NAME = "optillio-transactions-source-of-truth.csv";
const IST_TIMEZONE = "Asia/Kolkata";
const MAX_PAGE_SIZE = 1000;

const requiredEnv = (name) => {
  const value = process.env[name];
  if (!value || !String(value).trim()) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return String(value).trim();
};

const optionalEnv = (...names) => {
  for (const name of names) {
    const value = process.env[name];
    if (value != null && String(value).trim()) return String(value).trim();
  }
  return "";
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const withRetry = async (label, fn, maxAttempts = 3) => {
  let attempt = 0;
  let lastErr;
  while (attempt < maxAttempts) {
    try {
      return await fn();
    } catch (e) {
      lastErr = e;
      attempt += 1;
      if (attempt >= maxAttempts) break;
      const delay = 500 * 2 ** (attempt - 1);
      console.warn(`${label} failed attempt ${attempt}/${maxAttempts}: ${e?.message || e}`);
      await sleep(delay);
    }
  }
  throw lastErr;
};

const csvEscape = (value) => {
  const raw = value == null ? "" : String(value);
  if (raw.includes('"') || raw.includes(",") || raw.includes("\n")) {
    return `"${raw.replace(/"/g, '""')}"`;
  }
  return raw;
};

const toCsv = (rows) => {
  const headers = [
    "log_id",
    "order_id",
    "order_number",
    "store_id",
    "customer_name",
    "customer_phone",
    "event_type",
    "payment_id",
    "payment_type",
    "payment_mode",
    "amount",
    "payment_timestamp",
    "created_by",
    "created_by_user_id",
    "note",
    "logged_at",
  ];
  const lines = [headers.join(",")];
  for (const row of rows) {
    lines.push(headers.map((h) => csvEscape(row[h])).join(","));
  }
  return `${lines.join("\n")}\n`;
};

const resolvePrivateKey = (raw) => {
  const v = String(raw || "").replace(/\\n/g, "\n").trim();
  if (v.includes("BEGIN PRIVATE KEY") || v.includes("BEGIN RSA PRIVATE KEY")) return v;
  const decoded = Buffer.from(v, "base64").toString("utf8").trim();
  if (decoded.includes("BEGIN PRIVATE KEY") || decoded.includes("BEGIN RSA PRIVATE KEY")) {
    return decoded;
  }
  throw new Error("GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY is invalid.");
};

const getIstDate = () => {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: IST_TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date());
  const y = parts.find((p) => p.type === "year")?.value || "0000";
  const m = parts.find((p) => p.type === "month")?.value || "00";
  const d = parts.find((p) => p.type === "day")?.value || "00";
  return `${y}-${m}-${d}`;
};

const fetchTransactionLogs = async (supabase, maxRows) => {
  const all = [];
  let page = 0;
  while (true) {
    const from = page * MAX_PAGE_SIZE;
    const to = from + MAX_PAGE_SIZE - 1;
    const { data, error } = await supabase
      .from("transaction_logs")
      .select("*")
      .order("createdat", { ascending: false })
      .range(from, to);
    if (error) throw error;
    if (!data || data.length === 0) break;
    for (const row of data) {
      all.push({
        log_id: row.id,
        order_id: row.orderid,
        order_number: row.ordernumber,
        store_id: row.storeid,
        customer_name: row.customername,
        customer_phone: row.customerphone,
        event_type: row.eventtype,
        payment_id: row.paymentid,
        payment_type: row.type,
        payment_mode: row.mode,
        amount: row.amount,
        payment_timestamp: row.paymenttimestamp,
        created_by: row.createdby,
        created_by_user_id: row.createdbyuserid,
        note: row.note,
        logged_at: row.createdat,
      });
      if (all.length >= maxRows) break;
    }
    if (all.length >= maxRows || data.length < MAX_PAGE_SIZE) break;
    page += 1;
  }
  return all;
};

const validateDriveFolder = async (drive, folderId) => {
  const result = await withRetry("drive.files.get(folder)", async () =>
    drive.files.get({
      fileId: folderId,
      fields: "id,name,mimeType,capabilities(canAddChildren)",
      supportsAllDrives: true,
    })
  );
  const canAddChildren = result?.data?.capabilities?.canAddChildren;
  if (canAddChildren === false) {
    throw new Error("Service account cannot write to configured Drive folder.");
  }
};

const upsertDriveFile = async (drive, folderId, filePath, fileName) => {
  const localSize = fs.statSync(filePath).size;
  const createMedia = () => ({
    mimeType: "text/csv",
    body: fs.createReadStream(filePath),
  });
  const q = [`'${folderId}' in parents`, `name = '${fileName.replace(/'/g, "\\'")}'`, "trashed = false"].join(" and ");
  const list = await withRetry("drive.files.list", async () =>
    drive.files.list({
      q,
      fields: "files(id,name,modifiedTime)",
      orderBy: "modifiedTime desc",
      pageSize: 100,
      supportsAllDrives: true,
      includeItemsFromAllDrives: true,
    })
  );
  const files = list.data.files || [];
  if (files.length > 0) {
    await withRetry("drive.files.update", async () =>
      drive.files.update({
        fileId: files[0].id,
        media: createMedia(),
        supportsAllDrives: true,
      })
    );
    return { fileId: files[0].id, localSize, mode: "updated" };
  }
  const created = await withRetry("drive.files.create", async () =>
    drive.files.create({
      requestBody: { name: fileName, parents: [folderId], mimeType: "text/csv" },
      media: createMedia(),
      fields: "id",
      supportsAllDrives: true,
    })
  );
  return { fileId: created.data.id, localSize, mode: "created" };
};

const verifyDriveSize = async (drive, fileId, expectedSize, label) => {
  const res = await withRetry(`drive.files.get(${label})`, async () =>
    drive.files.get({ fileId, fields: "size", supportsAllDrives: true })
  );
  const size = res?.data?.size == null ? null : Number.parseInt(res.data.size, 10);
  if (size != null && size !== expectedSize) {
    throw new Error(`${label} upload size mismatch: local=${expectedSize}, drive=${size}`);
  }
};

async function run() {
  const supabaseUrl = requiredEnv("SUPABASE_URL");
  const supabaseKey = requiredEnv("SUPABASE_SERVICE_ROLE_KEY");
  const folderId = requiredEnv("GOOGLE_DRIVE_FOLDER_ID");
  const email = requiredEnv("GOOGLE_SERVICE_ACCOUNT_EMAIL");
  const privateKey = resolvePrivateKey(requiredEnv("GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY"));
  const maxRows = Number.parseInt(optionalEnv("MAX_EXPORT_ROWS") || "50000", 10);

  const supabase = createClient(supabaseUrl, supabaseKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const auth = new google.auth.JWT({
    email,
    key: privateKey,
    scopes: ["https://www.googleapis.com/auth/drive"],
  });
  const drive = google.drive({ version: "v3", auth });

  await validateDriveFolder(drive, folderId);
  const rows = await fetchTransactionLogs(supabase, Number.isFinite(maxRows) ? maxRows : 50000);
  if (!rows.length) {
    throw new Error("transaction_logs has 0 rows. Refusing to overwrite Drive source-of-truth with empty file.");
  }

  const csv = toCsv(rows);
  if (!csv || Buffer.byteLength(csv, "utf8") <= 0) {
    throw new Error("CSV output empty. Aborting.");
  }

  const outDir = path.resolve(optionalEnv("BACKUP_OUTPUT_DIR") || path.join(process.cwd(), "backup-output"));
  if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true });

  const latestPath = path.join(outDir, CANONICAL_FILE_NAME);
  const dailyName = `optillio-transactions-source-of-truth-${getIstDate()}.csv`;
  const dailyPath = path.join(outDir, dailyName);

  fs.writeFileSync(latestPath, csv, "utf8");
  fs.writeFileSync(dailyPath, csv, "utf8");

  const latest = await upsertDriveFile(drive, folderId, latestPath, CANONICAL_FILE_NAME);
  const daily = await upsertDriveFile(drive, folderId, dailyPath, dailyName);
  await verifyDriveSize(drive, latest.fileId, latest.localSize, "latest");
  await verifyDriveSize(drive, daily.fileId, daily.localSize, "daily");

  console.log(`Drive source-of-truth synced. rows=${rows.length} latest=${latest.fileId} daily=${daily.fileId}`);
  console.log(`Latest file: https://drive.google.com/file/d/${latest.fileId}/view`);
  console.log(`Daily file: https://drive.google.com/file/d/${daily.fileId}/view`);
}

if (require.main === module) {
  run().catch((error) => {
    console.error("Transaction source-of-truth sync failed:", error?.message || error);
    if (error?.stack) console.error(error.stack);
    process.exit(1);
  });
}

