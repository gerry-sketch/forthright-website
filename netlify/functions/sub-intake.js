// /work-with-us subcontractor intake (Nov 30, 2026).
// The form used to post straight to a Google Apps Script URL printed in the
// page. Now it posts here (via the rate-limited /api route), the visitor is
// verified, and this function forwards the application to the Apps Script
// with a shared key (env SUB_INTAKE_KEY) that the script checks, so the
// script can refuse anything that didn't come through this function.
const { checkSubmission, stripGuardFields } = require("../lib/spam-check");
const { pave, cameViaApi } = require("../lib/pave");

// Nov 30, 2026: the Apps Script deployment behind this form returns 404 from
// Google (deployment gone), so applications were failing before this change.
// Each application now arrives in JobTread as an assigned message to Gerry
// and Hector (organization-level comment). It is not created as a vendor
// automatically: JobTread requires a "COI Expires" date on vendors, which an
// applicant may not have, and a placeholder date would be false. The team adds
// the vendor after vetting. The Apps Script forward still runs as a
// best-effort copy, so fixing SUB_INTAKE_SCRIPT_URL brings the sheet back.
const ORG_ID = "22PWNQm4MwfM";
const NOTIFY_MEMBERSHIPS = ["22PWNQm4MwfN", "22PahBYQ54Yz"]; // Gerry, Hector

async function saveToJobTread(o) {
  const details = [
    `Company: ${o.company_name}`, `Contact: ${o.contact_name}`, `Phone: ${o.phone}`, `Email: ${o.email}`,
    o.town && `Town: ${o.town}`, o.years_in_business && `Years in business: ${o.years_in_business}`,
    o.licensed && `Registered/licensed: ${o.licensed}${o.license_number ? " (" + o.license_number + ")" : ""}`,
    o.has_coi && `Has COI: ${o.has_coi}`, o.has_workers_comp && `Workers comp: ${o.has_workers_comp}`,
    o.crew_size && `Crew size: ${o.crew_size}`, o.availability && `Availability: ${o.availability}`,
    o.trades && `Trades: ${o.trades}`, o.other_trades && `Other trades: ${o.other_trades}`,
    o.referral_source && `Heard about us: ${o.referral_source}`, o.notes && `Notes: ${o.notes}`,
  ].filter(Boolean);
  const r = await pave({
    createComment: {
      $: {
        targetType: "organization", targetId: ORG_ID,
        name: `New subcontractor application: ${o.company_name}`.slice(0, 128),
        message: ("Subcontractor application from forthrightvt.com/work-with-us.\n\n" + details.join("\n")).slice(0, 4000),
        assignees: NOTIFY_MEMBERSHIPS.map((membershipId) => ({ membershipId })),
        isVisibleToCustomerRoles: false, isVisibleToVendorRoles: false,
      },
      createdComment: { id: {} },
    },
  });
  return r.createComment.createdComment.id;
}

const SCRIPT_URL =
  process.env.SUB_INTAKE_SCRIPT_URL ||
  "https://script.google.com/a/macros/forthrightvt.com/s/AKfycbw9fruOiycnznikWunF1B6lLnKm8nNjcv7cnmTrV1LPi1BJvuaNsan1Elc1fMqIaPaH/exec";
// Every lead also goes to the "Forthright Website Leads - Backup" sheet (fail-safe).
const SHEET_WEBHOOK =
  process.env.SHEET_WEBHOOK_URL ||
  "https://script.google.com/macros/s/AKfycbzugtzFawSWelo3-uDHsYYrWfSPOrIlJxv09inPh-dmOBGhGVrAR3yH5dWrSsgbXJOFRg/exec";
async function backupToSheet(o) {
  try {
    const parts = (o.contact_name || "").split(/\s+/);
    await fetch(SHEET_WEBHOOK, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      redirect: "manual",
      signal: AbortSignal.timeout(4000),
      body: JSON.stringify({
        form: `Subcontractor (${o.company_name})`,
        firstname: parts[0] || "", lastname: parts.slice(1).join(" "),
        email: o.email, phone: o.phone, address: o.town,
        howHeard: o.referral_source, attribution: o.trades,
      }),
    });
  } catch (err) {
    console.error("sub-intake: sheet backup failed:", err.message);
  }
}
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

  await backupToSheet(out);

  // Best-effort copy to the Apps Script sheet (currently 404, see top).
  const sheetCopy = fetch(SCRIPT_URL, {
    method: "POST",
    body: JSON.stringify({ ...out, fc_key: process.env.SUB_INTAKE_KEY || "" }),
    redirect: "manual",
    signal: AbortSignal.timeout(8000),
  }).then((r) => { if (r.status >= 400) console.warn("sub-intake: Apps Script copy returned", r.status); })
    .catch((err) => console.warn("sub-intake: Apps Script copy failed:", err.message));

  try {
    const commentId = await saveToJobTread(out);
    await sheetCopy;
    return json(200, { ok: true, commentId });
  } catch (err) {
    console.error("sub-intake: JobTread save failed:", err.message, JSON.stringify(out));
    await sheetCopy;
    return json(502, { ok: false, error: "save_failed" });
  }
};
