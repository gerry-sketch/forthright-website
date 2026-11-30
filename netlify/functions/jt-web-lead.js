// Homepage form + /contact residential and GC forms -> JobTread (Nov 30, 2026).
//
// These forms used to post straight from the browser to JobTread's public
// web-form endpoint with a key printed in the page. JobTread's built-in check
// is not a real human check, so anyone with the key could create customers.
// Now the browser posts here, the visitor is verified (Turnstile, honeypot,
// time on page), and this function creates the same records with the grant
// key, which never leaves the server.
//
// Matches what the JobTread web forms did:
//   Residential ("Lead Form 1"): customer + contact + location + job, photos
//     on the customer, Gerry and Carl notified.
//   GC ("Commercial Form"): customer + contact (+ location), no job.
// Improvements: Sales Rep, Job Type, Status set on residential jobs like the
// instant estimate; GC scope, bid deadline and description (whose JobTread
// fields had been deleted) are kept in the notification comment; every lead
// is also backed up to the leads Google Sheet.
//
// Two steps:
//   {step:"uploads", files:[{name,size,type}]}  -> upload URLs for photos
//   {step:"submit", form:"residential"|"gc", f:{...}, uploads:[...]} -> lead

const { checkSubmission, stripGuardFields } = require("../lib/spam-check");
const { pave, paveDroppingDeadFields, cameViaApi } = require("../lib/pave");

const ORG_ID = "22PWNQm4MwfM";
const TAG = "jt-web-lead";
const NOTIFY_MEMBERSHIPS = ["22PWNQm4MwfN", "22PahBdUQDfF"]; // Gerry, Carl (same as the old web form)
const SHEET_WEBHOOK =
  process.env.SHEET_WEBHOOK_URL ||
  "https://script.google.com/macros/s/AKfycbzugtzFawSWelo3-uDHsYYrWfSPOrIlJxv09inPh-dmOBGhGVrAR3yH5dWrSsgbXJOFRg/exec";

const CF = {
  LEAD_SOURCE: "22PWNRRPJWZZ", // customer
  ATTRIBUTION: "22PbJMZYZU3t", // customer
  CUSTOMER_TYPE: "22PX99KwD5y2", // customer
  COMPANY_NAME: "22PbFF37nkW3", // customer
  CONTACT_EMAIL: "22PWNRRPMVk4",
  CONTACT_PHONE: "22PWNRRPPj9m",
  JOB_STATUS: "22PWNRRPQrqe",
  JOB_TRADE: "22PbMPk2X4Uu",
  JOB_DETAILS: "22PbMQCpVRmv",
  JOB_SALES_REP: "22PbFE4kMzTE",
  JOB_TYPE: "22PbMQ8G6wMy",
  JOB_ATTRIBUTION: "22PbsQTCbbmz",
};
const LEAD_SOURCES = ["Facebook", "Google", "Instagram", "Referral", "Internet Search", "Trade Show", "Website", "Angi", "Home Advisor", "Insurance", "Front Porch Form", "Phone Call"];
const TRADES = ["Roofing", "Siding", "Decks", "Windows/Doors", "Multi Scope", "Other"];

const MAX_FILES = 10;
const MAX_FILE_BYTES = 25 * 1024 * 1024;

const json = (statusCode, obj) => ({ statusCode, headers: { "Content-Type": "application/json" }, body: JSON.stringify(obj) });
const clean = (v, max = 2000) => String(v == null ? "" : v).trim().slice(0, max);
const pick = (v, list) => (list.includes(clean(v)) ? clean(v) : "");

async function backupToSheet(form, f) {
  try {
    await fetch(SHEET_WEBHOOK, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      redirect: "manual",
      signal: AbortSignal.timeout(4000),
      body: JSON.stringify({
        form,
        firstname: (f.name || "").split(/\s+/)[0] || "",
        lastname: (f.name || "").split(/\s+/).slice(1).join(" "),
        email: f.email,
        phone: f.phone,
        address: f.address,
        howHeard: f.howHeard,
        attribution: f.attribution,
      }),
    });
  } catch (err) {
    console.error(`${TAG}: sheet backup failed:`, err.message);
  }
}

async function createAccount(name, cfv) {
  const r = await paveDroppingDeadFields((c) => ({
    createAccount: {
      $: { organizationId: ORG_ID, name, type: "customer", suffixIfNecessary: true, ...(Object.keys(c).length && { customFieldValues: c }) },
      createdAccount: { id: {} },
    },
  }), cfv, TAG);
  return r.createAccount.createdAccount.id;
}

async function createContact(accountId, name, title, email, phone) {
  const cfv = {};
  if (email) cfv[CF.CONTACT_EMAIL] = email;
  if (phone) cfv[CF.CONTACT_PHONE] = phone;
  await paveDroppingDeadFields((c) => ({
    createContact: {
      $: { accountId, name, ...(title && { title }), ...(Object.keys(c).length && { customFieldValues: c }) },
      createdContact: { id: {} },
    },
  }), cfv, TAG);
}

async function createLocation(accountId, address) {
  const r = await pave({
    createLocation: {
      $: { accountId, address: address || "Address not provided", name: (address || "").split(",")[0].trim().slice(0, 30) || "Home" },
      createdLocation: { id: {} },
    },
  });
  return r.createLocation.createdLocation.id;
}

// Comment on the customer, assigned to Gerry and Carl so they are notified,
// standing in for the old web form's "assigned team members".
async function notify(accountId, subject, lines) {
  try {
    await pave({
      createComment: {
        $: {
          targetType: "account",
          targetId: accountId,
          name: subject.slice(0, 128),
          message: lines.filter(Boolean).join("\n").slice(0, 4000),
          assignees: NOTIFY_MEMBERSHIPS.map((membershipId) => ({ membershipId })),
          isVisibleToCustomerRoles: false,
          isVisibleToVendorRoles: false,
        },
        createdComment: { id: {} },
      },
    });
  } catch (err) {
    console.error(`${TAG}: notify comment failed for account ${accountId}:`, err.message);
  }
}

async function attachFiles(accountId, uploads) {
  for (const u of (uploads || []).slice(0, MAX_FILES)) {
    if (!u || !u.uploadRequestId) continue;
    try {
      await pave({
        createFile: {
          $: { targetType: "account", targetId: accountId, uploadRequestId: clean(u.uploadRequestId, 64), name: clean(u.name, 200) || "Website photo" },
          createdFile: { id: {} },
        },
      });
    } catch (err) {
      console.error(`${TAG}: attach file failed for account ${accountId}:`, err.message);
    }
  }
}

async function handleUploads(p) {
  const files = Array.isArray(p.files) ? p.files.slice(0, MAX_FILES) : [];
  const out = [];
  for (const f of files) {
    const size = Number(f.size);
    if (!Number.isFinite(size) || size <= 0 || size > MAX_FILE_BYTES) {
      out.push({ error: "too_large" });
      continue;
    }
    const type = /^[\w.+-]+\/[\w.+-]+$/.test(clean(f.type, 100)) ? clean(f.type, 100) : { fromName: clean(f.name, 200) || "photo.jpg" };
    const r = await pave({
      createUploadRequest: {
        $: { organizationId: ORG_ID, size, type },
        createdUploadRequest: { id: {}, url: {}, method: {}, headers: {} },
      },
    });
    out.push(r.createUploadRequest.createdUploadRequest);
  }
  return json(200, { ok: true, uploads: out });
}

async function handleResidential(f, uploads) {
  const name = f.name || "Website Lead";
  const accountId = await createAccount(name, Object.fromEntries(Object.entries({
    [CF.LEAD_SOURCE]: pick(f.howHeard, LEAD_SOURCES),
    [CF.ATTRIBUTION]: f.attribution,
    [CF.CUSTOMER_TYPE]: "Residential",
  }).filter(([, v]) => v)));
  await createContact(accountId, name, "", f.email, f.phone);
  const locationId = await createLocation(accountId, f.address);

  let jobId = null;
  const jobFields = Object.fromEntries(Object.entries({
    [CF.JOB_STATUS]: "New Lead",
    [CF.JOB_TRADE]: pick(f.trade, TRADES),
    [CF.JOB_DETAILS]: f.details,
    [CF.JOB_SALES_REP]: "Carl Grumbine",
    [CF.JOB_TYPE]: "Residential",
    [CF.JOB_ATTRIBUTION]: f.attribution,
  }).filter(([, v]) => v));
  const baseJobName = (f.address || "").split(",")[0].trim().slice(0, 30) || name;
  for (let attempt = 0; attempt < 4 && !jobId; attempt++) {
    const jobName = attempt === 0 ? baseJobName : `${baseJobName} (${attempt + 1})`;
    try {
      const job = await paveDroppingDeadFields((c) => ({
        createJob: { $: { locationId, name: jobName, ...(Object.keys(c).length && { customFieldValues: c }) }, createdJob: { id: {} } },
      }), jobFields, TAG);
      jobId = job.createJob.createdJob.id;
    } catch (err) {
      if (/already exists/i.test(err.message)) continue;
      console.error(`${TAG}: JOB LOST for account ${accountId} ("${name}"):`, err.message);
      break;
    }
  }

  await attachFiles(accountId, uploads);
  await notify(accountId, `New website lead: ${name}`, [
    `Residential request from the website (${f.source || "contact form"}).`,
    `Name: ${name}`,
    f.phone && `Phone: ${f.phone}`,
    f.email && `Email: ${f.email}`,
    f.address && `Address: ${f.address}`,
    f.trade && `Project type: ${f.trade}`,
    f.details && `Details: ${f.details}`,
    f.howHeard && `Heard about us: ${f.howHeard}`,
    (uploads || []).length ? `Photos attached: ${uploads.length}` : "",
    jobId ? "" : "Note: the job could not be created automatically, please add it.",
  ]);
  return { accountId, jobId };
}

async function handleGc(f) {
  const contactName = f.name || "Website GC Lead";
  const accountName = f.company || contactName;
  const accountId = await createAccount(accountName, Object.fromEntries(Object.entries({
    [CF.COMPANY_NAME]: f.company,
    [CF.LEAD_SOURCE]: pick(f.howHeard, LEAD_SOURCES),
    [CF.ATTRIBUTION]: f.attribution,
    [CF.CUSTOMER_TYPE]: "Commercial",
  }).filter(([, v]) => v)));
  await createContact(accountId, contactName, f.title, f.email, f.phone);
  if (f.address) await createLocation(accountId, f.address);
  await notify(accountId, `New GC / commercial inquiry: ${accountName}`, [
    "GC / commercial inquiry from the website contact form.",
    `Company: ${f.company || "(not given)"}`,
    `Contact: ${contactName}${f.title ? ", " + f.title : ""}`,
    f.phone && `Phone: ${f.phone}`,
    f.email && `Email: ${f.email}`,
    f.address && `Project address: ${f.address}`,
    f.scope && `Scope of work: ${f.scope}`,
    f.bidDeadline && `Bid deadline: ${f.bidDeadline}`,
    f.description && `Project description: ${f.description}`,
    f.howHeard && `Heard about us: ${f.howHeard}`,
  ]);
  return { accountId };
}

exports.handler = async (event) => {
  if (event.httpMethod !== "POST") return json(405, { ok: false });
  if (!cameViaApi(event)) return json(403, { ok: false, error: "use_api_route" });

  let p;
  try { p = JSON.parse(event.body || "{}"); } catch { return json(400, { ok: false, error: "bad_json" }); }

  const guard = await checkSubmission(p, event.headers);
  stripGuardFields(p);
  const raw = p.f || {};
  const f = {
    name: clean(raw.name, 120), email: clean(raw.email, 200), phone: clean(raw.phone, 40),
    address: clean(raw.address, 300), trade: clean(raw.trade, 60), details: clean(raw.details),
    howHeard: clean(raw.howHeard, 60), attribution: clean(raw.attribution, 500),
    company: clean(raw.company, 200), title: clean(raw.title, 120), scope: clean(raw.scope, 500),
    bidDeadline: clean(raw.bidDeadline, 40), description: clean(raw.description), source: clean(raw.source, 60),
  };
  if (!guard.accepted) {
    console.warn("[SPAM-REJECT]", `${TAG}:${p.step}:${p.form || ""}`, guard.reason, guard.ip,
      JSON.stringify({ name: f.name, company: f.company, email: f.email, phone: f.phone, address: f.address }));
    return json(403, { ok: false, error: "verification_failed", reason: guard.reason.split(":")[0] });
  }
  if (guard.flagged) console.warn("[SPAM-FLAG]", `${TAG}:${p.step}`, guard.reason, guard.ip);

  try {
    if (p.step === "uploads") return await handleUploads(p);

    if (p.form !== "residential" && p.form !== "gc") return json(400, { ok: false, error: "bad_form" });
    if (!f.name || (!f.email && !f.phone)) return json(400, { ok: false, error: "missing_required" });

    await backupToSheet(p.form === "gc" ? `Contact GC (${f.company || "no company"})` : `Website (${f.source || "contact"})`, f);
    const result = p.form === "gc" ? await handleGc(f) : await handleResidential(f, p.uploads);
    return json(200, { ok: true, ...result });
  } catch (err) {
    console.error(`${TAG} error:`, err.message);
    return json(502, { ok: false, error: "jobtread_push_failed" });
  }
};
