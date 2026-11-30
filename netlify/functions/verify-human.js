// Pre-check for the JobTread-embedded forms (homepage, /contact residential
// and GC). Those forms submit straight from the browser to JobTread, so
// fc-guard.js pauses the submit, asks this function to verify the visitor
// (Turnstile + honeypot + time on page), and only then lets JobTread's own
// script send the form. 200 = go ahead, 403 = blocked.
const { checkSubmission } = require("../lib/spam-check");

exports.handler = async (event) => {
  if (event.httpMethod !== "POST") return { statusCode: 405, body: "Method Not Allowed" };
  if (event.headers && event.headers["x-fc-probe"]) {
    return { statusCode: 200, body: JSON.stringify({ path: event.path, rawUrl: event.rawUrl || "" }) };
  }
  let p;
  try { p = JSON.parse(event.body || "{}"); } catch { return { statusCode: 400, body: "Bad JSON" }; }

  const guard = await checkSubmission(p, event.headers);
  if (!guard.accepted) {
    console.warn("[SPAM-REJECT]", "jobtread-form:" + (p.form || ""), guard.reason, guard.ip, JSON.stringify({
      name: p.name, email: p.email, phone: p.phone, address: p.address,
    }));
    return { statusCode: 403, body: JSON.stringify({ ok: false, error: "verification_failed", reason: guard.reason.split(":")[0] }) };
  }
  if (guard.flagged) console.warn("[SPAM-FLAG]", "jobtread-form:" + (p.form || ""), guard.reason, guard.ip);
  return { statusCode: 200, body: JSON.stringify({ ok: true, flag: guard.flagged ? guard.reason : "" }) };
};
