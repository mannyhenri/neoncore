/**
 * THE FEEDBACK BUTTON — served at /api/t/<key>/feedback.js and added to the app under test with one
 * <script> tag (grown from the QA recorder, lib/qa/recorder.ts).
 *
 * It captures, only when the tester presses Send:
 *   · their note;
 *   · an optional screenshot, shown to them first, with a rectangle tool to black out anything
 *     private (html2canvas, loaded only when asked; a picked or pasted image when it cannot load);
 *   · the last 20 console errors and failed requests, and the page URL;
 *   · the build and feature: <meta name="neoncore-build"> / <meta name="neoncore-feature">, else
 *     window.NEONCORE_BUILD = {build, feature}, else "unknown".
 *
 * The tester's identity comes from their personal link: the app is opened with ?nc_tester=<token>
 * once, and the script keeps it in localStorage. Without it, feedback is anonymous.
 * Everything is drawn inside a shadow root so the app's CSS cannot reach it and it cannot reach the app's.
 */

export const HTML2CANVAS_URL = 'https://cdnjs.cloudflare.com/ajax/libs/html2canvas/1.4.1/html2canvas.min.js';

export function feedbackScript(): string {
  return `/* NeonCore tester feedback — a button that sends what you noticed, with a screenshot you can black out. */
(function () {
  if (window.__neoncoreFeedback) return; window.__neoncoreFeedback = true;
  var me = document.currentScript;
  var BASE = (me && me.src ? me.src : '').replace(/\\/feedback\\.js(\\?.*)?$/, '');
  if (!BASE) return;
  var KEY = BASE.split('/').pop();
  var STORE = 'neoncore.tester.' + KEY;

  // ── who: the personal link's token, kept once seen ─────────────────────────────
  var tester = '';
  try {
    var q = new URLSearchParams(location.search).get('nc_tester') || new URLSearchParams(location.hash.replace(/^#/, '')).get('nc_tester');
    if (q) localStorage.setItem(STORE, q);
    tester = localStorage.getItem(STORE) || '';
  } catch (e) {}

  // ── the last 20 console errors and failed requests ─────────────────────────────
  var lines = [];
  function keep(kind, text) { lines.push({ kind: kind, text: String(text).slice(0, 500), at: Date.now() }); if (lines.length > 20) lines.shift(); }
  var origError = console.error;
  console.error = function () { try { keep('error', Array.prototype.map.call(arguments, function (a) { return a && a.stack ? a.stack : (typeof a === 'object' ? JSON.stringify(a) : String(a)); }).join(' ')); } catch (e) {} return origError.apply(console, arguments); };
  window.addEventListener('error', function (e) { keep('error', (e.message || 'error') + (e.filename ? ' at ' + e.filename + ':' + e.lineno : '')); });
  window.addEventListener('unhandledrejection', function (e) { keep('error', 'unhandled rejection: ' + (e.reason && e.reason.stack ? e.reason.stack : e.reason)); });
  if (window.fetch) {
    var origFetch = window.fetch;
    window.fetch = function (input, init) {
      var url = typeof input === 'string' ? input : (input && input.url) || '';
      var method = (init && init.method) || (input && input.method) || 'GET';
      return origFetch.apply(this, arguments).then(function (r) { if (!r.ok && url.indexOf(BASE) !== 0) keep('request', method + ' ' + url + ' → ' + r.status); return r; },
        function (err) { if (url.indexOf(BASE) !== 0) keep('request', method + ' ' + url + ' → failed: ' + err); throw err; });
    };
  }
  var X = window.XMLHttpRequest && window.XMLHttpRequest.prototype;
  if (X) {
    var open = X.open, send = X.send;
    X.open = function (m, u) { this.__nc = m + ' ' + u; return open.apply(this, arguments); };
    X.send = function () { var x = this; x.addEventListener('loadend', function () { if (x.status === 0 || x.status >= 400) keep('request', x.__nc + ' → ' + (x.status || 'failed')); }); return send.apply(this, arguments); };
  }

  function buildInfo() {
    var m = function (n) { var el = document.querySelector('meta[name="' + n + '"]'); return el ? el.getAttribute('content') || '' : ''; };
    var w = window.NEONCORE_BUILD || {};
    return { build: m('neoncore-build') || w.build || 'unknown', feature: m('neoncore-feature') || w.feature || 'unknown' };
  }

  // ── the panel ──────────────────────────────────────────────────────────────────
  var host, root, shot = null, boxes = [], img = null;
  function el(tag, attrs, kids) { var e = document.createElement(tag); for (var k in (attrs || {})) { if (k === 'text') e.textContent = attrs[k]; else e.setAttribute(k, attrs[k]); } (kids || []).forEach(function (c) { e.appendChild(c); }); return e; }
  var CSS = ':host{all:initial}*{box-sizing:border-box;font:14px/1.4 system-ui,-apple-system,Segoe UI,sans-serif}'
    + '.fab{position:fixed;right:16px;bottom:16px;z-index:2147483646;background:#111;color:#fff;border:0;border-radius:999px;padding:10px 16px;cursor:pointer;box-shadow:0 4px 16px rgba(0,0,0,.25)}'
    + '.panel{position:fixed;right:16px;bottom:64px;z-index:2147483647;width:min(380px,calc(100vw - 32px));max-height:calc(100vh - 96px);overflow:auto;background:#fff;color:#111;border-radius:12px;box-shadow:0 8px 32px rgba(0,0,0,.3);padding:16px;display:none}'
    + '.panel.open{display:block}h2{font-size:16px;font-weight:600;margin:0 0 8px}textarea{width:100%;min-height:96px;border:1px solid #ccc;border-radius:8px;padding:8px;resize:vertical}'
    + '.row{display:flex;gap:8px;margin-top:8px;flex-wrap:wrap}button.b{border:1px solid #ccc;background:#f6f6f6;border-radius:8px;padding:8px 12px;cursor:pointer;color:#111}button.p{background:#111;color:#fff;border-color:#111}'
    + 'canvas{width:100%;border:1px solid #ccc;border-radius:8px;margin-top:8px;cursor:crosshair;touch-action:none}.hint{color:#555;font-size:12px;margin-top:4px}.ok{color:#0a6b2d}.err{color:#b00020}a{color:#0645ad}';
  function mount() {
    host = el('div', { 'data-neoncore-feedback': '' });
    root = host.attachShadow ? host.attachShadow({ mode: 'open' }) : host;
    root.appendChild(el('style', { text: CSS }));
    var fab = el('button', { class: 'fab', type: 'button', text: 'Feedback' });
    var panel = el('div', { class: 'panel', role: 'dialog', 'aria-label': 'Send feedback' });
    var note = el('textarea', { placeholder: 'What did you notice? What did you expect?' });
    var canvas = el('canvas'); canvas.style.display = 'none';
    var hint = el('div', { class: 'hint' });
    var status = el('div', { class: 'hint' });
    var file = el('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp' }); file.style.display = 'none';
    var add = el('button', { class: 'b', type: 'button', text: 'Add screenshot' });
    var pick = el('button', { class: 'b', type: 'button', text: 'Pick an image' });
    var undo = el('button', { class: 'b', type: 'button', text: 'Undo box' }); undo.style.display = 'none';
    var drop = el('button', { class: 'b', type: 'button', text: 'Remove screenshot' }); drop.style.display = 'none';
    var sendB = el('button', { class: 'b p', type: 'button', text: 'Send' });
    panel.appendChild(el('h2', { text: 'Send feedback' }));
    panel.appendChild(note);
    panel.appendChild(el('div', { class: 'row' }, [add, pick, undo, drop, file]));
    panel.appendChild(canvas); panel.appendChild(hint);
    panel.appendChild(el('div', { class: 'row' }, [sendB]));
    panel.appendChild(status);
    root.appendChild(fab); root.appendChild(panel);
    document.body.appendChild(host);

    fab.addEventListener('click', function () { panel.classList.toggle('open'); if (panel.classList.contains('open')) note.focus(); });

    function draw() {
      if (!img) { canvas.style.display = 'none'; undo.style.display = drop.style.display = 'none'; hint.textContent = ''; return; }
      canvas.width = img.width; canvas.height = img.height; canvas.style.display = 'block';
      var c = canvas.getContext('2d'); c.drawImage(img, 0, 0); c.fillStyle = '#000';
      boxes.forEach(function (b) { c.fillRect(b.x, b.y, b.w, b.h); });
      undo.style.display = boxes.length ? '' : 'none'; drop.style.display = '';
      hint.textContent = 'Drag over anything private to black it out. Only what you see here is sent.';
    }
    function useImage(src) { var i = new Image(); i.onload = function () { img = i; boxes = []; draw(); }; i.src = src; }
    function scale(e) { var r = canvas.getBoundingClientRect(); return { x: (e.clientX - r.left) * canvas.width / r.width, y: (e.clientY - r.top) * canvas.height / r.height }; }
    var start = null;
    canvas.addEventListener('pointerdown', function (e) { start = scale(e); canvas.setPointerCapture(e.pointerId); });
    canvas.addEventListener('pointerup', function (e) {
      if (!start) return; var end = scale(e);
      var b = { x: Math.min(start.x, end.x), y: Math.min(start.y, end.y), w: Math.abs(end.x - start.x), h: Math.abs(end.y - start.y) };
      start = null; if (b.w > 4 && b.h > 4) { boxes.push(b); draw(); }
    });
    undo.addEventListener('click', function () { boxes.pop(); draw(); });
    drop.addEventListener('click', function () { img = null; boxes = []; draw(); });
    pick.addEventListener('click', function () { file.click(); });
    file.addEventListener('change', function () { var f = file.files && file.files[0]; if (!f) return; var r = new FileReader(); r.onload = function () { useImage(r.result); }; r.readAsDataURL(f); file.value = ''; });
    note.addEventListener('paste', function (e) { var it = e.clipboardData && e.clipboardData.files && e.clipboardData.files[0]; if (it && /^image\\//.test(it.type)) { var r = new FileReader(); r.onload = function () { useImage(r.result); }; r.readAsDataURL(it); } });
    add.addEventListener('click', function () {
      status.textContent = 'Taking the screenshot…'; status.className = 'hint';
      function take() {
        panel.style.visibility = 'hidden';
        window.html2canvas(document.body, { logging: false, useCORS: true, scale: Math.min(window.devicePixelRatio || 1, 2), ignoreElements: function (n) { return n === host; } })
          .then(function (cv) { panel.style.visibility = ''; status.textContent = ''; useImage(cv.toDataURL('image/png')); })
          .catch(function () { panel.style.visibility = ''; status.textContent = 'The page could not be captured — pick or paste an image instead.'; });
      }
      if (window.html2canvas) return take();
      var s = document.createElement('script'); s.src = ${JSON.stringify(HTML2CANVAS_URL)};
      s.onload = take; s.onerror = function () { status.textContent = 'Screenshots are blocked here — pick or paste an image instead.'; };
      document.head.appendChild(s);
    });

    function encoded() {
      if (!img) return null;
      var q = 0.85, w = canvas.width, h = canvas.height, out = canvas.toDataURL('image/jpeg', q);
      while (out.length * 0.75 > 1900000 && w > 400) {
        w = Math.round(w * 0.75); h = Math.round(h * 0.75);
        var t = document.createElement('canvas'); t.width = w; t.height = h; t.getContext('2d').drawImage(canvas, 0, 0, w, h);
        out = t.toDataURL('image/jpeg', q);
      }
      return out;
    }
    sendB.addEventListener('click', function () {
      var text = note.value.trim(); if (!text) { status.textContent = 'Write what you noticed first.'; status.className = 'hint err'; return; }
      sendB.disabled = true; status.textContent = 'Sending…'; status.className = 'hint';
      var info = buildInfo();
      fetch(BASE + '/feedback', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
        note: text, url: location.href, build: info.build, feature: info.feature, console: lines, screenshot: encoded(), tester: tester, userAgent: navigator.userAgent,
      }) }).then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j }; }); }).then(function (res) {
        sendB.disabled = false;
        if (!res.ok) { status.textContent = res.j && res.j.error ? res.j.error : 'It did not send — try again.'; status.className = 'hint err'; return; }
        note.value = ''; img = null; boxes = []; draw();
        status.className = 'hint ok'; status.textContent = 'Sent — thank you. ';
        if (res.j.page) { var a = el('a', { href: res.j.page, target: '_blank', rel: 'noopener', text: 'See your items' }); status.appendChild(a); }
      }).catch(function () { sendB.disabled = false; status.textContent = 'It did not send — check your connection and try again.'; status.className = 'hint err'; });
    });
  }
  if (document.body) mount(); else document.addEventListener('DOMContentLoaded', mount);
})();
`;
}
