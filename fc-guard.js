// Forthright form guard (Phase 1 spam protection, Nov 2026).
// Adds a Cloudflare Turnstile token, a hidden honeypot field, and the time
// since page load to every lead submission. The Netlify function verifies all
// three server-side (netlify/lib/spam-check.js) before anything reaches
// JobTread. Real visitors normally see nothing; Turnstile only shows a small
// box in the bottom-right corner if it needs the visitor to click.
(function () {
  var SITE_KEY = '0x4AAAAAAGZqd6xZF5iJ2EMW';
  var loadedAt = Date.now();
  var widgetId = null;

  function addHoneypots() {
    document.querySelectorAll('form').forEach(function (f) {
      if (f.querySelector('input.fc-hp')) return;
      var w = document.createElement('div');
      w.setAttribute('aria-hidden', 'true');
      w.style.cssText = 'position:absolute;left:-9999px;top:auto;width:1px;height:1px;overflow:hidden;';
      w.innerHTML = '<label>Leave this field empty<input type="text" class="fc-hp" tabindex="-1" autocomplete="off"></label>';
      f.appendChild(w);
    });
  }

  function honeypotValue() {
    var v = '';
    document.querySelectorAll('input.fc-hp').forEach(function (i) { if (i.value) v = i.value; });
    return v;
  }

  window.fcTurnstileLoaded = function () {
    try {
      var box = document.createElement('div');
      box.id = 'fc-turnstile';
      box.style.cssText = 'position:fixed;right:12px;bottom:12px;z-index:9999;';
      document.body.appendChild(box);
      widgetId = window.turnstile.render(box, {
        sitekey: SITE_KEY,
        appearance: 'interaction-only',
        action: 'lead_form'
      });
    } catch (e) {}
  };

  function init() {
    addHoneypots();
    var s = document.createElement('script');
    s.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?onload=fcTurnstileLoaded&render=explicit';
    s.async = true;
    s.defer = true;
    document.head.appendChild(s);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();

  // Resolves (never rejects) with the fields to merge into a submission.
  // Waits up to 10s for Turnstile to finish, then resets the widget because
  // tokens are single use (so a retry gets a fresh one).
  // Waits up to 45s. If the token is not ready after 3s (slow phone, or
  // Cloudflare wants a click), a short note appears next to the widget so the
  // visitor knows to tap it. Resets after use so a retry gets a fresh token.
  function setNote(show) {
    var n = document.getElementById('fc-turnstile-note');
    if (!n && show) {
      n = document.createElement('div');
      n.id = 'fc-turnstile-note';
      n.style.cssText = 'position:fixed;right:12px;bottom:84px;z-index:10000;max-width:300px;padding:10px 12px;background:#1C1C1C;color:#fff;font:600 15px/1.4 Barlow,Arial,sans-serif;border-radius:6px;box-shadow:0 4px 14px rgba(0,0,0,.25)';
      n.textContent = 'One quick security check. If a box appears in the corner, tap it and your request will send.';
      document.body.appendChild(n);
    }
    if (n) n.style.display = show ? 'block' : 'none';
  }
  window.fcGuard = function () {
    return new Promise(function (resolve) {
      var start = Date.now();
      (function poll() {
        var token = '';
        try { if (window.turnstile && widgetId !== null) token = window.turnstile.getResponse(widgetId) || ''; } catch (e) {}
        var waited = Date.now() - start;
        if (token || waited > 45000) {
          setNote(false);
          try { if (token) window.turnstile.reset(widgetId); } catch (e) {}
          resolve({ turnstileToken: token, fc_hp_field: honeypotValue(), fc_elapsed: Date.now() - loadedAt });
        } else {
          if (waited > 3000) setNote(true);
          setTimeout(poll, 250);
        }
      })();
    });
  };
  // JobTread-embedded forms (homepage, /contact). JobTread's script listens
  // for the form's submit event. This capture-phase listener runs first,
  // holds the submit, verifies the visitor with /.netlify/functions/verify-human,
  // then re-fires submit so JobTread sends the form exactly as before.
  // Only an explicit 403 blocks. A network or server problem lets the form
  // through, so a real lead is never lost to our own outage.
  function jtVal(f, name) {
    var el = f.querySelector('[name="' + name + '"]');
    return el ? String(el.value || '').slice(0, 200) : '';
  }
  function showBlocked(f) {
    var box = f.querySelector('.fc-blocked');
    if (!box) {
      box = document.createElement('div');
      box.className = 'fc-blocked';
      box.setAttribute('role', 'alert');
      box.style.cssText = 'margin:12px 0 0;padding:12px 14px;border:1px solid #E24B4A;border-left:4px solid #E24B4A;background:#FDECEA;color:#8A1F1A;font-size:15px;line-height:1.5;text-align:left';
      box.innerHTML = 'We couldn\'t send your request. Please call <a href="tel:8028481848" style="color:#8A1F1A;font-weight:600">802-848-1848</a> or email <a href="mailto:estimates@forthrightvt.com" style="color:#8A1F1A;font-weight:600">estimates@forthrightvt.com</a> and we\'ll take it from there.';
      var btn = f.querySelector('[data-submit-button]');
      (btn && btn.parentNode ? btn.parentNode : f).appendChild(box);
    }
    box.style.display = 'block';
  }
  document.addEventListener('submit', function (e) {
    var f = e.target;
    if (!f || !f.matches || !f.matches('form[data-jobtread-web-form]')) return;
    if (f.__fcPass) { f.__fcPass = false; return; }
    e.preventDefault();
    e.stopImmediatePropagation();
    if (f.__fcBusy) return;
    f.__fcBusy = true;
    var btn = f.querySelector('[data-submit-button]');
    var orig = btn ? btn.innerHTML : '';
    if (btn) { btn.innerHTML = 'Sending&hellip;'; btn.disabled = true; }
    var old = f.querySelector('.fc-blocked'); if (old) old.style.display = 'none';
    window.fcGuard().then(function (g) {
      var lead = {
        form: (f.dataset.key || '').slice(0, 8),
        name: jtVal(f, 'contact.name'),
        email: jtVal(f, 'contact.custom.22PWNRRPMVk4'),
        phone: jtVal(f, 'contact.custom.22PWNRRPPj9m'),
        address: jtVal(f, 'location.address')
      };
      return fetch('/.netlify/functions/verify-human', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(Object.assign(lead, g))
      });
    }).then(function (r) { return r.status; }, function () { return 0; })
    .then(function (status) {
      f.__fcBusy = false;
      if (btn) { btn.innerHTML = orig; btn.disabled = false; }
      if (status === 403) {
        showBlocked(f);
        window.dataLayer = window.dataLayer || [];
        window.dataLayer.push({ event: 'form_submit_error', form_id: 'jobtread_' + (f.dataset.key || '').slice(0, 8), status: 'verification_failed' });
        return;
      }
      f.__fcPass = true;
      f.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
  }, true);
})();
