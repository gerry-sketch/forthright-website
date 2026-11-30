// Phase 1 spam protection (Nov 2026). Shared by lead functions.
// Checks, in order: honeypot, time on page, Cloudflare Turnstile token.
// Fails OPEN only when Cloudflare itself can't be reached (or the secret is
// missing), so an outage never costs a real lead. Those are logged as
// [SPAM-FLAG] for review.

const VERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";
const ALLOWED_HOSTS = ["forthrightvt.com", "www.forthrightvt.com"];
const MIN_ELAPSED_MS = 3000;

async function checkSubmission(p, headers) {
  headers = headers || {};
  const ip = headers["x-nf-client-connection-ip"] || headers["client-ip"] || "";

  if (p.fc_hp_field) return { accepted: false, reason: "honeypot", ip };

  // Elapsed time is measured on the visitor's own clock, so clock skew
  // between browser and server can't cause false rejects.
  const elapsed = Number(p.fc_elapsed);
  if (!Number.isFinite(elapsed) || elapsed < MIN_ELAPSED_MS) {
    return { accepted: false, reason: "too_fast_or_missing:" + p.fc_elapsed, ip };
  }

  const secret = process.env.TURNSTILE_SECRET_KEY;
  if (!secret) return { accepted: true, flagged: true, reason: "turnstile_unverified:no_secret", ip };
  if (!p.turnstileToken) return { accepted: false, reason: "turnstile_missing", ip };

  let data;
  try {
    const body = new URLSearchParams({ secret, response: String(p.turnstileToken) });
    if (ip) body.set("remoteip", ip);
    const r = await fetch(VERIFY_URL, { method: "POST", body, signal: AbortSignal.timeout(5000) });
    data = await r.json();
  } catch (err) {
    return { accepted: true, flagged: true, reason: "turnstile_unverified:" + err.message, ip };
  }

  if (!data || !data.success) {
    // TEMPORARY (Nov 30): a real browser was rejected here. Until the cause
    // is confirmed, log and let the lead through instead of blocking.
    return { accepted: true, flagged: true, reason: "turnstile_failed:" + ((data && data["error-codes"]) || []).join(","), ip };
  }
  if (data.hostname && !ALLOWED_HOSTS.includes(data.hostname)) {
    return { accepted: false, reason: "turnstile_bad_host:" + data.hostname, ip };
  }
  return { accepted: true, flagged: false, reason: "ok", ip };
}

function stripGuardFields(p) {
  delete p.turnstileToken;
  delete p.fc_hp_field;
  delete p.fc_elapsed;
  return p;
}

module.exports = { checkSubmission, stripGuardFields };
