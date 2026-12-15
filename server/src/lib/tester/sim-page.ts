/**
 * A PHONE IN THE BROWSER — /api/t/<key>/p/<token>/phones/<session>. The device's screen (frames on
 * request), taps and swipes on it, a box to type into, Home/Back, and the Feedback panel: what the
 * tester writes goes in with the phone's screen, the build and the feature (lib/tester/sims.ts).
 * Static shell; everything dynamic is put in with textContent.
 */
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));

export function simPage(opts: { projectName: string; base: string; back: string; platform: 'ios' | 'android' }): string {
  const phone = opts.platform === 'ios' ? 'iPhone' : 'Android phone';
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><meta name="referrer" content="no-referrer">
<title>${esc(opts.projectName)} — ${phone}</title>
<style>
:root{--bg:#f7f7f5;--card:#fff;--ink:#16161a;--muted:#5b5b66;--line:#e3e3e0;--accent:#16161a;--ok:#0a6b2d}
@media (prefers-color-scheme:dark){:root{--bg:#121214;--card:#1c1c20;--ink:#f1f1f3;--muted:#a3a3ad;--line:#2c2c32;--accent:#f1f1f3;--ok:#6fd492}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.5 system-ui,-apple-system,Segoe UI,sans-serif}
main{max-width:980px;margin:0 auto;padding:20px 16px 48px}h1{font-size:20px;margin:0}.sub{color:var(--muted);margin:2px 0 16px;font-size:13px}
.wrap{display:flex;gap:24px;align-items:flex-start;flex-wrap:wrap}
.phone{background:#000;border-radius:28px;padding:10px;width:min(100%,400px);position:relative}
#screen{display:block;width:100%;border-radius:20px;touch-action:none;user-select:none;-webkit-user-drag:none;cursor:pointer;background:#111;min-height:300px}
.status{position:absolute;inset:10px;display:flex;align-items:center;justify-content:center;text-align:center;color:#ddd;padding:24px;border-radius:20px;background:#111}
.side{flex:1;min-width:260px}.card{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:14px;margin:0 0 12px}
.btn{background:var(--accent);color:var(--bg);border:0;border-radius:8px;padding:8px 12px;cursor:pointer;font:inherit}
.btn.q{background:transparent;color:var(--ink);border:1px solid var(--line)}.row{display:flex;gap:8px;flex-wrap:wrap;align-items:center}
input,textarea{width:100%;border:1px solid var(--line);border-radius:8px;padding:8px;background:var(--bg);color:var(--ink);font:inherit}
textarea{min-height:90px}.meta{color:var(--muted);font-size:12px}.ok{color:var(--ok)}.err{color:#d33}h2{font-size:15px;margin:0 0 8px}
</style></head><body><main>
<a class="meta" href="${esc(opts.back)}">← your testing page</a>
<h1>${esc(opts.projectName)} on an ${phone}</h1>
<p class="sub" id="what">Starting…</p>
<div class="wrap">
  <div class="phone"><img id="screen" alt="The ${phone}'s screen" draggable="false"><div class="status" id="status">Starting the ${phone} — this takes about a minute…</div></div>
  <div class="side">
    <div class="card">
      <h2>Send feedback</h2>
      <p class="meta">It goes in with what the phone shows right now, and which build you are on.</p>
      <textarea id="note" placeholder="What did you notice? What did you expect?"></textarea>
      <div class="row" style="margin-top:8px"><button class="btn" id="send">Send feedback</button><span id="sent" class="meta"></span></div>
    </div>
    <div class="card">
      <h2>Control</h2>
      <p class="meta">Click to tap, drag to swipe.</p>
      <div class="row"><input id="text" placeholder="Type into the app" style="flex:1"><button class="btn q" id="type">Type</button></div>
      <div class="row" style="margin-top:8px">
        <button class="btn q" data-key="home">Home</button>
        ${opts.platform === 'android' ? '<button class="btn q" data-key="back">Back</button>' : ''}
        <button class="btn q" data-key="enter">Return</button><button class="btn q" data-key="delete">⌫</button>
        <span style="flex:1"></span><button class="btn q" id="end">End</button>
      </div>
      <p class="meta" id="ctl"></p>
    </div>
  </div>
</div>
<script>
(function(){
  var BASE = ${JSON.stringify(opts.base)};
  var img = document.getElementById('screen'), status = document.getElementById('status'), ctl = document.getElementById('ctl');
  var live = false, n = 0, viewOnly = false;
  function post(path, body){ return fetch(BASE + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) }); }
  function say(t){ status.textContent = t; status.hidden = false; }
  function poll(){
    fetch(BASE + '/status').then(function(r){ return r.json(); }).then(function(s){
      document.getElementById('what').textContent = [s.deviceName, s.version ? 'build ' + s.version : '', s.feature].filter(Boolean).join(' · ');
      if (s.status === 'live') { if (!live) { live = true; status.hidden = true; frame(); } }
      else if (s.status === 'starting') { setTimeout(poll, 2000); }
      else { live = false; say(s.status === 'failed' ? 'This phone could not start: ' + (s.error || 'unknown error') : (s.error || 'This session ended.') + ' Go back to your page to start another.'); }
      if (live) setTimeout(poll, 15000);
    }).catch(function(){ setTimeout(poll, 4000); });
  }
  function frame(){
    if (!live) return;
    var w = Math.min(800, Math.round(img.clientWidth * (window.devicePixelRatio || 1)) || 400);
    var next = new Image();
    next.onload = function(){ img.src = next.src; setTimeout(frame, 120); };
    next.onerror = function(){ setTimeout(function(){ fetch(BASE + '/status').then(function(r){ return r.json(); }).then(function(s){ if (s.status === 'live') frame(); else { live = false; poll(); } }); }, 1500); };
    next.src = BASE + '/frame.jpg?w=' + w + '&n=' + (n++);
  }
  function input(ev){
    if (!live) return;
    post('/input', ev).then(function(r){
      if (r.status === 409) { viewOnly = true; ctl.textContent = 'This phone is view-only right now — you can still look and send feedback.'; }
      else if (!r.ok) r.json().then(function(j){ ctl.textContent = j.error || 'That did not reach the phone.'; });
      else ctl.textContent = '';
    });
  }
  var start = null;
  function at(e){ var b = img.getBoundingClientRect(); return { x: Math.min(1, Math.max(0, (e.clientX - b.left) / b.width)), y: Math.min(1, Math.max(0, (e.clientY - b.top) / b.height)) }; }
  img.addEventListener('pointerdown', function(e){ e.preventDefault(); start = at(e); img.setPointerCapture(e.pointerId); });
  img.addEventListener('pointerup', function(e){
    if (!start) return; var end = at(e); var d = Math.hypot(end.x - start.x, end.y - start.y);
    input(d < 0.02 ? { type: 'tap', x: start.x, y: start.y } : { type: 'swipe', x: start.x, y: start.y, x2: end.x, y2: end.y });
    start = null;
  });
  document.getElementById('type').onclick = function(){ var t = document.getElementById('text'); if (t.value) { input({ type: 'text', text: t.value }); t.value = ''; } };
  document.getElementById('text').addEventListener('keydown', function(e){ if (e.key === 'Enter') document.getElementById('type').click(); });
  Array.prototype.forEach.call(document.querySelectorAll('[data-key]'), function(b){ b.onclick = function(){ input({ type: 'key', key: b.getAttribute('data-key') }); }; });
  document.getElementById('end').onclick = function(){ live = false; post('/end').then(function(){ say('Ended. Go back to your page to start another.'); }); };
  document.getElementById('send').onclick = function(){
    var note = document.getElementById('note').value.trim(), out = document.getElementById('sent');
    if (!note) { out.textContent = 'Write what you noticed first.'; return; }
    out.textContent = 'Sending…';
    post('/feedback', { note: note }).then(function(r){ return r.json().then(function(j){ return { ok: r.ok, j: j }; }); }).then(function(x){
      if (x.ok) { out.className = 'ok'; out.textContent = 'Sent — you can follow it on your page.'; document.getElementById('note').value = ''; }
      else { out.className = 'err'; out.textContent = x.j.error || 'Could not send.'; }
    }).catch(function(){ out.className = 'err'; out.textContent = 'Could not send.'; });
  };
  window.addEventListener('pagehide', function(){ live = false; });
  poll();
})();
</script>
</main></body></html>`;
}
