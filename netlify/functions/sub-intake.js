// /work-with-us subcontractor intake (Nov 30, 2026).
// The form used to post straight to a Google Apps Script URL printed in the
// page. Now it posts here (via the rate-limited /api route), the visitor is
// verified, and this function forwards the application to the Apps Script
// with a shared key (env SUB_INTAKE_KEY) that the script checks, so the
// script can refuse anything that didn't come through this function.
const { checkSubmission, stripGuardFields } = require("../lib/spam-check");
const { pave, paveDroppingDeadFields, cameViaApi } = require("../lib/pave");

// Nov 30, 2026: the Apps Script deployment behind this form returns 404 from
// Google (deployment gone), so applications were failing before this change.
// Each application is now saved as a Subcontractor in JobTread's Vendor
// Directory, with Gerry and Hector notified. The Apps Script forward still
// runs as a best-effort copy, so fixing SUB_INTAKE_SCRIPT_URL brings the
// sheet back without code changes.
const ORG_ID = "22PWNQm4MwfM";
const NOTIFY_MEMBERSHIPS = ["22PWNQm4MwfN", "22PahBYQ54Yz"]; // Gerry, Hector
const VF = {
  EMAIL: "22PWNRRPc4mV", PHONE: "22PWNRRPfQs6", TYPE: "22PWNRRPikwf", TRADE: "22PWNRRPm2LU",
  WORKERS_COMP: "22PbHpwbxsKt", NOTES: "22PbHkYYEnWx",
  CONTACT_EMAIL: "22PWNRRPvazS", CONTACT_PHONE: "22PWNRRPwhgK",
};
// First matching form trade -> JobTread vendor Trade option (single value).
const TRADE_MAP = [
  [/shingle/i, "Asphalt Shingle Roofing"], [/epdm/i, "EPDM"], [/standing seam|roofing/i, "Roofing"],
  [/siding/i, "Siding"], [/framing/i, "Framing, Siding, Walls"], [/deck/i, "Carpentry"],
];
function vendorTrade(trades) {
  for (const [re, opt] of TRADE_MAP) if (re.test(trades)) return opt;
  return trades ? "Other" : "";
}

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

  const cfv = Object.fromEntries(Object.entries({
    [VF.EMAIL]: o.email, [VF.PHONE]: o.phone, [VF.TYPE]: "Subcontractor", [VF.TRADE]: vendorTrade(o.trades),
    [VF.NOTES]: ("Website subcontractor application.\n" + details.join("\n")).slice(0, 4000),
  }).filter(([, v]) => v));
  if (o.has_workers_comp === "Yes") cfv[VF.WORKERS_COMP] = true;

  const acct = await paveDroppingDeadFields((c) => ({
    createAccount: {
      $: { organizationId: ORG_ID, name: o.company_name, type: "vendor", suffixIfNecessary: true, ...(Object.keys(c).length && { customFieldValues: c }) },
      createdAccount: { id: {} },
    },
  }), cfv, "sub-intake");
  const accountId = acct.createAccount.createdAccount.id;

  const ccfv = {};
  if (o.email) ccfv[VF.CONTACT_EMAIL] = o.email;
  if (o.phone) ccfv[VF.CONTACT_PHONE] = o.phone;
  try {
    await paveDroppingDeadFields((c) => ({
      createContact: { $: { accountId, name: o.contact_name, ...(Object.keys(c).length && { customFieldValues: c }) }, createdContact: { id: {} } },
    }), ccfv, "sub-intake");
  } catch (err) { console.error("sub-intake: contact failed:", err.message); }

  try {
    await pave({
      createComment: {
        $: {
          targetType: "account", targetId: accountId,
          name: `New subcontractor application: ${o.company_name}`.slice(0, 128),
          message: details.join("\n").slice(0, 4000),
          assignees: NOTIFY_MEMBERSHIPS.map((membershipId) => ({ membershipId })),
          isVisibleToCustomerRoles: false, isVisibleToVendorRoles: false,
        },
        createdComment: { id: {} },
      },
    });
  } catch (err) { console.error("sub-intake: notify failed:", err.message); }
  return accountId;
}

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

  // Best-effort copy to the Apps Script sheet (currently 404, see top).
  const sheetCopy = fetch(SCRIPT_URL, {
    method: "POST",
    body: JSON.stringify({ ...out, fc_key: process.env.SUB_INTAKE_KEY || "" }),
    redirect: "manual",
    signal: AbortSignal.timeout(8000),
  }).then((r) => { if (r.status >= 400) console.warn("sub-intake: Apps Script copy returned", r.status); })
    .catch((err) => console.warn("sub-intake: Apps Script copy failed:", err.message));

  try {
    const accountId = await saveToJobTread(out);
    await sheetCopy;
    return json(200, { ok: true, accountId });
  } catch (err) {
    console.error("sub-intake: JobTread save failed:", err.message, JSON.stringify(out));
    await sheetCopy;
    return json(502, { ok: false, error: "save_failed" });
  }
};
