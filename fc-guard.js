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
  // Homepage + /contact forms (data-fc-lead="residential" | "gc").
  // These used to post straight to JobTread with a public key. They now post
  // to /api/jt-web-lead, which verifies the visitor and creates the JobTread
  // records server-side. Photos upload straight to JobTread storage using
  // one-time upload URLs the function hands out after verification.
  // On success the visitor goes to the form's data-success-url (thank-you
  // page, which fires the conversion event) exactly as before.
  function showFormMsg(f, html) {
    var box = f.querySelector('.fc-blocked');
    if (!box) {
      box = document.createElement('div');
      box.className = 'fc-blocked';
      box.setAttribute('role', 'alert');
      box.style.cssText = 'margin:12px 0 0;padding:12px 14px;border:1px solid #E24B4A;border-left:4px solid #E24B4A;background:#FDECEA;color:#8A1F1A;font-size:15px;line-height:1.5;text-align:left';
      var btn = f.querySelector('button[type="submit"],[data-submit-button]');
      (btn && btn.parentNode ? btn.parentNode : f).appendChild(box);
    }
    box.innerHTML = html;
    box.style.display = 'block';
  }
  var CONTACT_HTML = 'Please call <a href="tel:8028481848" style="color:#8A1F1A;font-weight:600">802-848-1848</a> or email <a href="mailto:estimates@forthrightvt.com" style="color:#8A1F1A;font-weight:600">estimates@forthrightvt.com</a> and we\'ll take it from there.';

  function postLead(body) {
    return window.fcGuard().then(function (g) {
      return fetch('/api/jt-web-lead', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(Object.assign(body, g))
      });
    });
  }

  function putFile(file, req, onProgress) {
    return new Promise(function (resolve) {
      try {
        var x = new XMLHttpRequest();
        x.open(req.method || 'PUT', req.url);
        var h = req.headers || {};
        for (var k in h) x.setRequestHeader(k, h[k]);
        x.upload.onprogress = function (ev) { if (ev.total) onProgress(ev.loaded / ev.total); };
        x.onloadend = function () { resolve(x.status >= 200 && x.status < 300); };
        x.send(file);
      } catch (e) { resolve(false); }
    });
  }

  function uploadPhotos(files, setText) {
    if (!files.length) return Promise.resolve({ ok: true, uploads: [] });
    setText('Uploading photos&hellip;');
    return postLead({ step: 'uploads', files: files.map(function (f) { return { name: f.name, size: f.size, type: f.type }; }) })
      .then(function (r) {
        if (r.status === 403) return { blocked: true };
        if (!r.ok) return { ok: true, uploads: [], failed: files.length };
        return r.json().then(function (d) {
          var reqs = (d && d.uploads) || [];
          var done = [], failed = 0, i = 0;
          function next() {
            if (i >= files.length) return Promise.resolve({ ok: true, uploads: done, failed: failed });
            var file = files[i], req = reqs[i], idx = i++;
            if (!req || !req.url) { failed++; return next(); }
            return putFile(file, req, function (frac) {
              setText('Uploading ' + Math.floor(((idx + frac) / files.length) * 100) + '%&hellip;');
            }).then(function (ok) {
              if (ok) done.push({ name: file.name, uploadRequestId: req.id }); else failed++;
              return next();
            });
          }
          return next();
        });
      }, function () { return { ok: true, uploads: [], failed: files.length }; });
  }

  document.addEventListener('submit', function (e) {
    var f = e.target;
    if (!f || !f.matches || !f.matches('form[data-fc-lead]')) return;
    e.preventDefault();
    if (f.__fcBusy) return;
    f.__fcBusy = true;
    var btn = f.querySelector('button[type="submit"],[data-submit-button]');
    var orig = btn ? btn.innerHTML : '';
    function setText(t) { if (btn) btn.innerHTML = t; }
    function reset() { f.__fcBusy = false; if (btn) { btn.innerHTML = orig; btn.disabled = false; } }
    if (btn) btn.disabled = true;
    setText('Sending&hellip;');
    var old = f.querySelector('.fc-blocked'); if (old) old.style.display = 'none';

    function v(n) { var el = f.querySelector('[name="' + n + '"]'); return el ? String(el.value || '') : ''; }
    function radio(n) { var el = f.querySelector('[name="' + n + '"]:checked'); return el ? el.value : ''; }
    function checks(n) { return [].map.call(f.querySelectorAll('[name="' + n + '"]:checked'), function (x) { return x.value; }).join(', '); }
    var form = f.getAttribute('data-fc-lead');
    var fields = {
      name: v('contact.name'), email: v('contact.custom.22PWNRRPMVk4'), phone: v('contact.custom.22PWNRRPPj9m'),
      address: v('location.address'), trade: radio('job.custom.22PbMPk2X4Uu'), details: v('job.custom.22PbMQCpVRmv'),
      howHeard: v('account.custom.22PWNRRPJWZZ'), attribution: v('account.custom.22PbJMZYZU3t'),
      company: v('account.custom.22PbFF37nkW3'), title: v('contact.title'),
      scope: checks('account.custom.22PbFFQwGdxn'), bidDeadline: v('account.custom.22PbFFXR3NQM'),
      description: v('account.custom.22PbFDfMUfzU'), source: f.getAttribute('data-fc-source') || ''
    };
    var fileInput = f.querySelector('input[type="file"]');
    var files = fileInput && fileInput.files ? [].slice.call(fileInput.files, 0, 10) : [];

    uploadPhotos(files, setText).then(function (up) {
      if (up.blocked) return { status: 403 };
      setText('Sending&hellip;');
      return postLead({ step: 'submit', form: form, f: fields, uploads: up.uploads }).then(function (r) { return { status: r.status }; });
    }).then(function (res) { return res; }, function () { return { status: 0 }; })
    .then(function (res) {
      window.dataLayer = window.dataLayer || [];
      if (res.status === 200) {
        var url = f.getAttribute('data-success-url');
        setText('Sent');
        if (url) { window.location.assign(url); } else { reset(); showFormMsg(f, 'Thanks, we got it. We\'ll be in touch within one business day.'); }
        return;
      }
      reset();
      window.dataLayer.push({ event: 'form_submit_error', form_id: 'jt_' + form, status: res.status === 403 ? 'verification_failed' : (res.status || 'network_error') });
      showFormMsg(f, 'We couldn\'t send your request. ' + CONTACT_HTML);
    });
  }, true);
})();
