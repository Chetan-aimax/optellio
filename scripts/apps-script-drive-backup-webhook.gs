/**
 * Free Google Apps Script webhook for OPTILLIO order backups.
 *
 * Setup:
 * 1) Open script.google.com -> New project.
 * 2) Paste this file.
 * 3) Set FOLDER_ID below to your Drive folder id.
 * 4) Optional: set WEBHOOK_TOKEN and same value in GitHub secret GOOGLE_APPS_SCRIPT_WEBHOOK_TOKEN.
 * 5) Deploy -> New deployment -> Web app:
 *    - Execute as: Me
 *    - Who has access: Anyone
 * 6) Copy web app URL into GitHub secret GOOGLE_APPS_SCRIPT_WEBHOOK_URL.
 */

const FOLDER_ID = "16pNnPRNZ-wj8QtOWY6WSmir99efhWND_";
const WEBHOOK_TOKEN = "";

function doPost(e) {
  try {
    if (!e || !e.postData || !e.postData.contents) {
      return jsonOut({ ok: false, error: "Missing POST body" }, 400);
    }

    const payload = JSON.parse(e.postData.contents);
    if (WEBHOOK_TOKEN && payload.webhookToken !== WEBHOOK_TOKEN) {
      return jsonOut({ ok: false, error: "Invalid token" }, 403);
    }

    const latestFileName = String(payload.latestFileName || "optillio-orders-latest.csv");
    const dailyFileName = String(payload.dailyFileName || `optillio-orders-backup-${dateStamp()}.csv`);
    const b64 = String(payload.csvContentBase64 || "");
    if (!b64) {
      return jsonOut({ ok: false, error: "Missing csvContentBase64" }, 400);
    }

    const bytes = Utilities.base64Decode(b64);
    const blob = Utilities.newBlob(bytes, "text/csv", latestFileName);
    const folder = DriveApp.getFolderById(FOLDER_ID);

    const latestId = upsertCsvByName(folder, latestFileName, blob);
    const dailyBlob = Utilities.newBlob(bytes, "text/csv", dailyFileName);
    const dailyId = upsertCsvByName(folder, dailyFileName, dailyBlob);

    return jsonOut({
      ok: true,
      latestFileId: latestId,
      dailyFileId: dailyId,
      latestUrl: `https://drive.google.com/file/d/${latestId}/view`,
      dailyUrl: `https://drive.google.com/file/d/${dailyId}/view`,
    }, 200);
  } catch (err) {
    return jsonOut({ ok: false, error: String(err && err.message ? err.message : err) }, 500);
  }
}

function upsertCsvByName(folder, fileName, blob) {
  const files = folder.getFilesByName(fileName);
  if (files.hasNext()) {
    const f = files.next();
    f.setContent(blob.getDataAsString());
    while (files.hasNext()) {
      files.next().setTrashed(true);
    }
    return f.getId();
  }
  const created = folder.createFile(blob).setName(fileName);
  return created.getId();
}

function dateStamp() {
  return Utilities.formatDate(new Date(), "Asia/Kolkata", "yyyy-MM-dd");
}

function jsonOut(obj, statusCode) {
  const out = ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
  // Apps Script doesn't allow setting status code in ContentService directly in web app mode.
  // Return payload with ok/error and let caller decide.
  return out;
}

