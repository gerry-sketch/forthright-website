// /work-with-us subcontractor intake (Nov 30, 2026).
// The form used to post straight to a Google Apps Script URL printed in the
// page. Now it posts here (via the rate-limited /api route), the visitor is
// verified, and this function forwards the application to the Apps Script
// with a shared key (env SUB_INTAKE_KEY) that the script checks, so the
// script can refuse anything that didn't come through this function.
const { checkSubmission, stripGuardFields } = require("../lib/spam-check");
const { cameViaApi } = require("../lib/pave");

const SCRIPT_URL =
  process.env.SUB_INTAKE_SCRIPT_URL ||
  "https://script.google.com/a/macros/forthrightvt.com/s/AKfycbw9fruOiycnznikWunF1B6lLnKm8nNjcv7cnmTrV1LPi1BJvuaNsan1Elc1fMqIaPaH/exec";
const FIELDS = ["company_name", "contact_name", "phone", "email", "town", "years_in_business", "licensed", "license_number",
  "has_coi", "has_workers_comp", "crew_size", "availability", "trades", "other_trades", "referral_source", "notes"];

const json = (statusCode, obj) => ({ statusCode, headers: { "Content-Type": "application/json" }, body: JSON.stringify(obj) });

exports.handler = async (event) => {
  if (event.httpMethod !== "POST") return json(405, { ok: false });
  if (!cameViaApi(event)) return json(403, { ok: false, error: "use_api_route" });
  let p;
  try { p = JSON.parse(event.body || "{}"); } catch { return json(400, { ok: false, error: "bad_json" }); }

  const guard = await checkSubmission(p, event.headers);
  stripGuardFields(p);
  const out = {};
  for (const k of FIELDS) out[k] = String(p[k] == null ? "" : p[k]).trim().slice(0, 2000);
  if (!guard.accepted) {
    console.warn("[SPAM-REJECT]", "sub-intake", guard.reason, guard.ip, JSON.stringify({
      company_name: out.company_name, contact_name: out.contact_name, email: out.email, phone: out.phone,
    }));
    return json(403, { ok: false, error: "verification_failed", reason: guard.reason.split(":")[0] });
  }
  if (guard.flagged) console.warn("[SPAM-FLAG]", "sub-intake", guard.reason, guard.ip);
  if (!out.company_name || !out.contact_name || !out.phone || !out.email) return json(400, { ok: false, error: "missing_required" });

  try {
    const r = await fetch(SCRIPT_URL, {
      method: "POST",
      body: JSON.stringify({ ...out, fc_key: process.env.SUB_INTAKE_KEY || "" }),
      redirect: "manual", // Apps Script runs doPost, then 302s to its response
      signal: AbortSignal.timeout(15000),
    });
    if (r.status >= 200 && r.status < 400) return json(200, { ok: true });
    console.error("sub-intake: Apps Script returned", r.status);
    return json(502, { ok: false, error: "script_failed" });
  } catch (err) {
    console.error("sub-intake: Apps Script call failed:", err.message);
    return json(502, { ok: false, error: "script_unreachable" });
  }
};
