// Shared JobTread Pave helpers for functions added Nov 30, 2026.
// Same behavior as the copies inside instant-estimate.js and marlie-lead.js:
// dead custom fields and invalid picklist values are dropped and the call is
// retried, so a JobTread settings change never destroys a lead.

const PAVE_URL = "https://api.jobtread.com/pave";

async function pave(query) {
  const grantKey = process.env.JOBTREAD_GRANT;
  if (!grantKey) throw new Error("JOBTREAD_GRANT not configured");
  const res = await fetch(PAVE_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ query: { $: { grantKey }, ...query } }),
    signal: AbortSignal.timeout(15000),
  });
  const text = await res.text();
  let body;
  try { body = JSON.parse(text); } catch { body = { _raw: text }; }
  if (!res.ok) throw new Error(`Pave ${res.status}: ${text.slice(0, 300)}`);
  return body;
}

const DEAD_FIELD_RE = /Could not find custom field with ID or name "([^"]+)"/;
const BAD_OPTION_RE = /"([^"]+)" is not a valid option for the "([^"]+)" custom field/;

async function paveDroppingDeadFields(buildQuery, fields, tag) {
  const cfv = { ...fields };
  for (let i = 0; i <= Object.keys(fields).length; i++) {
    try {
      return await pave(buildQuery(cfv));
    } catch (err) {
      const dead = err.message.match(DEAD_FIELD_RE);
      if (dead && dead[1] in cfv) {
        console.error(`${tag}: dropping dead custom field ${dead[1]} and retrying`);
        delete cfv[dead[1]];
        continue;
      }
      const bad = err.message.match(BAD_OPTION_RE);
      if (bad) {
        const key = Object.keys(cfv).find((k) => cfv[k] === bad[1]);
        if (key) {
          console.error(`${tag}: dropping invalid option "${bad[1]}" for "${bad[2]}" (${key}) and retrying`);
          delete cfv[key];
          continue;
        }
      }
      throw err;
    }
  }
  throw new Error("custom field retries exhausted");
}

// Lead functions only accept calls that came through the rate-limited
// /api/* route in netlify.toml. Direct /.netlify/functions/* calls skip the
// rate limit, so they are refused.
function cameViaApi(event) {
  return typeof event.path === "string" && event.path.startsWith("/api/");
}

module.exports = { pave, paveDroppingDeadFields, cameViaApi };
