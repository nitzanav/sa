import { join } from "node:path";
import { query } from "../src/common/db.js";
import { renderFile } from "../src/common/renderFile.js";
import { sendEmail } from "../src/common/sendEmail.js";
import { writeJsonFile } from "../src/common/write_json.js";

async function writeAlerts(alertAt, profile, alerts, positions) {
  const data = { alerted_at: alertAt, profile, alerts, positions };
  const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
  const out = join("data/alerts", `${stamp}-${profile}.json`);
  await writeJsonFile(out, data);
  return { data, out };
}

const alertAt = process.env.ALERT_AT;
if (!alertAt) throw new Error("ALERT_AT is not set");
const profile = process.env.PROFILE;
if (!profile) throw new Error("PROFILE is not set");

const alerts = await query(
  "SELECT * FROM alerts WHERE alerted_at = $1::timestamptz AND profile = $2 ORDER BY type, symbol",
  [alertAt, profile],
);
const positions = await query(
  "SELECT * FROM positions WHERE profile = $1 AND (buy_date = $2::timestamptz OR sell_date = $2::timestamptz) ORDER BY symbol",
  [profile, alertAt],
);

const { data, out } = await writeAlerts(alertAt, profile, alerts, positions);
sendEmail({
  subject: `alert bot ${profile} ${alertAt}`,
  html: await renderFile(import.meta.url, "notify_alert.html.ejs", data),
});
console.log(`${out} (${alerts.length} alerts, ${positions.length} positions)`);
