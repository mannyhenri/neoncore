/**
 * THE TESTER'S PAGE — /api/t/<key>/p/<token>. Their items and what became of each (TesterChannel,
 * groups.ts itemStatus), the owner's questions with a reply box, a link that opens the app with
 * their identity, and a plain form for sending feedback without the in-app button.
 *
 * The shell is static; the data comes from JSON beside it and is put in with textContent, so
 * nothing a tester or the owner wrote is ever parsed as HTML.
 */

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));

/** Can someone who is not on this Mac open it? Not localhost, 127.x, ::1 or 0.0.0.0 — and it must be a web address. */
export function reachable(url: string): boolean {
  try {
    const u = new URL(url);
    const h = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    return /^https?:$/.test(u.protocol) && !(h === 'localhost' || h.endsWith('.localhost') || /^127\./.test(h) || h === '::1' || h === '0.0.0.0');
  } catch { return false; }
}

export function testerPage(opts: { projectName: string; testerName: string; appUrl: string; token: string }): string {
  // An address on the owner's own machine (their dev server) is "This site can't be reached" for a
  // tester: no button — the rounds and previews below carry links that work from anywhere.
  const open = reachable(opts.appUrl) ? `${opts.appUrl}${opts.appUrl.includes('?') ? '&' : '?'}nc_tester=${encodeURIComponent(opts.token)}` : '';
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><meta name="referrer" content="no-referrer">
<title>${esc(opts.projectName)} — testing</title>
<style>
:root{--bg:#f7f7f5;--card:#fff;--ink:#16161a;--muted:#5b5b66;--line:#e3e3e0;--accent:#16161a;--ok:#0a6b2d;--warn:#8a5a00}
@media (prefers-color-scheme:dark){:root{--bg:#121214;--card:#1c1c20;--ink:#f1f1f3;--muted:#a3a3ad;--line:#2c2c32;--accent:#f1f1f3;--ok:#6fd492;--warn:#f0c060}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.5 system-ui,-apple-system,Segoe UI,sans-serif}
main{max-width:720px;margin:0 auto;padding:24px 16px 64px}h1{font-size:22px;margin:0 0 4px}h2{font-size:16px;margin:28px 0 8px}
.sub{color:var(--muted);margin:0 0 16px}.btn{display:inline-block;background:var(--accent);color:var(--bg);border:0;border-radius:8px;padding:10px 14px;text-decoration:none;cursor:pointer;font:inherit}
.card{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:14px;margin:10px 0}
.top{display:flex;justify-content:space-between;gap:12px;align-items:baseline}.pill{font-size:12px;border:1px solid var(--line);border-radius:999px;padding:2px 10px;white-space:nowrap}
.pill.fixed,.pill.answered{color:var(--ok);border-color:currentColor}.pill.needs_info,.pill.to_check,.pill.with_team{color:var(--warn);border-color:currentColor}
.btn.q{background:transparent;color:var(--ink);border:1px solid var(--line)}
.note{white-space:pre-wrap;word-break:break-word;margin:6px 0}.meta{color:var(--muted);font-size:12px}
.msg{border-left:3px solid var(--line);padding:4px 10px;margin:8px 0;white-space:pre-wrap}.msg.owner{border-color:var(--warn)}
select{border:1px solid var(--line);border-radius:8px;padding:6px 8px;background:var(--bg);color:var(--ink);font:inherit;max-width:100%}
textarea{width:100%;min-height:80px;border:1px solid var(--line);border-radius:8px;padding:8px;background:var(--bg);color:var(--ink);font:inherit}
.row{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-top:8px}.err{color:#d33}.ok{color:var(--ok)}
ol.steps{margin:8px 0 4px;padding-left:22px}ol.steps li{margin:4px 0}.q{border-top:1px solid var(--line);padding-top:10px;margin-top:10px}
.choice{display:inline-flex;align-items:center;gap:4px;border:1px solid var(--line);border-radius:999px;padding:4px 12px;cursor:pointer}
.choice input{margin:0}.done{color:var(--ok);font-size:13px}
</style></head>
<body><main>
<h1>${esc(opts.projectName)}</h1>
<p class="sub">Hi ${esc(opts.testerName)} — this page shows what you sent and what happened to it.</p>
${open ? `<p><a class="btn" href="${esc(open)}" target="_blank" rel="noopener">Open the app</a></p><p class="meta">Use the Feedback button inside the app: it can add a screenshot and the details the team needs.</p>` : ''}
<div id="rounds-wrap" hidden><h2>What to test</h2><div class="meta">For each new version: follow the steps, then answer the questions. Your answers tell the team whether it works — and whether a problem is everyone's or just yours.</div><div id="rounds"></div></div>
<div id="issues-wrap" hidden><h2>Issues other testers found</h2><div class="meta">Do you see the same thing? Tell us either way — it shows the team whether a problem is everyone's or one person's.</div><div id="issues"></div></div>
<div id="previews-wrap" hidden><h2>Ready to try</h2><div id="previews"></div></div>
<div id="install"></div><div id="phones-wrap" hidden><h2>Try it on a phone — in your browser</h2><div class="meta">A real iPhone simulator or Android emulator runs the newest build; you tap and type on it here. Use “Send feedback” next to the phone: it includes what the phone shows.</div><div id="phones"></div></div>
<div id="installs-wrap" hidden><h2>Install the app</h2><div id="installs"></div></div>
<h2>Send feedback here</h2>
<div class="card">
  <textarea id="note" placeholder="What did you notice? What did you expect?"></textarea>
  <div class="row" id="build-row" hidden><label class="meta" for="build">Which build?</label><select id="build"></select></div>
  <div class="row"><input id="file" type="file" accept="image/png,image/jpeg,image/webp"><button class="btn" id="send" type="button">Send</button></div>
  <div id="sent" class="meta"></div>
</div>
<h2>Your items</h2>
<div id="items"><p class="meta">Loading…</p></div>
</main>
<script>
(function () {
  var BASE = location.pathname.replace(/\\/$/, '');
  var list = document.getElementById('items');
  function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
  function when(s) { try { return new Date(s).toLocaleString(); } catch (e) { return s; } }
  function render(items) {
    list.textContent = '';
    if (!items.length) { list.appendChild(el('p', 'meta', 'Nothing yet.')); return; }
    items.forEach(function (it) {
      var c = el('div', 'card');
      var top = el('div', 'top'); top.appendChild(el('strong', '', it.title)); top.appendChild(el('span', 'pill ' + it.status, it.statusWords)); c.appendChild(top);
      c.appendChild(el('div', 'note', it.note));
      c.appendChild(el('div', 'meta', 'Sent ' + when(it.createdAt) + (it.url ? ' · ' + it.url : '')));
      if (it.ownerNote) c.appendChild(el('div', 'msg owner', it.ownerNote));
      if (it.status === 'to_check') c.appendChild(el('div', 'msg owner', 'This is fixed in ' + (it.checkVersion || 'the newest build') + '. Please try it and tell us whether it works for you now.'));
      if (it.tryIt && /^https?:/.test(it.tryIt) && (it.status === 'to_check' || it.status === 'fixed')) { var tl = el('a', 'btn', 'Try the fix'); tl.href = it.tryIt; if (it.tryIt.indexOf('#') < 0) { tl.target = '_blank'; tl.rel = 'noopener'; } var tr = el('div', 'row'); tr.appendChild(tl); c.appendChild(tr); }
      if (it.status === 'to_check') {
        var cr = el('div', 'row'), cs = el('span', 'meta'), ct = el('textarea'); ct.placeholder = 'Still broken? Say what you see now.'; ct.hidden = true;
        var ok = el('button', 'btn', 'Works now'); ok.type = 'button';
        var bad = el('button', 'btn q', 'Still broken'); bad.type = 'button';
        var check = function (verdict) {
          ok.disabled = bad.disabled = true;
          fetch(BASE + '/items/' + it.id + '/check', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ verdict: verdict, note: ct.value }) })
            .then(function (r) { return r.json().then(function (j) { if (!r.ok) throw new Error(j.error || 'not sent'); }); })
            .then(load).catch(function (e) { ok.disabled = bad.disabled = false; cs.textContent = e.message; cs.className = 'err'; });
        };
        ok.onclick = function () { check('works'); };
        bad.onclick = function () { if (ct.hidden) { ct.hidden = false; ct.focus(); bad.textContent = 'Send: still broken'; return; } if (!ct.value.trim()) { cs.textContent = 'Say what you see now.'; return; } check('broken'); };
        cr.appendChild(ok); cr.appendChild(bad); cr.appendChild(cs); c.appendChild(ct); c.appendChild(cr);
      }
      it.messages.forEach(function (m) { c.appendChild(el('div', 'msg ' + m.author, (m.author === 'owner' ? 'Team: ' : 'You: ') + m.text)); });
      if (it.status === 'needs_info') {
        var t = el('textarea'); t.placeholder = 'Your answer';
        var b = el('button', 'btn', 'Reply'); b.type = 'button';
        var s = el('span', 'meta');
        b.onclick = function () {
          if (!t.value.trim()) return; b.disabled = true;
          fetch(BASE + '/items/' + it.id + '/reply', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: t.value }) })
            .then(function (r) { return r.json().then(function (j) { if (!r.ok) throw new Error(j.error || 'not sent'); }); })
            .then(load).catch(function (e) { b.disabled = false; s.textContent = e.message; s.className = 'err'; });
        };
        c.appendChild(t); var row = el('div', 'row'); row.appendChild(b); row.appendChild(s); c.appendChild(row);
      }
      list.appendChild(c);
    });
  }
  // TEST ROUNDS: how to test each new version, and the questions about it (lib/tester/briefs.ts).
  function loadRounds() {
    fetch(BASE + '/rounds').then(function (r) { return r.json(); }).then(function (j) {
      var rs = j.rounds || [], box = document.getElementById('rounds'); box.textContent = '';
      document.getElementById('rounds-wrap').hidden = !rs.length;
      rs.forEach(function (rd) {
        var c = el('div', 'card'), top = el('div', 'top');
        top.appendChild(el('strong', '', rd.feature)); top.appendChild(el('span', 'pill', 'Version ' + rd.version)); c.appendChild(top);
        if (rd.intro) c.appendChild(el('div', 'note', rd.intro));
        if (rd.link && (/^https?:/.test(rd.link))) { var tr = el('div', 'row'), a = el('a', 'btn', 'Open it to test'); a.href = rd.link; if (rd.link.indexOf('#') < 0) { a.target = '_blank'; a.rel = 'noopener'; } tr.appendChild(a); c.appendChild(tr); }
        if (rd.writing) { box.appendChild(c); clearTimeout(loadRounds.again); loadRounds.again = setTimeout(loadRounds, 20000); return; }
        c.appendChild(el('div', 'meta', 'How to test it'));
        var ol = el('ol', 'steps'); rd.steps.forEach(function (st) { ol.appendChild(el('li', '', st)); }); c.appendChild(ol);
        var got = {};
        rd.questions.forEach(function (q) {
          var qd = el('div', 'q'), prev = rd.answers[q.id] || { value: '', note: '' };
          qd.appendChild(el('div', '', q.text));
          var row = el('div', 'row'), name = rd.goalId + '-' + q.id;
          if (q.kind === 'yes_no' || q.kind === 'rating') {
            var opts = q.kind === 'yes_no' ? [['yes', 'Yes'], ['no', 'No'], ['unsure', 'Not sure']] : [['1', '1'], ['2', '2'], ['3', '3'], ['4', '4'], ['5', '5']];
            var why = el('textarea'); why.placeholder = 'What happened? What did you see instead?'; why.value = prev.note || ''; why.hidden = prev.value !== 'no';
            opts.forEach(function (o) {
              var lab = el('label', 'choice'), inp = document.createElement('input'); inp.type = 'radio'; inp.name = name; inp.value = o[0]; inp.checked = prev.value === o[0];
              inp.onchange = function () { why.hidden = !(q.kind === 'yes_no' && inp.value === 'no'); };
              lab.appendChild(inp); lab.appendChild(document.createTextNode(o[1])); row.appendChild(lab);
            });
            qd.appendChild(row); if (q.kind === 'yes_no') qd.appendChild(why);
            got[q.id] = function () { var ch = qd.querySelector('input:checked'); return ch ? { value: ch.value, note: q.kind === 'yes_no' ? why.value : '' } : null; };
          } else {
            var ta = el('textarea'); ta.placeholder = 'Optional'; ta.value = prev.value || ''; qd.appendChild(ta);
            got[q.id] = function () { return ta.value.trim() ? { value: ta.value } : null; };
          }
          c.appendChild(qd);
        });
        var sr = el('div', 'row'), sb = el('button', 'btn', rd.answered ? 'Update my answers' : 'Send my answers'); sb.type = 'button';
        var sm = el('span', rd.answered ? 'done' : 'meta', rd.answered ? 'Thank you — you answered for this version.' : '');
        sb.onclick = function () {
          var answers = {};
          Object.keys(got).forEach(function (k) { var v = got[k](); if (v) answers[k] = v; });
          if (!Object.keys(answers).length) { sm.className = 'err'; sm.textContent = 'Answer at least one question.'; return; }
          sb.disabled = true;
          fetch(BASE + '/rounds/' + encodeURIComponent(rd.goalId) + '/answers', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ deliveryKey: rd.deliveryKey, answers: answers }) })
            .then(function (r) { return r.json().then(function (x) { if (!r.ok) throw new Error(x.error || 'not sent'); return x; }); })
            .then(function (x) { sb.disabled = false; sm.className = 'done'; sm.textContent = 'Thank you — sent.' + (x.reported ? ' What did not work went to the team as feedback; you will see it under Your items.' : ''); load(); })
            .catch(function (e) { sb.disabled = false; sm.className = 'err'; sm.textContent = e.message; });
        };
        sr.appendChild(sb); sr.appendChild(sm); c.appendChild(sr);
        box.appendChild(c);
      });
    }).catch(function () {});
  }
  loadRounds();
  // Issues other testers found (lib/tester/confirm.ts): confirm them, or say it works for you.
  function loadIssues() {
    fetch(BASE + '/issues').then(function (r) { return r.json(); }).then(function (j) {
      var is = j.issues || [], box = document.getElementById('issues'); box.textContent = '';
      document.getElementById('issues-wrap').hidden = !is.length;
      is.forEach(function (it) {
        var c = el('div', 'card'), top = el('div', 'top');
        top.appendChild(el('strong', '', it.title)); top.appendChild(el('span', 'pill', it.statusWords)); c.appendChild(top);
        c.appendChild(el('div', 'meta', (it.feature ? it.feature + ' · ' : '') + (it.testers === 1 ? 'Seen by 1 tester' : 'Seen by ' + it.testers + ' testers')));
        var note = el('textarea'); note.placeholder = 'Optional: what you see'; note.hidden = true;
        var row = el('div', 'row'), msg = el('span', it.mine ? 'done' : 'meta', it.mine === 'same' ? 'You said you see it too.' : it.mine === 'works' ? 'You said it works for you.' : '');
        var same = el('button', it.mine === 'same' ? 'btn' : 'btn q', 'I see this too'); same.type = 'button';
        var works = el('button', it.mine === 'works' ? 'btn' : 'btn q', 'Works for me'); works.type = 'button';
        var send = function (verdict) {
          same.disabled = works.disabled = true;
          fetch(BASE + '/issues/' + encodeURIComponent(it.groupId) + '/confirm', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ verdict: verdict, note: note.value }) })
            .then(function (r) { return r.json().then(function (x) { if (!r.ok) throw new Error(x.error || 'not sent'); }); })
            .then(loadIssues).catch(function (e) { same.disabled = works.disabled = false; msg.className = 'err'; msg.textContent = e.message; });
        };
        same.onclick = function () { if (note.hidden) { note.hidden = false; note.focus(); same.textContent = 'Send: I see this too'; return; } send('same'); };
        works.onclick = function () { send('works'); };
        row.appendChild(same); row.appendChild(works); row.appendChild(msg); c.appendChild(note); c.appendChild(row);
        box.appendChild(c);
      });
    }).catch(function () {});
  }
  loadIssues();
  function loadPreviews() {
    fetch(BASE + '/previews').then(function (r) { return r.json(); }).then(function (j) {
      var ps = (j.previews || []).filter(function (p) { return /^https?:/.test(p.link); });
      var box = document.getElementById('previews'); box.textContent = '';
      document.getElementById('previews-wrap').hidden = !ps.length;
      ps.forEach(function (p) {
        var c = el('div', 'card');
        var top = el('div', 'top'); top.appendChild(el('strong', '', p.feature));
        var a = el('a', 'btn', 'Try it'); a.href = p.link; a.target = '_blank'; a.rel = 'noopener'; top.appendChild(a); c.appendChild(top);
        if (p.changes) c.appendChild(el('div', 'note', p.changes));
        c.appendChild(el('div', 'meta', 'Built ' + when(p.builtAt)));
        // The same preview on a phone: a simulator on our side, shown here — tap and type in this page.
        if ((p.phones || []).length) {
          var pr = el('div', 'row'), pm = el('span', 'meta');
          p.phones.forEach(function (plat) {
            var pb = el('button', 'btn q', plat === 'ios' ? 'Try on an iPhone' : 'Try on Android'); pb.type = 'button';
            pb.onclick = function () { startPhone({ platform: plat, previewId: p.id }, pb, pm); };
            pr.appendChild(pb);
          });
          pr.appendChild(pm); c.appendChild(pr);
        }
        box.appendChild(c);
      });
    }).catch(function () {});
  }
  function startPhone(body, b, msg) {
    b.disabled = true; msg.className = 'meta'; msg.textContent = 'Starting a phone…';
    fetch(BASE + '/phones', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      .then(function (r) { return r.json().then(function (x) { if (!r.ok) throw new Error(x.error || 'could not start'); location.href = x.page; }); })
      .catch(function (e) { b.disabled = false; msg.textContent = e.message; msg.className = 'err'; });
  }
  loadPreviews();
  function loadInstalls() {
    fetch(BASE + '/installs').then(function (r) { return r.json(); }).then(function (j) {
      var is = (j.installs || []).filter(function (i) { return /^https?:/.test(i.url); });
      var box = document.getElementById('installs'); box.textContent = '';
      document.getElementById('installs-wrap').hidden = !is.length;
      is.forEach(function (i) {
        var c = el('div', 'card');
        var top = el('div', 'top'); top.appendChild(el('strong', '', i.label));
        var a = el('a', 'btn', i.platform === 'ios' ? 'Open TestFlight' : 'Download'); a.href = i.url; if (i.platform === 'ios') { a.target = '_blank'; a.rel = 'noopener'; } top.appendChild(a); c.appendChild(top);
        c.appendChild(el('div', 'meta', 'Version ' + i.version + (i.feature ? ' — ' + i.feature : '') + (i.bytes ? ' · ' + Math.max(1, Math.round(i.bytes / 1048576)) + ' MB' : '')));
        if (i.how) c.appendChild(el('div', 'meta', i.how));
        box.appendChild(c);
      });
      var ps = j.phones || [], pbox = document.getElementById('phones'); pbox.textContent = '';
      document.getElementById('phones-wrap').hidden = !ps.length;
      ps.forEach(function (ph) {
        var c = el('div', 'card'), top = el('div', 'top');
        top.appendChild(el('strong', '', ph.label));
        var b = el('button', 'btn', 'Try it on ' + (ph.platform === 'ios' ? 'an iPhone' : 'Android')); b.type = 'button';
        var msg = el('div', 'meta', 'Version ' + ph.version + (ph.feature ? ' — ' + ph.feature : ''));
        b.onclick = function () { startPhone({ platform: ph.platform }, b, msg); };
        top.appendChild(b); c.appendChild(top); c.appendChild(msg); pbox.appendChild(c);
      });
      // Feedback sent from this page names the build (and so the feature) the tester was using.
      var bs = j.builds || [], sel = document.getElementById('build'); sel.textContent = '';
      document.getElementById('build-row').hidden = !bs.length;
      var none = el('option', '', 'Not sure / the website'); none.value = ''; sel.appendChild(none);
      bs.forEach(function (x, k) { var o = el('option', '', x.version + (x.feature ? ' — ' + x.feature : '') + (x.platforms.length ? ' (' + x.platforms.join(', ') + ')' : '')); o.value = String(k); sel.appendChild(o); });
      sel.value = bs.length ? '0' : ''; sel._builds = bs;
    }).catch(function () {});
  }
  loadInstalls();
  function load() { fetch(BASE + '/items').then(function (r) { return r.json(); }).then(function (j) { render(j.items || []); }).catch(function () { list.textContent = 'Could not load your items.'; }); }
  load(); setInterval(load, 30000);

  var send = document.getElementById('send'), sent = document.getElementById('sent');
  send.onclick = function () {
    var note = document.getElementById('note').value.trim(); if (!note) { sent.textContent = 'Write what you noticed first.'; return; }
    var f = document.getElementById('file').files[0];
    function post(shot) {
      send.disabled = true;
      var sel = document.getElementById('build'), pick = sel._builds && sel.value !== '' ? sel._builds[Number(sel.value)] : null;
      fetch(BASE + '/feedback', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ note: note, screenshot: shot, url: '', userAgent: navigator.userAgent, build: pick ? pick.version : '', feature: pick ? (pick.featureId || pick.feature) : '' }) })
        .then(function (r) { return r.json().then(function (j) { if (!r.ok) throw new Error(j.error || 'not sent'); }); })
        .then(function () { send.disabled = false; document.getElementById('note').value = ''; document.getElementById('file').value = ''; sent.textContent = 'Sent — thank you.'; sent.className = 'ok'; load(); })
        .catch(function (e) { send.disabled = false; sent.textContent = e.message; sent.className = 'err'; });
    }
    if (!f) return post(null);
    if (f.size > 2 * 1024 * 1024) { sent.textContent = 'The image is larger than 2 MB.'; sent.className = 'err'; return; }
    var rd = new FileReader(); rd.onload = function () { post(rd.result); }; rd.readAsDataURL(f);
  };
})();
</script>
</body></html>`;
}

/** What a revoked or unknown link shows. */
export function gonePage(): string {
  return '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Link not active</title>'
    + '<body style="font:16px system-ui;margin:0;padding:48px 16px;text-align:center;background:#f7f7f5;color:#16161a">'
    + '<h1 style="font-size:20px">This testing link is not active</h1><p>Ask the person who sent it for a new one.</p></body>';
}
