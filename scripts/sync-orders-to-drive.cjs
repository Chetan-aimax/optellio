const fs = require("node:fs");
const path = require("node:path");
const { createClient } = require("@supabase/supabase-js");
const { google } = require("googleapis");

const CSV_LATEST_FILE_NAME = "optillio-orders-latest.csv";
const MAX_PAGE_SIZE = 1000;
const IST_TIMEZONE = "Asia/Kolkata";
const ORDER_DATE_COLUMNS = ["createdat", "createdAt", "created_at"];
const DRIVE_FOLDER_MIME_TYPE = "application/vnd.google-apps.folder";
const DEFAULT_SUPABASE_URL = "";
const DEFAULT_GOOGLE_DRIVE_FOLDER_ID = "";
const DEFAULT_SUPABASE_ANON_KEY = "";

const optionalEnv = (...names) => {
  for (const name of names) {
    const value = process.env[name];
    if (value != null && String(value).trim()) {
      return String(value).trim();
    }
  }
  return "";
};

const parseBooleanEnv = (value) => /^(1|true|yes|on)$/i.test(String(value || "").trim());
const normalizeMultiline = (v) => String(v || "").replace(/\\n/g, "\n").trim();

const ensureDir = (dirPath) => {
  if (!fs.existsSync(dirPath)) {
    fs.mkdirSync(dirPath, { recursive: true });
  }
};

const toNumber = (value) => {
  const parsed = Number(value ?? 0);
  return Number.isFinite(parsed) ? parsed : 0;
};

const toPositiveInt = (value, fallback) => {
  const parsed = Number.parseInt(String(value ?? ""), 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
  return parsed;
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const withRetry = async (label, fn, maxAttempts = 3) => {
  let attempt = 0;
  let lastError;
  while (attempt < maxAttempts) {
    try {
      return await fn();
    } catch (error) {
      lastError = error;
      attempt += 1;
      if (attempt >= maxAttempts) break;
      const delayMs = 500 * 2 ** (attempt - 1);
      console.warn(
        `${label} failed (attempt ${attempt}/${maxAttempts}), retrying in ${delayMs}ms: ${error?.message || error}`
      );
      await sleep(delayMs);
    }
  }
  throw lastError;
};

const pick = (obj, keys, fallback = "") => {
  for (const key of keys) {
    if (obj && obj[key] != null) return obj[key];
  }
  return fallback;
};

const unwrapWrappingQuotes = (value) => {
  const trimmed = String(value ?? "").trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
};

const parseServiceAccountJson = (rawValue) => {
  const candidate = unwrapWrappingQuotes(rawValue);
  if (!candidate) return null;

  const tryParse = (input) => {
    try {
      const parsed = JSON.parse(input);
      return parsed && typeof parsed === "object" ? parsed : null;
    } catch {
      return null;
    }
  };

  const direct = tryParse(candidate);
  if (direct) return direct;

  // Allow service-account JSON passed as base64.
  const decoded = Buffer.from(candidate, "base64").toString("utf8").trim();
  if (!decoded || decoded === candidate) return null;
  return tryParse(decoded);
};

const toObject = (value) => {
  if (!value) return {};
  if (typeof value === "object") return value;
  if (typeof value === "string") {
    try {
      const parsed = JSON.parse(value);
      return parsed && typeof parsed === "object" ? parsed : {};
    } catch {
      return {};
    }
  }
  return {};
};

const getAdvancePaid = (billing) => {
  const payments = Array.isArray(billing?.payments) ? billing.payments : [];
  const fromPayments = payments
    .filter((p) => p?.type === "ADVANCE")
    .reduce((sum, p) => sum + toNumber(p?.amount), 0);

  if (fromPayments > 0) return fromPayments;
  return toNumber(billing?.advance);
};

const getProductSummary = (items) => {
  if (!Array.isArray(items) || items.length === 0) return "";
  return items
    .map((item) => {
      const name = String(item?.productName || "").trim();
      const qty = toNumber(item?.quantity) || 1;
      if (!name) return `Unnamed Item x${qty}`;
      return `${name} x${qty}`;
    })
    .join(" | ");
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
    "order_id",
    "order_number",
    "store_id",
    "created_at",
    "status",
    "customer_name",
    "customer_phone",
    "products",
    "actual_price_excluding_discount",
    "discount",
    "price",
    "advance_paid",
    "balance",
  ];

  const lines = [headers.join(",")];
  for (const row of rows) {
    const values = headers.map((key) => csvEscape(row[key]));
    lines.push(values.join(","));
  }
  return `${lines.join("\n")}\n`;
};

const assertNonEmptyExport = (rows, csvContent) => {
  if (parseBooleanEnv(optionalEnv("ALLOW_EMPTY_BACKUP"))) return;
  if (!Array.isArray(rows) || rows.length === 0) {
    throw new Error(
      "Refusing to create/upload empty backup: exported 0 orders. Set ALLOW_EMPTY_BACKUP=true only if this is intentional."
    );
  }
  if (!csvContent || Buffer.byteLength(csvContent, "utf8") <= 0) {
    throw new Error("Refusing to create/upload empty backup: CSV content is empty.");
  }
};

const getIstDateStamp = () => {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: IST_TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date());
  const year = parts.find((p) => p.type === "year")?.value || "0000";
  const month = parts.find((p) => p.type === "month")?.value || "00";
  const day = parts.find((p) => p.type === "day")?.value || "00";
  return `${year}-${month}-${day}`;
};

const postToAppsScriptWebhook = async (webhookUrl, payload, maxAttempts = 3) => {
  let attempt = 0;
  let lastError;
  while (attempt < maxAttempts) {
    try {
      const res = await fetch(webhookUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const text = await res.text();
      if (!res.ok) {
        throw new Error(`Apps Script webhook HTTP ${res.status}: ${text || "no body"}`);
      }
      return text;
    } catch (error) {
      lastError = error;
      attempt += 1;
      if (attempt >= maxAttempts) break;
      const delayMs = 700 * 2 ** (attempt - 1);
      await sleep(delayMs);
    }
  }
  throw lastError;
};

const resolvePrivateKey = (rawValue) => {
  const maybeServiceAccountJson = parseServiceAccountJson(rawValue);
  const extractedKey = maybeServiceAccountJson
    ? pick(maybeServiceAccountJson, ["private_key", "privateKey"], "")
    : rawValue;

  const normalized = unwrapWrappingQuotes(String(extractedKey || ""))
    .replace(/\\n/g, "\n")
    .replace(/\r\n/g, "\n")
    .trim();
  if (normalized.includes("BEGIN PRIVATE KEY")) return normalized;
  if (normalized.includes("BEGIN RSA PRIVATE KEY")) return normalized;

  try {
    const decoded = unwrapWrappingQuotes(
      Buffer.from(normalized, "base64").toString("utf8")
    )
      .replace(/\\n/g, "\n")
      .replace(/\r\n/g, "\n")
      .trim();
    if (decoded.includes("BEGIN PRIVATE KEY")) return decoded;
    if (decoded.includes("BEGIN RSA PRIVATE KEY")) return decoded;
  } catch {
    // fall through
  }

  throw new Error(
    "GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY must be a PEM key (or base64-encoded PEM)."
  );
};

const getServiceAccountCredentials = () => {
  const serviceAccountJsonRaw = optionalEnv(
    "GOOGLE_SERVICE_ACCOUNT_JSON",
    "GOOGLE_SERVICE_ACCOUNT_KEY_JSON",
    "GOOGLE_SERVICE_ACCOUNT_CREDENTIALS_JSON"
  );

  let serviceAccountJson = null;
  if (serviceAccountJsonRaw) {
    serviceAccountJson = parseServiceAccountJson(serviceAccountJsonRaw);
    if (!serviceAccountJson) {
      throw new Error(
        "GOOGLE_SERVICE_ACCOUNT_JSON is present but could not be parsed as JSON (or base64-encoded JSON)."
      );
    }
  }

  const emailFromEnv = optionalEnv(
    "GOOGLE_SERVICE_ACCOUNT_EMAIL",
    "GOOGLE_CLIENT_EMAIL"
  );
  const keyFromEnv = optionalEnv("GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY", "GOOGLE_PRIVATE_KEY");

  const emailFromJson = pick(serviceAccountJson, ["client_email", "clientEmail"], "");
  const keyFromJson = pick(serviceAccountJson, ["private_key", "privateKey"], "");

  const email = emailFromEnv || emailFromJson;
  const privateKeyRaw = keyFromEnv || keyFromJson;
  const hasAnyGoogleCredentialInput = Boolean(
    serviceAccountJsonRaw || emailFromEnv || keyFromEnv || emailFromJson || keyFromJson
  );

  if (!hasAnyGoogleCredentialInput) {
    return null;
  }

  if (!email) {
    throw new Error(
      "Missing Google service-account email. Set GOOGLE_SERVICE_ACCOUNT_EMAIL or include client_email in GOOGLE_SERVICE_ACCOUNT_JSON."
    );
  }
  if (!privateKeyRaw) {
    throw new Error(
      "Missing Google service-account private key. Set GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY or include private_key in GOOGLE_SERVICE_ACCOUNT_JSON."
    );
  }

  return {
    email,
    privateKey: resolvePrivateKey(privateKeyRaw),
  };
};

const fetchOrdersPage = async (supabase, from, to, orderColumn) => {
  let query = supabase.from("orders").select("*").range(from, to);
  if (orderColumn) {
    query = query.order(orderColumn, { ascending: false });
  }
  return await query;
};

const getOrdersCount = async (supabase) => {
  const { count, error } = await supabase
    .from("orders")
    .select("id", { count: "exact", head: true });
  if (error) {
    console.warn(
      `Could not read exact orders count (continuing without count guardrail): ${error?.message || error}`
    );
    return null;
  }
  return typeof count === "number" ? count : null;
};

const detectOrderColumn = async (supabase) => {
  for (const candidate of ORDER_DATE_COLUMNS) {
    const { error } = await fetchOrdersPage(supabase, 0, 0, candidate);
    if (!error) return candidate;
  }
  return null;
};

const fetchAllOrders = async (supabase, maxRows = Number.MAX_SAFE_INTEGER) => {
  const orders = [];
  const orderColumn = await detectOrderColumn(supabase);
  let page = 0;

  if (!orderColumn) {
    console.warn(
      "Could not detect created date column for sorting. Falling back to unsorted pagination."
    );
  }

  while (true) {
    const from = page * MAX_PAGE_SIZE;
    const to = from + MAX_PAGE_SIZE - 1;

    const { data, error } = await fetchOrdersPage(supabase, from, to, orderColumn);

    if (error) throw error;
    if (!data || data.length === 0) break;

    for (const row of data) {
      orders.push(row);
      if (orders.length >= maxRows) break;
    }
    if (orders.length >= maxRows) {
      console.warn(
        `Reached MAX_EXPORT_ROWS=${maxRows}. Truncating export to protect usage and runtime.`
      );
      break;
    }
    if (data.length < MAX_PAGE_SIZE) break;
    page += 1;
  }

  return orders;
};

const uniqueByOrderId = (orders) => {
  const map = new Map();
  for (const order of orders || []) {
    const id = String(order?.id || "");
    if (!id) continue;
    map.set(id, order);
  }
  return Array.from(map.values());
};

const toExportRows = (orders) => {
  return orders.map((order) => {
    const billing = toObject(order?.billing);
    const items = Array.isArray(order?.items)
      ? order.items
      : Array.isArray(toObject(order?.items)?.items)
      ? toObject(order.items).items
      : [];

    const subtotal = toNumber(billing?.subtotal);
    const discount = toNumber(billing?.discount);
    const total = toNumber(billing?.total);
    const balance = toNumber(billing?.balance);
    const advancePaid = getAdvancePaid(billing);

    return {
      order_id: pick(order, ["id"], ""),
      order_number: pick(order, ["ordernumber", "orderNumber", "order_number"], ""),
      store_id: pick(order, ["storeid", "storeId", "store_id"], ""),
      created_at: pick(order, ["createdat", "createdAt", "created_at"], ""),
      status: pick(order, ["status"], ""),
      customer_name: pick(order, ["customername", "customerName", "customer_name"], ""),
      customer_phone: pick(order, ["customerphone", "customerPhone", "customer_phone"], ""),
      products: getProductSummary(items),
      actual_price_excluding_discount: subtotal.toFixed(2),
      discount: discount.toFixed(2),
      price: total.toFixed(2),
      advance_paid: advancePaid.toFixed(2),
      balance: balance.toFixed(2),
    };
  });
};

const upsertDriveFile = async (drive, folderId, localFilePath, fileName) => {
  const localSize = fs.statSync(localFilePath).size;
  const createMedia = () => ({
    mimeType: "text/csv",
    body: fs.createReadStream(localFilePath),
  });

  const query = [
    `'${folderId}' in parents`,
    `name = '${fileName.replace(/'/g, "\\'")}'`,
    "trashed = false",
  ].join(" and ");

  const existing = await withRetry("drive.files.list", async () =>
    drive.files.list({
      q: query,
      fields: "files(id,name,modifiedTime)",
      orderBy: "modifiedTime desc",
      pageSize: 100,
      supportsAllDrives: true,
      includeItemsFromAllDrives: true,
    })
  );

  const files = existing.data.files || [];

  if (files.length > 0) {
    const primaryFile = files[0];
    await withRetry("drive.files.update", async () =>
      drive.files.update({
        fileId: primaryFile.id,
        media: createMedia(),
        supportsAllDrives: true,
      })
    );

    if (files.length > 1) {
      const duplicateIds = files.slice(1).map((f) => f.id).filter(Boolean);
      for (const fileId of duplicateIds) {
        await withRetry("drive.files.delete", async () =>
          drive.files.delete({ fileId, supportsAllDrives: true })
        );
      }
    }

    return {
      mode: "updated",
      fileId: primaryFile.id,
      webViewLink: `https://drive.google.com/file/d/${primaryFile.id}/view`,
      localSize,
    };
  }

  const created = await withRetry("drive.files.create", async () =>
    drive.files.create({
      requestBody: {
        name: fileName,
        parents: [folderId],
        mimeType: "text/csv",
      },
      media: createMedia(),
      fields: "id,webViewLink",
      supportsAllDrives: true,
    })
  );

  return {
    mode: "created",
    fileId: created.data.id,
    webViewLink:
      created.data.webViewLink ||
      `https://drive.google.com/file/d/${created.data.id}/view`,
    localSize,
  };
};

const verifyDriveFileSize = async (drive, fileId, expectedSize, label) => {
  const result = await withRetry(`drive.files.get(${label})`, async () =>
    drive.files.get({
      fileId,
      fields: "id,name,size,mimeType",
      supportsAllDrives: true,
    })
  );

  const remoteSize =
    result?.data?.size == null ? null : Number.parseInt(result.data.size, 10);
  if (remoteSize != null && remoteSize !== expectedSize) {
    throw new Error(
      `Drive upload verification failed for ${label}: local size ${expectedSize} bytes, Drive size ${remoteSize} bytes.`
    );
  }
  console.log(
    `Verified ${label} upload size: ${remoteSize ?? "n/a"} bytes (local ${expectedSize} bytes).`
  );
};

const validateDriveFolder = async (drive, folderId) => {
  const result = await withRetry("drive.files.get(folder)", async () =>
    drive.files.get({
      fileId: folderId,
      fields: "id,name,mimeType,capabilities(canAddChildren)",
      supportsAllDrives: true,
    })
  );

  const mimeType = result?.data?.mimeType || "";
  const canAddChildren = result?.data?.capabilities?.canAddChildren;

  if (folderId !== "root" && mimeType !== DRIVE_FOLDER_MIME_TYPE) {
    throw new Error(`Configured Google Drive target is not a folder (mimeType: ${mimeType}).`);
  }
  if (canAddChildren === false) {
    throw new Error("Service account does not have write access to the configured folder.");
  }
};

async function run() {
  const supabaseUrl =
    optionalEnv("SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_URL") ||
    DEFAULT_SUPABASE_URL;
  const supabaseServiceRoleKey = optionalEnv(
    "SUPABASE_SERVICE_ROLE_KEY",
    "SUPABASE_SECRET_KEY"
  );
  const supabaseAnonKey =
    optionalEnv(
      "SUPABASE_ANON_KEY",
      "NEXT_PUBLIC_SUPABASE_ANON_KEY",
      "VITE_SUPABASE_ANON_KEY"
    ) || DEFAULT_SUPABASE_ANON_KEY;
  const supabaseApiKey = supabaseServiceRoleKey || supabaseAnonKey;
  if (!supabaseApiKey) throw new Error("Missing Supabase API key for export.");
  if (!supabaseServiceRoleKey) {
    console.warn(
      "SUPABASE_SERVICE_ROLE_KEY not set. Falling back to anon key for export (requires read access to orders table)."
    );
  }

  const configuredDriveFolderId =
    optionalEnv("GOOGLE_DRIVE_FOLDER_ID", "DRIVE_FOLDER_ID") ||
    DEFAULT_GOOGLE_DRIVE_FOLDER_ID;
  const maxExportRows = toPositiveInt(optionalEnv("MAX_EXPORT_ROWS"), 5000);
  const backupOutputDir = path.resolve(
    optionalEnv("BACKUP_OUTPUT_DIR") || path.join(process.cwd(), "backup-output")
  );
  ensureDir(backupOutputDir);
  const allowRootFallback = parseBooleanEnv(
    optionalEnv("ALLOW_GOOGLE_DRIVE_ROOT_FALLBACK", "GOOGLE_DRIVE_ALLOW_ROOT_FALLBACK")
  );
  const requireDriveSync = parseBooleanEnv(optionalEnv("REQUIRE_DRIVE_SYNC"));
  const appsScriptWebhookUrl = optionalEnv("GOOGLE_APPS_SCRIPT_WEBHOOK_URL");
  const appsScriptWebhookToken = optionalEnv("GOOGLE_APPS_SCRIPT_WEBHOOK_TOKEN");
  const googleCredentials = getServiceAccountCredentials();

  const supabase = createClient(supabaseUrl, supabaseApiKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const expectedCountRaw = await getOrdersCount(supabase);
  const expectedCount =
    expectedCountRaw == null ? null : Math.min(expectedCountRaw, maxExportRows);
  if (expectedCountRaw != null && expectedCountRaw > maxExportRows) {
    console.warn(
      `orders count ${expectedCountRaw} exceeds MAX_EXPORT_ROWS=${maxExportRows}; export will include first ${maxExportRows} rows only.`
    );
  }
  const firstFetch = await fetchAllOrders(supabase, maxExportRows);
  const orders = uniqueByOrderId(firstFetch);

  // Guardrail: avoid uploading stale/incomplete snapshots.
  if (expectedCount != null && orders.length < expectedCount) {
    console.warn(
      `Fetched ${orders.length}/${expectedCount} orders. Retrying full export once for consistency...`
    );
    const secondFetch = await fetchAllOrders(supabase, maxExportRows);
    const secondOrders = uniqueByOrderId(secondFetch);
    if (secondOrders.length < expectedCount) {
      throw new Error(
        `Order export incomplete after retry: expected ${expectedCount}, got ${secondOrders.length}.`
      );
    }
    orders.length = 0;
    orders.push(...secondOrders);
  }

  const rows = toExportRows(orders);
  const csvContent = toCsv(rows);
  assertNonEmptyExport(rows, csvContent);

  const latestFilePath = path.join(backupOutputDir, CSV_LATEST_FILE_NAME);
  fs.writeFileSync(latestFilePath, csvContent, "utf8");

  const istDate = getIstDateStamp();
  const dailyBackupFileName = `optillio-orders-backup-${istDate}.csv`;
  const dailyBackupFilePath = path.join(backupOutputDir, dailyBackupFileName);
  fs.writeFileSync(dailyBackupFilePath, csvContent, "utf8");

  const timestamp = new Date().toISOString();
  const csvSize = Buffer.byteLength(csvContent, "utf8");
  console.log(`Prepared CSV backup: rows=${rows.length} bytes=${csvSize}`);

  if (appsScriptWebhookUrl) {
    const payload = {
      source: "optillio-orders-backup",
      timestamp,
      latestFileName: CSV_LATEST_FILE_NAME,
      dailyFileName: dailyBackupFileName,
      csvContentBase64: Buffer.from(csvContent, "utf8").toString("base64"),
      webhookToken: appsScriptWebhookToken || "",
    };
    const resultText = await postToAppsScriptWebhook(appsScriptWebhookUrl, payload);
    fs.writeFileSync(path.join(backupOutputDir, ".webhook-uploaded"), "true\n", "utf8");
    console.log(`[${timestamp}] Apps Script webhook sync complete. exported=${rows.length}`);
    console.log(`Apps Script response: ${resultText}`);
    console.log(`Local files: ${latestFilePath}, ${dailyBackupFilePath}`);
    return;
  }

  if (!googleCredentials) {
    fs.writeFileSync(path.join(backupOutputDir, ".artifact-only"), "true\n", "utf8");
    const baseMessage = `Google Drive credentials not found. Local backup files created: ${latestFilePath}, ${dailyBackupFilePath}`;
    if (requireDriveSync) {
      throw new Error(`${baseMessage}. REQUIRE_DRIVE_SYNC=true so failing run.`);
    }
    console.warn(baseMessage);
    console.log(
      `[${timestamp}] Backup export complete (artifact-only). expected=${expectedCount ?? "n/a"} exported=${rows.length}`
    );
    return;
  }

  const auth = new google.auth.JWT({
    email: googleCredentials.email,
    key: googleCredentials.privateKey,
    scopes: ["https://www.googleapis.com/auth/drive"],
  });

  const drive = google.drive({ version: "v3", auth });

  let driveFolderId = configuredDriveFolderId;
  try {
    await validateDriveFolder(drive, driveFolderId);
  } catch (error) {
    if (!allowRootFallback) {
      throw new Error(
        `Configured folder is inaccessible (${configuredDriveFolderId}). Refusing root fallback. Share this folder with the service account or set ALLOW_GOOGLE_DRIVE_ROOT_FALLBACK=true. Reason: ${error?.message || error}`
      );
    }
    console.warn(
      `Configured folder is inaccessible (${configuredDriveFolderId}). Falling back to service-account root because ALLOW_GOOGLE_DRIVE_ROOT_FALLBACK=true. Reason: ${error?.message || error}`
    );
    driveFolderId = "root";
    await validateDriveFolder(drive, driveFolderId);
  }

  const latestResult = await upsertDriveFile(
    drive,
    driveFolderId,
    latestFilePath,
    CSV_LATEST_FILE_NAME
  );
  const dailyResult = await upsertDriveFile(
    drive,
    driveFolderId,
    dailyBackupFilePath,
    dailyBackupFileName
  );

  await verifyDriveFileSize(drive, latestResult.fileId, latestResult.localSize, "latest");
  await verifyDriveFileSize(drive, dailyResult.fileId, dailyResult.localSize, "daily");
  fs.writeFileSync(path.join(backupOutputDir, ".drive-uploaded"), "true\n", "utf8");

  console.log(
    `[${timestamp}] Drive sync complete. expected=${expectedCount ?? "n/a"} exported=${rows.length} latest(${latestResult.mode})=${latestResult.fileId} daily(${dailyResult.mode})=${dailyResult.fileId}`
  );
  console.log(`Latest file: ${latestResult.webViewLink}`);
  console.log(`Daily backup file: ${dailyResult.webViewLink}`);
  console.log(`Local files: ${latestFilePath}, ${dailyBackupFilePath}`);
}

if (require.main === module) {
  run().catch((error) => {
    console.error("Order-to-Drive sync failed:", error?.message || error);
    if (error?.stack) {
      console.error(error.stack);
    }
    process.exit(1);
  });
}
