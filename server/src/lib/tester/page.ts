/**
 * THE TESTER'S PAGE — /api/t/<key>/p/<token>. Two columns: what to test on the left, the
 * Feedback/Bug Form on the right. The left column is made to stay short however many features
 * there are: "Use the app" (the standing app, previews.ts) on top, then one row per feature,
 * grouped — New for you · You tested · Signed off · Earlier · Also running. The features of an EPIC
 * (testers get an epic whole, epic-gate.ts) are one block above those: what the epic is for, the one
 * link that opens its version, how far they are, and its features as a numbered checklist — sending
 * the answers of one offers the next. Feedback names its feature and the list narrows to one. A round the tester signed off
 * (lib/tester/signoff.ts) and a report that is settled fold away; nothing is deleted. A row opens to its steps, its
 * questions, the link that opens it as them, and a feedback box of its own.
 * Below the form, in that right column, all feedback and bugs: their own items and what became of
 * each (groups.ts itemStatus, the owner's questions with a reply box), and every other tester's, to
 * answer "Me too" or "Didn't experience this". The page takes 88% of a desktop screen and the whole
 * of a phone's (one column, the 16px gutter).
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
  // tester: no button — each thing to test below carries a link that works from anywhere.
  const open = reachable(opts.appUrl) ? `${opts.appUrl}${opts.appUrl.includes('?') ? '&' : '?'}nc_tester=${encodeURIComponent(opts.token)}` : '';
  // Night Glass (docs/DESIGN.md), written out: this page is served on its own, without the dashboard's CSS.
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><meta name="referrer" content="no-referrer"><meta name="color-scheme" content="dark">
<title>${esc(opts.projectName)} — testing</title>
<style>
:root{--ink:#04060C;--panel:rgba(14,20,36,.62);--line:rgba(120,150,255,.14);--line2:rgba(120,150,255,.22);--well:#050913;--t1:#E8EEFF;--t2:#C9D3EC;--t3:#A9B5D3;--t4:#8A97B8;--neon:#5AAEFF;--ember:#FF8A3D;--ok:#4ADE80;--bad:#FF6B6B}
*{box-sizing:border-box}[hidden]{display:none!important}
body{margin:0;background:var(--ink);background-image:radial-gradient(900px 480px at 12% -8%,rgba(59,139,255,.16),transparent 62%),radial-gradient(700px 420px at 100% 0,rgba(90,174,255,.07),transparent 60%);background-attachment:fixed;color:var(--t1);font:16px/1.5 Inter,system-ui,-apple-system,'Segoe UI',sans-serif;-webkit-font-smoothing:antialiased}
main{width:min(100%,max(88vw,1120px));margin:0 auto;padding:28px 16px 72px;display:flex;flex-direction:column;gap:24px}
h1,h2,h3{font-family:'Space Grotesk',Inter,system-ui,sans-serif;margin:0;letter-spacing:-.01em}h1{font-size:28px}h2{font-size:19px}h3{font-size:17px}
.eyebrow{font-size:12px;text-transform:uppercase;letter-spacing:.12em;color:var(--t3)}
.head{display:flex;justify-content:space-between;align-items:flex-end;gap:16px;flex-wrap:wrap}.sub{color:var(--t3);margin:4px 0 0}
.cols{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:24px;align-items:start}
.col,.stack{display:flex;flex-direction:column;gap:12px;min-width:0}.col>.stack{gap:12px}.sec{display:flex;flex-direction:column;gap:12px}
.col.side>.sec{margin-top:12px}
@media (max-width:860px){.cols{grid-template-columns:minmax(0,1fr)}h1{font-size:24px}}
.card{background:var(--panel);border:1px solid var(--line);border-radius:18px;padding:16px;display:flex;flex-direction:column;gap:10px;backdrop-filter:blur(10px);-webkit-backdrop-filter:blur(10px)}
.card.live{background:rgba(10,16,32,.8);border-color:rgba(90,174,255,.4);box-shadow:0 0 30px rgba(59,139,255,.14)}
.card.mine{border-color:var(--line2)}
.top{display:flex;justify-content:space-between;gap:12px;align-items:flex-start}.top strong{font-family:'Space Grotesk',Inter,sans-serif;font-size:17px;font-weight:600}
.pill{display:inline-flex;align-items:center;gap:6px;font-size:12px;font-weight:600;border-radius:999px;padding:4px 10px;white-space:nowrap;color:var(--t2);background:rgba(120,150,255,.08);border:1px solid var(--line)}
.pill:before{content:'';width:7px;height:7px;border-radius:50%;background:var(--neon);box-shadow:0 0 8px var(--neon)}
.pill.fixed,.pill.answered{color:#B9F5CE}.pill.fixed:before,.pill.answered:before{background:var(--ok);box-shadow:0 0 8px var(--ok)}
.pill.needs_info,.pill.to_check,.pill.with_team{color:#FFD2B0;border-color:rgba(255,138,61,.5)}.pill.needs_info:before,.pill.to_check:before,.pill.with_team:before{background:var(--ember);box-shadow:0 0 8px var(--ember)}
.pill.wont_fix,.pill.closed{color:var(--t4)}.pill.wont_fix:before,.pill.closed:before{background:var(--t4);box-shadow:none}
.pill.plain:before{display:none}
.btn{display:inline-flex;align-items:center;justify-content:center;min-height:44px;border-radius:10px;padding:0 16px;font:inherit;font-weight:600;text-decoration:none;cursor:pointer;color:#DCEBFF;border:1px solid rgba(77,163,255,.7);background:rgba(59,139,255,.2);box-shadow:0 0 18px rgba(77,163,255,.35)}
.btn:hover{background:rgba(59,139,255,.3)}.btn:disabled{opacity:.5;cursor:default;box-shadow:none}
.btn.ghost{border-color:var(--line2);background:transparent;box-shadow:none}.btn.ghost:hover{background:rgba(120,150,255,.08)}
.note{white-space:pre-wrap;word-break:break-word;color:var(--t2)}.meta{color:var(--t4);font-size:13px}.label{color:var(--t3);font-size:14px}
.msg{border-left:2px solid var(--line2);padding:4px 12px;white-space:pre-wrap;color:var(--t2)}.msg.owner{border-color:var(--ember)}
textarea{width:100%;min-height:96px;border:1px solid var(--line2);border-radius:10px;padding:10px 12px;background:var(--well);color:var(--t1);font:inherit;resize:vertical}
textarea::placeholder{color:var(--t4)}textarea:focus{border-color:var(--neon);box-shadow:0 0 0 2px rgba(90,174,255,.25);outline:none}
input[type=file]{color:var(--t3);font:inherit;font-size:14px;max-width:100%}input[type=file]::file-selector-button{min-height:40px;margin-right:10px;border-radius:10px;padding:0 12px;border:1px solid var(--line2);background:transparent;color:#DCEBFF;font:inherit;cursor:pointer}
.row{display:flex;gap:8px;align-items:center;flex-wrap:wrap}.err{color:var(--bad);font-size:14px}.done{color:var(--ok);font-size:14px}
ol.steps{margin:0;padding-left:22px;color:var(--t2);display:flex;flex-direction:column;gap:6px}
.card.rowc{padding:8px 16px;gap:0}.card.rowc.open{padding-bottom:16px;gap:10px}
.rowhead{width:100%;min-height:44px;align-items:center;background:none;border:0;padding:0;color:inherit;font:inherit;text-align:left;cursor:pointer}
.rowhead:focus-visible{outline:2px solid var(--neon);outline-offset:4px;border-radius:8px}
.rowend{display:inline-flex;align-items:center;gap:10px}.chev{color:var(--t3);transition:transform .15s}.open>.rowhead .chev{transform:rotate(180deg)}
h3.group{font-size:12px;font-family:inherit;font-weight:600;text-transform:uppercase;letter-spacing:.12em;color:var(--t3);margin-top:8px}h3.group:first-child{margin-top:0}
details.fold>summary{min-height:44px;display:flex;align-items:center;gap:8px;cursor:pointer;font-size:12px;font-weight:600;text-transform:uppercase;letter-spacing:.12em;color:var(--t3);list-style:none}
details.fold>summary::-webkit-details-marker{display:none}details.fold>summary:after{content:'▾';transition:transform .15s}details.fold[open]>summary:after{transform:rotate(180deg)}
details.fold>summary:focus-visible{outline:2px solid var(--neon);outline-offset:4px;border-radius:8px}details.fold>.stack{margin-top:4px}
.q{border-top:1px solid var(--line);padding-top:12px;display:flex;flex-direction:column;gap:8px}
.choice{display:inline-flex;align-items:center;gap:6px;min-height:40px;border:1px solid var(--line2);border-radius:10px;padding:0 14px;cursor:pointer;color:var(--t2)}
.epic{display:flex;flex-direction:column;gap:12px}.epic>.stack{padding-left:12px;border-left:2px solid var(--line2)}
.bar{height:6px;border-radius:999px;background:rgba(120,150,255,.12);overflow:hidden}.bar>i{display:block;height:100%;width:0;border-radius:999px;background:var(--neon);box-shadow:0 0 10px var(--neon);transition:width .3s}
@media (prefers-reduced-motion:reduce){.bar>i,.chev{transition:none}}
select{width:100%;min-height:44px;border:1px solid var(--line2);border-radius:10px;padding:0 12px;background:var(--well);color:var(--t1);font:inherit}select:focus{border-color:var(--neon);box-shadow:0 0 0 2px rgba(90,174,255,.25);outline:none}
.chip{min-height:36px;border-radius:999px;padding:0 14px;font:inherit;font-size:14px;cursor:pointer;color:var(--t2);background:transparent;border:1px solid var(--line2)}.chip[aria-pressed=true]{background:rgba(90,174,255,.2);color:#EAF3FF;border-color:rgba(90,174,255,.6)}
.chip:focus-visible{outline:2px solid var(--neon);outline-offset:2px}
.choice input{margin:0;accent-color:var(--neon)}.choice:has(input:checked){background:rgba(90,174,255,.2);color:#EAF3FF;box-shadow:inset 0 0 0 1px rgba(90,174,255,.6)}
</style></head>
<body><main>
<header class="head"><div><div class="eyebrow">Testing</div><h1>${esc(opts.projectName)}</h1>
<p class="sub">Hi ${esc(opts.testerName)} — follow the steps, answer the questions, and tell us anything you notice.</p></div>
${open ? `<a class="btn ghost" href="${esc(open)}" target="_blank" rel="noopener">Open the app</a>` : ''}</header>
<div class="cols">
<div class="col">
  <div id="app" class="card live" hidden></div>
  <div class="sec"><h2>What to test</h2><div class="meta">Pick a feature, open it, follow the steps, then answer the questions. Your answers tell the team whether it works — and whether a problem is everyone's or just yours.</div>
  <div id="rounds" class="stack"><p class="meta">Loading…</p></div></div>
  <div id="install"></div>
  <div id="phones-wrap" class="sec" hidden><h2>Try it on a phone — in your browser</h2><div class="meta">A real iPhone simulator or Android emulator runs the newest version; you tap and type on it here. Use “Send feedback” next to the phone: it includes what the phone shows.</div><div id="phones" class="stack"></div></div>
  <div id="installs-wrap" class="sec" hidden><h2>Install the app</h2><div id="installs" class="stack"></div></div>
</div>
<div class="col side">
  <h2>Feedback/Bug Form</h2>
  <div class="card" id="form">
    <div class="label">Found a bug, or something that could be better? Tell us here.</div>
    <label class="label" for="about" id="aboutl" hidden>What is it about?</label>
    <select id="about" hidden><option value="">The whole app</option></select>
    <textarea id="note" placeholder="What did you notice? What did you expect?"></textarea>
    <label class="label" for="file">A screenshot helps (optional)</label>
    <input id="file" type="file" accept="image/png,image/jpeg,image/webp">
    <div class="row"><button class="btn" id="send" type="button">Send</button><span id="sent" class="meta"></span></div>
  </div>
  <div class="card live" id="thanks" hidden>
    <h3>Thank you, ${esc(opts.testerName)}</h3>
    <div class="note">Your feedback reached the team. You can follow what happens to it in the list below.</div>
    <div class="row"><button class="btn ghost" id="again" type="button">Send another</button></div>
  </div>
  <div class="sec"><h2>All feedback and bugs</h2><div class="meta">Everything the testers have reported. Seen the same thing? Say “Me too”. Tried it and it was fine? Say “Didn't experience this” — both tell the team how far a problem goes.</div>
  <div id="feedfilter" class="row" hidden></div>
  <div id="feed" class="stack"><p class="meta">Loading…</p></div></div>
</div>
</div>
</main>
<script>
(function () {
  var BASE = location.pathname.replace(/\\/$/, '');
  var feed = document.getElementById('feed');
  function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
  function when(s) { try { return new Date(s).toLocaleString(); } catch (e) { return s; } }
  function get(path, empty) { return fetch(BASE + path).then(function (r) { return r.json(); }).catch(function () { return empty; }); }
  function post(path, body) {
    return fetch(BASE + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      .then(function (r) { return r.json().then(function (j) { if (!r.ok) throw new Error(j.error || 'not sent'); return j; }); });
  }
  function link(words, href) { var a = el('a', 'btn', words); a.href = href; if (href.indexOf('#') < 0) { a.target = '_blank'; a.rel = 'noopener'; } return a; }

  // ALL FEEDBACK AND BUGS: this tester's own items (what became of each, the team's questions) and
  // everyone else's (lib/tester/confirm.ts) — "Me too" or "Didn't experience this".
  function mineCard(it) {
    var c = el('div', 'card mine');
    var top = el('div', 'top'); top.appendChild(el('strong', '', it.title)); top.appendChild(el('span', 'pill ' + it.status, it.statusWords)); c.appendChild(top);
    if (it.note !== it.title) c.appendChild(el('div', 'note', it.note));
    c.appendChild(el('div', 'meta', 'Yours · ' + when(it.createdAt) + (it.feature ? ' · ' + it.feature : '')));
    if (it.ownerNote) c.appendChild(el('div', 'msg owner', it.ownerNote));
    if (it.status === 'to_check') c.appendChild(el('div', 'msg owner', 'This is fixed in ' + (it.checkVersion || 'the newest version') + '. Please try it and tell us whether it works for you now.'));
    if (it.tryIt && /^https?:/.test(it.tryIt) && (it.status === 'to_check' || it.status === 'fixed')) { var tr = el('div', 'row'); tr.appendChild(link('Try the fix', it.tryIt)); c.appendChild(tr); }
    if (it.status === 'to_check') {
      var cr = el('div', 'row'), cs = el('span', 'meta'), ct = el('textarea'); ct.placeholder = 'Still broken? Say what you see now.'; ct.hidden = true;
      var ok = el('button', 'btn', 'Works now'); ok.type = 'button';
      var bad = el('button', 'btn ghost', 'Still broken'); bad.type = 'button';
      var check = function (verdict) {
        ok.disabled = bad.disabled = true;
        post('/items/' + it.id + '/check', { verdict: verdict, note: ct.value }).then(function () { loadFeed(true); })
          .catch(function (e) { ok.disabled = bad.disabled = false; cs.textContent = e.message; cs.className = 'err'; });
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
        post('/items/' + it.id + '/reply', { text: t.value }).then(function () { loadFeed(true); })
          .catch(function (e) { b.disabled = false; s.textContent = e.message; s.className = 'err'; });
      };
      c.appendChild(t); var row = el('div', 'row'); row.appendChild(b); row.appendChild(s); c.appendChild(row);
    }
    return c;
  }
  function otherCard(it) {
    var c = el('div', 'card'), top = el('div', 'top');
    top.appendChild(el('strong', '', it.title)); top.appendChild(el('span', 'pill' + (it.open ? '' : ' closed'), it.statusWords)); c.appendChild(top);
    if (it.note && it.note !== it.title) c.appendChild(el('div', 'note', it.note));
    c.appendChild(el('div', 'meta', 'Another tester · ' + when(it.at) + (it.feature ? ' · ' + it.feature : '') + ' · ' + (it.testers === 1 ? 'Seen by 1 tester' : 'Seen by ' + it.testers + ' testers')));
    if (!it.open) return c;
    var row = el('div', 'row'), msg = el('span', it.mine ? 'done' : 'meta', it.mine === 'same' ? 'You said: me too.' : it.mine === 'works' ? 'You said you didn\\'t experience this.' : '');
    var same = el('button', it.mine === 'same' ? 'btn' : 'btn ghost', 'Me too'); same.type = 'button';
    var works = el('button', it.mine === 'works' ? 'btn' : 'btn ghost', 'Didn\\'t experience this'); works.type = 'button';
    var say = function (verdict) {
      same.disabled = works.disabled = true;
      post('/issues/' + encodeURIComponent(it.groupId) + '/confirm', { verdict: verdict }).then(function () { loadFeed(true); })
        .catch(function (e) { same.disabled = works.disabled = false; msg.className = 'err'; msg.textContent = e.message; });
    };
    same.onclick = function () { say('same'); };
    works.onclick = function () { say('works'); };
    row.appendChild(same); row.appendChild(works); row.appendChild(msg); c.appendChild(row);
    return c;
  }
  // With an epic there are many features: the list can be narrowed to one (null = all of it).
  var feedFilter = null, feedAll = [];
  function filterFeed() {
    var bar = document.getElementById('feedfilter'), count = {}, names = [];
    feedAll.forEach(function (x) { if (!(x.feature in count)) { count[x.feature] = 0; names.push(x.feature); } count[x.feature]++; });
    names.sort(function (a, b) { return a === '' ? 1 : b === '' ? -1 : a < b ? -1 : a > b ? 1 : 0; });
    if (feedFilter !== null && !(feedFilter in count)) feedFilter = null;
    bar.textContent = ''; bar.hidden = names.length < 2;
    if (names.length < 2) feedFilter = null;
    else [null].concat(names).forEach(function (n) {
      var b = el('button', 'chip', n === null ? 'All (' + feedAll.length + ')' : (n || 'General') + ' (' + count[n] + ')'); b.type = 'button';
      b.setAttribute('aria-pressed', feedFilter === n ? 'true' : 'false');
      b.onclick = function () { feedFilter = n; filterFeed(); };
      bar.appendChild(b);
    });
    feedAll.forEach(function (x) { x.card.hidden = feedFilter !== null && x.feature !== feedFilter; });
  }
  function loadFeed(now) {
    // The timed refresh leaves the list alone while someone is writing in it.
    var at = document.activeElement;
    if (now !== true && at && at.tagName === 'TEXTAREA' && feed.contains(at)) return;
    Promise.all([get('/items', null), get('/issues', null)]).then(function (got) {
      if (!got[0] && !got[1]) { feed.textContent = ''; feed.appendChild(el('p', 'meta', 'Could not load the feedback.')); return; }
      var all = ((got[0] || {}).items || []).map(function (it) { return { id: it.id, at: it.createdAt, feature: it.feature || '', finished: it.finished === true, card: mineCard(it) }; })
        .concat(((got[1] || {}).issues || []).map(function (it) { return { id: it.groupId, at: it.at, feature: it.feature || '', finished: it.open === false, card: otherCard(it) }; }));
      all.sort(function (a, b) { return a.at < b.at ? 1 : a.at > b.at ? -1 : 0; });
      var wasOpen = !!(feed.querySelector('details.fold') || {}).open;
      feed.textContent = ''; feedAll = all; filterFeed();
      if (!all.length) { feed.appendChild(el('p', 'meta', 'Nothing reported yet. Be the first.')); return; }
      // Settled reports fold into one line at the end: still there, out of the way.
      var done = all.filter(function (x) { return x.finished; });
      all.forEach(function (x) { x.card.setAttribute('data-id', x.id); if (!x.finished) feed.appendChild(x.card); });
      if (done.length === all.length) feed.appendChild(el('p', 'meta', 'Nothing is open. Everything reported so far is settled.'));
      if (done.length) {
        var fold = el('details', 'fold'), inner = el('div', 'stack');
        fold.setAttribute('data-finished', String(done.length)); fold.open = wasOpen;
        fold.appendChild(el('summary', '', 'Finished (' + done.length + ')'));
        done.forEach(function (x) { inner.appendChild(x.card); });
        fold.appendChild(inner); feed.appendChild(fold);
      }
    });
  }
  loadFeed(true); setInterval(loadFeed, 30000);

  // WHAT TO TEST: "Use the app" (the standing app), then one row per feature — its round
  // (lib/tester/briefs.ts): how to test it, the questions about it, feedback on it — in groups.
  function phoneButtons(c, p) {
    if (!(p.phones || []).length) return;
    var pr = el('div', 'row'), pm = el('span', 'meta');
    p.phones.forEach(function (plat) {
      var pb = el('button', 'btn ghost', plat === 'ios' ? 'Try on an iPhone' : 'Try on Android'); pb.type = 'button';
      pb.onclick = function () { startPhone({ platform: plat, previewId: p.id }, pb, pm); };
      pr.appendChild(pb);
    });
    pr.appendChild(pm); c.appendChild(pr);
  }
  // A row: the feature's name is the button that opens it. Which rows are open is kept while the list is redrawn.
  var openRows = {}, openedFirst = false;
  function rowCard(key, title, pillCls, pillText, live) {
    var card = el('div', live ? 'card rowc live' : 'card rowc'), head = el('button', 'top rowhead'), body = el('div', 'stack'), end = el('span', 'rowend'), pill = el('span', 'pill ' + pillCls, pillText);
    head.type = 'button'; head.appendChild(el('strong', '', title)); card.setAttribute('data-row', key);
    if (pillText) end.appendChild(pill);
    end.appendChild(el('span', 'chev', '▾')); head.appendChild(end);
    function set(on) { openRows[key] = on; body.hidden = !on; head.setAttribute('aria-expanded', on ? 'true' : 'false'); card.className = card.className.replace(' open', '') + (on ? ' open' : ''); }
    head.onclick = function () { set(body.hidden); };
    card.appendChild(head); card.appendChild(body); set(openRows[key] === true);
    return { card: card, body: body, end: end, pill: pill, open: function () { set(true); }, close: function () { set(false); } };
  }
  // AN EPIC: one version with all its features. The head opens it once and says how far they are;
  // the features are a numbered checklist under it, and sending one's answers offers the next.
  function epicOf(list, byId) {
    var ep = { list: list, rows: {}, head: el('div', 'card live epichead'), body: el('div', 'stack') }, n = list.length, h = ep.head;
    var top = el('div', 'top'), prog = el('span', 'pill plain'), bar = el('div', 'bar'), fill = el('i'), stat = el('div', 'meta'), hr = el('div', 'row');
    var all = el('button', 'btn ghost'), am = el('span', 'meta'), first = list.filter(function (rd) { return rd.link && /^https?:/.test(rd.link); })[0];
    h.appendChild(el('div', 'eyebrow', 'Epic · ' + n + (n === 1 ? ' feature' : ' features')));
    top.appendChild(el('strong', '', list[0].epicName)); prog.setAttribute('data-progress', ''); top.appendChild(prog); h.appendChild(top);
    if (list[0].epicOutcome) h.appendChild(el('div', 'note', list[0].epicOutcome));
    bar.appendChild(fill); h.appendChild(bar); h.appendChild(stat);
    if (first) hr.appendChild(link('Open it to test', first.link));
    all.type = 'button'; all.setAttribute('data-signall', ''); hr.appendChild(all); hr.appendChild(am); h.appendChild(hr);
    if (first && byId[first.previewId]) phoneButtons(h, byId[first.previewId]);
    h.appendChild(el('div', 'meta', 'One version has all of it. Open it once, then go through the features below: each has its steps and a few questions.'));
    function ready() { return list.filter(function (rd) { return rd.answered && !rd.signedOff && !(rd.openItems > 0); }); }
    ep.refresh = function () {
      var tested = list.filter(function (rd) { return rd.answered || rd.signedOff; }).length, signed = list.filter(function (rd) { return rd.signedOff; }).length, k = ready().length;
      prog.textContent = tested + ' of ' + n + ' tested'; fill.style.width = Math.round(100 * tested / n) + '%';
      stat.textContent = (tested < n ? (n - tested) + ' still to test' : 'You tested all of them') + (signed ? ' · ' + signed + ' signed off' : '');
      all.hidden = !k; all.textContent = 'Sign off the ' + k + ' I tested';
    };
    all.onclick = function () {
      var todo = ready(); all.disabled = true; am.className = 'meta'; am.textContent = 'Signing off…';
      (function one() {
        var rd = todo.shift();
        if (!rd) { all.disabled = false; am.textContent = ''; loadRounds(); return; }
        post('/rounds/' + encodeURIComponent(rd.goalId) + '/signoff', { deliveryKey: rd.deliveryKey }).then(function () { openRows['g:' + rd.goalId] = false; one(); })
          .catch(function (e) { all.disabled = false; am.className = 'err'; am.textContent = rd.feature + ': ' + e.message; });
      })();
    };
    // The answers of one feature were sent: count it, and offer the next one still to test.
    ep.moved = function (rd, r, box) {
      var i = list.indexOf(rd), nxt = null, j;
      for (j = 1; j < n && !nxt; j++) { var c = list[(i + j) % n]; if (!c.answered && !c.signedOff) nxt = c; }
      r.pill.className = 'pill answered'; r.pill.textContent = 'You answered this';
      ep.refresh(); box.textContent = '';
      if (!nxt) { var th = el('div', 'done', 'That was the last one. Thank you — you can sign them off at the top of this epic.'); th.setAttribute('data-through', ''); box.appendChild(th); return; }
      var nb = el('button', 'btn', 'Next: ' + nxt.feature); nb.type = 'button'; nb.setAttribute('data-next', nxt.goalId);
      nb.onclick = function () { var to = ep.rows[nxt.goalId]; r.close(); to.open(); if (to.card.scrollIntoView) to.card.scrollIntoView({ behavior: 'smooth', block: 'start' }); };
      box.appendChild(nb);
    };
    list.forEach(function (rd, i) {
      var r = roundRow(rd, null, ep), nth = el('span', 'meta', (i + 1) + ' of ' + n); nth.setAttribute('data-nth', '');
      r.end.insertBefore(nth, r.end.firstChild); ep.rows[rd.goalId] = r;
      if (!openedFirst && !rd.answered && !rd.signedOff) { openedFirst = true; r.open(); }
      ep.body.appendChild(r.card);
    });
    ep.refresh();
    return ep;
  }
  function roundRow(rd, pv, ep) {
    var r = rowCard('g:' + rd.goalId, rd.feature, rd.answered || rd.signedOff ? 'answered' : 'plain', rd.signedOff ? 'Signed off' : rd.answered ? 'You answered this' : rd.writing ? 'Steps on the way' : 'To test', !rd.answered && !rd.signedOff), c = r.body;
    if (rd.promise) c.appendChild(el('div', 'meta', 'What you should get: ' + rd.promise));
    if (rd.intro) c.appendChild(el('div', 'note', rd.intro));
    // In an epic the one link is in its head: every feature is on that version.
    if (!ep && rd.link && (/^https?:/.test(rd.link))) { var tr = el('div', 'row'); tr.appendChild(link('Open it to test', rd.link)); c.appendChild(tr); }
    if (pv) phoneButtons(c, pv);
    if (rd.writing) { clearTimeout(loadRounds.again); loadRounds.again = setTimeout(function () { loadRounds(true); }, 20000); return r; }
    c.appendChild(el('div', 'eyebrow', 'How to test it'));
    var ol = el('ol', 'steps'); rd.steps.forEach(function (st) { ol.appendChild(el('li', '', st)); }); c.appendChild(ol);
    if (rd.questions.length) c.appendChild(el('div', 'eyebrow', 'Your answers'));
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
    var sm = el('span', rd.answered ? 'done' : 'meta', rd.answered ? 'Thank you — you answered this one.' : ''), nx = el('div', 'row');
    sb.onclick = function () {
      var answers = {};
      Object.keys(got).forEach(function (k) { var v = got[k](); if (v) answers[k] = v; });
      if (!Object.keys(answers).length) { sm.className = 'err'; sm.textContent = 'Answer at least one question.'; return; }
      sb.disabled = true;
      post('/rounds/' + encodeURIComponent(rd.goalId) + '/answers', { deliveryKey: rd.deliveryKey, answers: answers })
        .then(function (x) {
          sb.disabled = false; sb.textContent = 'Update my answers'; sm.className = 'done'; sm.textContent = 'Thank you — sent.' + (x.reported ? ' What did not work went to the team as feedback; it is in the list of feedback.' : ''); loadFeed(true);
          if (ep) { if (x.reported && !rd.answered) rd.openItems = (rd.openItems || 0) + 1; rd.answered = true; ep.moved(rd, r, nx); }
        })
        .catch(function (e) { sb.disabled = false; sm.className = 'err'; sm.textContent = e.message; });
    };
    sr.appendChild(sb); sr.appendChild(sm); c.appendChild(sr); c.appendChild(nx);
    // SIGN-OFF: "I am done with this one, it works for me." Only once it is answered and none of their
    // own reports about it is still open; "Reopen" takes it back. A signed-off round folds away.
    if (rd.answered || rd.signedOff) {
      var so = el('div', 'q'), sor = el('div', 'row'), som = el('span', 'meta'), held = rd.openItems || 0;
      var sob = el('button', rd.signedOff ? 'btn ghost' : 'btn', rd.signedOff ? 'Reopen' : 'Sign off: it works for me'); sob.type = 'button';
      so.setAttribute('data-signoff', rd.goalId);
      so.appendChild(el('div', 'label', rd.signedOff ? 'You signed this off. Found something after all? Reopen it.'
        : held ? (held === 1 ? '1 report of yours about this is still open.' : held + ' reports of yours about this are still open.') + ' You can sign off once ' + (held === 1 ? 'it is' : 'they are') + ' settled.'
        : 'Done with this one? Signing off tells the team it works for you and clears it from your list.'));
      sob.disabled = !rd.signedOff && held > 0;
      sob.onclick = function () {
        sob.disabled = true;
        post('/rounds/' + encodeURIComponent(rd.goalId) + '/signoff', rd.signedOff ? { deliveryKey: rd.deliveryKey, undo: true } : { deliveryKey: rd.deliveryKey })
          .then(function () { openRows['g:' + rd.goalId] = false; loadRounds(); })
          .catch(function (e) { sob.disabled = false; som.className = 'err'; som.textContent = e.message; });
      };
      sor.appendChild(sob); sor.appendChild(som); so.appendChild(sor); c.appendChild(so);
    }
    // Feedback about this feature. It names the feature and no build: the server knows which version it is tested on.
    var fb = el('div', 'q'), ft = el('textarea'), fr = el('div', 'row'), fs = el('button', 'btn ghost', 'Send feedback'), fm = el('span', 'meta');
    fb.setAttribute('data-feedback', rd.goalId); fs.type = 'button';
    fb.appendChild(el('div', 'label', 'Anything else about ' + rd.feature + '? A bug, or something that could be better.'));
    ft.placeholder = 'What did you notice? What did you expect?';
    fs.onclick = function () {
      var note = ft.value.trim(); if (!note) { fm.className = 'err'; fm.textContent = 'Write what you noticed first.'; return; }
      fs.disabled = true; fm.className = 'meta'; fm.textContent = 'Sending…';
      post('/feedback', { note: note, feature: rd.goalId, url: '', userAgent: navigator.userAgent })
        .then(function () { fs.disabled = false; ft.value = ''; fm.className = 'done'; fm.textContent = 'Thank you — sent. It is in the list of feedback.'; loadFeed(true); })
        .catch(function (e) { fs.disabled = false; fm.className = 'err'; fm.textContent = e.message; });
    };
    fb.appendChild(ft); fr.appendChild(fs); fr.appendChild(fm); fb.appendChild(fr); c.appendChild(fb);
    return r;
  }
  function loadRounds(timed) {
    var box = document.getElementById('rounds'), at = document.activeElement;
    // A redraw on a timer waits while someone is writing in the list.
    if (timed === true && at && at.tagName === 'TEXTAREA' && box.contains(at)) { clearTimeout(loadRounds.again); loadRounds.again = setTimeout(function () { loadRounds(true); }, 20000); return; }
    Promise.all([get('/rounds', {}), get('/previews', {})]).then(function (got) {
      var every = got[0].rounds || [], coming = got[0].coming || [], rs = every.filter(function (rd) { return !rd.epicId; }), earlier = got[0].earlier || [], ps = (got[1].previews || []).filter(function (p) { return /^https?:/.test(p.link); });
      var folds = {}; [].forEach.call(box.querySelectorAll('details.fold'), function (d) { folds[d.getAttribute('data-fold')] = d.open; });
      var wasOpen = folds.signed === true;
      box.textContent = '';
      // The form asks what the feedback is about: the whole app, or one of the features they have.
      var about = document.getElementById('about'), was = about.value, groups = {};
      about.textContent = ''; var whole = el('option', '', 'The whole app'); whole.value = ''; about.appendChild(whole);
      every.forEach(function (rd) {
        var o = el('option', '', rd.feature), into = about; o.value = rd.goalId;
        if (rd.epicId) { into = groups[rd.epicId]; if (!into) { into = groups[rd.epicId] = document.createElement('optgroup'); into.label = rd.epicName; about.appendChild(into); } }
        into.appendChild(o);
      });
      about.value = was; if (about.value !== was) about.value = '';
      about.hidden = document.getElementById('aboutl').hidden = !every.length;
      // USE THE APP: the app as it is today, to look around in — not something to test.
      var app = document.getElementById('app'), standing = ps.filter(function (p) { return p.standing; })[0];
      app.textContent = ''; app.hidden = !standing;
      if (standing) {
        var at2 = el('div', 'top'); at2.appendChild(el('strong', '', 'Use the app')); app.appendChild(at2);
        app.appendChild(el('div', 'note', 'The app as it is today, with everything that has landed. Look around as you like — nothing here is a test.'));
        var ar = el('div', 'row'); ar.appendChild(link('Open the app', standing.link)); app.appendChild(ar);
        phoneButtons(app, standing);
        app.appendChild(el('div', 'meta', 'Updated ' + when(standing.builtAt)));
      }
      function group(words) { box.appendChild(el('h3', 'group', words)); }
      // Every round opens the newest version that has its feature; a preview some round opens, or that is a round's own, is not listed again.
      var byId = {}, shown = {}; ps.forEach(function (p) { byId[p.id] = p; });
      // EPICS first: each one block. One they signed off completely folds into a line, further down.
      var epicIds = [], epicRounds = {}, doneEpics = [], openEpics = 0;
      every.forEach(function (rd) { if (!rd.epicId) return; if (!epicRounds[rd.epicId]) { epicRounds[rd.epicId] = []; epicIds.push(rd.epicId); } epicRounds[rd.epicId].push(rd); shown[rd.previewId] = shown[rd.ownPreviewId] = true; });
      epicIds.forEach(function (id) {
        var list = epicRounds[id];
        if (!list.some(function (rd) { return !rd.signedOff; })) { doneEpics.push(id); return; }
        var ep = epicOf(list, byId), sec = el('section', 'epic'); sec.setAttribute('data-epic', id); openEpics++;
        sec.appendChild(ep.head); sec.appendChild(ep.body); box.appendChild(sec);
      });
      var signed = rs.filter(function (rd) { return rd.signedOff; }), live = rs.filter(function (rd) { return !rd.signedOff; });
      var fresh = live.filter(function (rd) { return !rd.answered; }), tested = live.filter(function (rd) { return rd.answered; });
      [['New for you', fresh], ['You tested', tested]].forEach(function (g) {
        if (!g[1].length) return;
        group(g[0]);
        g[1].forEach(function (rd) {
          shown[rd.previewId] = shown[rd.ownPreviewId] = true;
          var r = roundRow(rd, byId[rd.previewId]);
          // The first thing still to test is open when they arrive; the rest stay one line each.
          if (!openedFirst && !rd.answered) { openedFirst = true; r.open(); }
          box.appendChild(r.card);
        });
      });
      // SIGNED OFF: done with, folded into one line. Each can be reopened.
      if (signed.length) {
        if (!live.length && !openEpics) box.appendChild(el('p', 'meta', 'Nothing left to test. You signed off everything you were given.'));
        var sf = el('details', 'fold'), si = el('div', 'stack');
        sf.setAttribute('data-signed-off', String(signed.length)); sf.setAttribute('data-fold', 'signed'); sf.open = wasOpen;
        sf.appendChild(el('summary', '', 'Signed off (' + signed.length + ')'));
        signed.forEach(function (rd) { shown[rd.previewId] = shown[rd.ownPreviewId] = true; si.appendChild(roundRow(rd, byId[rd.previewId]).card); });
        sf.appendChild(si); box.appendChild(sf);
      }
      doneEpics.forEach(function (id) {
        var list = epicRounds[id], ep = epicOf(list, byId), df = el('details', 'fold');
        df.setAttribute('data-epic-done', id); df.setAttribute('data-fold', 'e:' + id); df.open = folds['e:' + id] === true;
        df.appendChild(el('summary', '', list[0].epicName + ': signed off (' + list.length + ')'));
        df.appendChild(ep.body); box.appendChild(df);
      });
      // COMING NEXT: an epic still being built. They get it when all of it is finished — named, nothing to open.
      if (coming.length) group('Coming next');
      coming.forEach(function (e) {
        var c = el('div', 'card rowc'), top = el('div', 'top rowhead'); top.style.cursor = 'default';
        top.appendChild(el('strong', '', e.name));
        top.appendChild(el('span', 'pill plain', e.ready + ' of ' + e.total + ' features built'));
        c.appendChild(top); box.appendChild(c);
      });
      // EARLIER: what they were given before and nothing runs any more. Named, with nothing to open.
      if (earlier.length) group('Earlier');
      earlier.forEach(function (e) {
        var c = el('div', 'card rowc'), top = el('div', 'top rowhead'); top.style.cursor = 'default';
        top.appendChild(el('strong', '', e.feature));
        top.appendChild(el('span', 'pill ' + (e.answered ? 'answered' : 'closed'), e.answered ? 'You answered this' : 'Not running any more'));
        c.appendChild(top); box.appendChild(c);
      });
      // ALSO RUNNING: a live preview with no round of its own (a branch previewed by hand) — still something to open.
      var others = ps.filter(function (p) { return !shown[p.id] && !p.standing; });
      if (others.length) group('Also running');
      others.forEach(function (p) {
        var r = rowCard('p:' + p.id, p.feature, 'plain', '', false), c = r.body;
        if (p.changes) c.appendChild(el('div', 'note', p.changes));
        var tr = el('div', 'row'); tr.appendChild(link('Open it to test', p.link)); c.appendChild(tr);
        phoneButtons(c, p);
        box.appendChild(r.card);
      });
      if (!box.children.length) box.appendChild(el('p', 'meta', standing ? 'Nothing new to test right now. When a feature is ready it shows up here.' : 'Nothing to test right now. When a new version is ready it shows up here.'));
    });
  }
  loadRounds();
  function startPhone(body, b, msg) {
    b.disabled = true; msg.className = 'meta'; msg.textContent = 'Starting a phone…';
    post('/phones', body).then(function (x) { location.href = x.page; })
      .catch(function (e) { b.disabled = false; msg.textContent = e.message; msg.className = 'err'; });
  }
  function loadInstalls() {
    get('/installs', {}).then(function (j) {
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
    });
  }
  loadInstalls();

  // THE FEEDBACK/BUG FORM. It names no build: the server knows what this tester has been testing
  // (routes/tester.ts buildFor). Once sent, the form closes and thanks them.
  var form = document.getElementById('form'), thanks = document.getElementById('thanks');
  var send = document.getElementById('send'), sent = document.getElementById('sent'), noteBox = document.getElementById('note'), fileBox = document.getElementById('file');
  document.getElementById('again').onclick = function () { thanks.hidden = true; form.hidden = false; noteBox.focus(); };
  send.onclick = function () {
    var note = noteBox.value.trim(); if (!note) { sent.textContent = 'Write what you noticed first.'; sent.className = 'err'; return; }
    var f = fileBox.files[0];
    function go(shot) {
      send.disabled = true; sent.textContent = 'Sending…'; sent.className = 'meta';
      var body = { note: note, screenshot: shot, url: '', userAgent: navigator.userAgent }, about = document.getElementById('about').value;
      if (about) body.feature = about;
      post('/feedback', body)
        .then(function () { send.disabled = false; noteBox.value = ''; fileBox.value = ''; sent.textContent = ''; form.hidden = true; thanks.hidden = false; loadFeed(true); })
        .catch(function (e) { send.disabled = false; sent.textContent = e.message; sent.className = 'err'; });
    }
    if (!f) return go(null);
    if (f.size > 2 * 1024 * 1024) { sent.textContent = 'The image is larger than 2 MB.'; sent.className = 'err'; return; }
    var rd = new FileReader(); rd.onload = function () { go(rd.result); }; rd.readAsDataURL(f);
  };
})();
</script>
</body></html>`;
}

/** What a revoked or unknown link shows. */
export function gonePage(): string {
  return '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Link not active</title>'
    + '<body style="font:16px system-ui;margin:0;padding:48px 16px;text-align:center;background:#04060C;color:#E8EEFF">'
    + '<h1 style="font-size:20px">This testing link is not active</h1><p style="color:#A9B5D3">Ask the person who sent it for a new one.</p></body>';
}
