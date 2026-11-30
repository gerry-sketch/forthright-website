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
      if (f.querySelector('input[name="fc_hp_field"]')) return;
      var w = document.createElement('div');
      w.setAttribute('aria-hidden', 'true');
      w.style.cssText = 'position:absolute;left:-9999px;top:auto;width:1px;height:1px;overflow:hidden;';
      w.innerHTML = '<label>Leave this field empty<input type="text" name="fc_hp_field" tabindex="-1" autocomplete="off"></label>';
      f.appendChild(w);
    });
  }

  function honeypotValue() {
    var v = '';
    document.querySelectorAll('input[name="fc_hp_field"]').forEach(function (i) { if (i.value) v = i.value; });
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
  window.fcGuard = function () {
    return new Promise(function (resolve) {
      var start = Date.now();
      (function poll() {
        var token = '';
        try { if (window.turnstile && widgetId !== null) token = window.turnstile.getResponse(widgetId) || ''; } catch (e) {}
        if (token || Date.now() - start > 10000) {
          try { if (token) window.turnstile.reset(widgetId); } catch (e) {}
          resolve({ turnstileToken: token, fc_hp_field: honeypotValue(), fc_elapsed: Date.now() - loadedAt });
        } else {
          setTimeout(poll, 250);
        }
      })();
    });
  };
})();
