/**
 * THE TEST SHEET — one self-contained HTML file a tester opens next to the build (lib/test-builds.ts).
 *
 * It is a file, not a page of NeonCore: the tester is remote, is not a developer, and never connects
 * to NeonCore. So the sheet makes no network call (its own Content-Security-Policy forbids every
 * one), names no server, and carries everything it shows. What the tester marks stays in their
 * browser; "Copy results" produces a block of text they send back by whatever means they like, and
 * the owner pastes it into the test build.
 *
 * Every string written into the HTML is escaped — titles, changelog text, criteria and the smoke
 * list are written by people and by agents. The returned block is parsed here too (the format is
 * NeonCore's), as untrusted text: sizes capped, shapes checked, nothing in it is ever executed.
 */

export const RESULTS_BEGIN = '-----BEGIN NEONCORE TEST RESULTS-----';
export const RESULTS_END = '-----END NEONCORE TEST RESULTS-----';
export const RESULTS_MAX_CHARS = 200_000;
export const RESULT_NOTE_MAX = 2000;
export const RESULT_ITEMS_MAX = 500;
export const ITEM_RESULTS = ['pass', 'fail', 'skip'] as const;
export type ItemResult = (typeof ITEM_RESULTS)[number];

export type SheetItemKind = 'criterion' | 'checklist' | 'smoke' | 'custom';
export interface SheetItem {
  id: string;
  kind: SheetItemKind;
  /** The feature it belongs to ('' = the whole build: a smoke item, or one the owner added). */
  goalId: string;
  criterionId: string;
  text: string;
  expect: string;
}
export interface SheetFeature { goalId: string; title: string; kind: string; changelog: string }

export interface SheetData {
  buildId: string;
  projectName: string;
  /** "1.4.0 · build 3" — what the tester calls this build. */
  label: string;
  commit: string;
  date: string;
  /** Where the app is, when it is deployed ('' = the files next to this sheet). */
  url: string;
  /** File names of the build's artifacts, as they sit next to the sheet. */
  artifacts: string[];
  /** The tester has the app already and it fetches this build itself (the payload channel): nothing to download. */
  installed?: boolean;
  features: SheetFeature[];
  items: SheetItem[];
}

export function esc(v: unknown): string {
  return String(v ?? '').replace(/[&<>"'`]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;', '`': '&#96;' }[c]!));
}

/** JSON that is safe inside a <script> element: no `<`, `>`, `&`, and no line separators JS treats as newlines. */
function scriptJson(v: unknown): string {
  return JSON.stringify(v).replace(/[<>&\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
}

/** A changelog body: a lead line, then `- ` bullets. Rendered as text — never as markup. */
function changelogHtml(body: string): string {
  const out: string[] = [];
  let list: string[] = [];
  const flush = () => { if (list.length) { out.push(`<ul>${list.map((l) => `<li>${esc(l)}</li>`).join('')}</ul>`); list = []; } };
  for (const raw of body.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) { flush(); continue; }
    const bullet = /^[-*•]\s+(.*)$/.exec(line);
    if (bullet) list.push(bullet[1]); else { flush(); out.push(`<p>${esc(line)}</p>`); }
  }
  flush();
  return out.join('');
}

const KIND_LABEL: Record<string, string> = { added: 'New', changed: 'Changed', fixed: 'Fixed', removed: 'Removed', security: 'Security' };

function itemHtml(i: SheetItem, n: number): string {
  const name = `r-${n}`;
  const choice = (value: ItemResult, label: string) =>
    `<label class="c c-${value}"><input type="radio" name="${name}" value="${value}"><span>${label}</span></label>`;
  return `<li class="item" data-id="${esc(i.id)}">
  <div class="what"><span class="t">${esc(i.text)}</span>${i.expect ? `<span class="e">You should see: ${esc(i.expect)}</span>` : ''}</div>
  <div class="choices" role="radiogroup" aria-label="Result">${choice('pass', 'Works')}${choice('fail', 'Does not work')}${choice('skip', 'Could not try')}</div>
  <textarea class="note" rows="2" maxlength="${RESULT_NOTE_MAX}" placeholder="What happened? (needed when it does not work)" aria-label="Note"></textarea>
</li>`;
}

const CSS = `
:root{--bg:#f6f7f9;--card:#fff;--ink:#16181d;--mute:#5c6370;--line:#dfe3ea;--accent:#2f6fed;--ok:#17803d;--okbg:#e6f5ec;--bad:#c0262d;--badbg:#fdecec;--skip:#8a6100;--skipbg:#fbf2d9}
@media (prefers-color-scheme:dark){:root{--bg:#0f1115;--card:#181b22;--ink:#eceef2;--mute:#9aa3b2;--line:#2a2f3a;--accent:#7aa5ff;--ok:#5fd08a;--okbg:#16301f;--bad:#ff8a8f;--badbg:#3a1a1c;--skip:#e6c15c;--skipbg:#33290f}}
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
main{max-width:760px;margin:0 auto;padding:20px 16px 96px}
h1{font-size:1.5rem;line-height:1.25;margin:0 0 4px}
h2{font-size:1.15rem;margin:0 0 6px}
.meta,.hint{color:var(--mute);font-size:.9rem}
.card{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:16px;margin-top:16px}
.tag{display:inline-block;font-size:.72rem;font-weight:600;letter-spacing:.04em;text-transform:uppercase;color:var(--accent);border:1px solid var(--line);border-radius:999px;padding:1px 8px;margin-right:8px;vertical-align:middle}
.log p{margin:6px 0}.log ul{margin:6px 0;padding-left:20px}
ol.items{list-style:none;margin:12px 0 0;padding:0}
.item{border-top:1px solid var(--line);padding:14px 0}
.item .t{display:block;font-weight:600}
.item .e{display:block;color:var(--mute);font-size:.93rem;margin-top:2px}
.choices{display:flex;flex-wrap:wrap;gap:8px;margin-top:10px}
.c{flex:1 1 30%;min-width:104px}
.c input{position:absolute;opacity:0;width:1px;height:1px}
.c span{display:block;text-align:center;padding:10px 8px;border:1px solid var(--line);border-radius:10px;cursor:pointer;font-size:.95rem;min-height:44px}
.c input:focus-visible+span{outline:2px solid var(--accent);outline-offset:2px}
.c-pass input:checked+span{background:var(--okbg);border-color:var(--ok);color:var(--ok);font-weight:600}
.c-fail input:checked+span{background:var(--badbg);border-color:var(--bad);color:var(--bad);font-weight:600}
.c-skip input:checked+span{background:var(--skipbg);border-color:var(--skip);color:var(--skip);font-weight:600}
textarea,input[type=text]{width:100%;margin-top:10px;padding:10px;border:1px solid var(--line);border-radius:10px;background:var(--bg);color:var(--ink);font:inherit}
.item.need .note{border-color:var(--bad)}
.files{margin:8px 0 0;padding-left:20px;word-break:break-all}
a{color:var(--accent);word-break:break-all}
button{font:inherit;font-weight:600;border:0;border-radius:10px;padding:12px 18px;background:var(--accent);color:#fff;cursor:pointer;min-height:44px}
@media (prefers-color-scheme:dark){button{color:#0f1115}}
.bar{position:fixed;left:0;right:0;bottom:0;background:var(--card);border-top:1px solid var(--line);padding:10px 16px}
.bar div{max-width:760px;margin:0 auto;display:flex;align-items:center;gap:12px;justify-content:space-between}
#count{font-size:.9rem;color:var(--mute)}
#out{display:none;font:13px/1.4 ui-monospace,Menlo,Consolas,monospace;min-height:180px}
#out.show{display:block}
`;

// The sheet's whole behaviour. It reads the marks from the page, keeps them in this browser, and
// writes the results block. No fetch, no XHR, no beacon, no external resource.
const JS = `
(function(){
  var items=[].slice.call(document.querySelectorAll('.item'));
  var key='nc-test-sheet:'+BUILD.id;
  var tester=document.getElementById('tester'), overall=document.getElementById('overall-notes'), out=document.getElementById('out'), count=document.getElementById('count'), said=document.getElementById('said');
  function read(){
    var rows=items.map(function(li){
      var c=li.querySelector('input:checked');
      return {id:li.getAttribute('data-id'),result:c?c.value:'',note:li.querySelector('.note').value.trim()};
    });
    return {tester:tester.value.trim(),notes:overall.value.trim(),items:rows};
  }
  function save(){ try{localStorage.setItem(key,JSON.stringify(read()));}catch(e){} tally(); }
  function load(){
    var s=null; try{s=JSON.parse(localStorage.getItem(key)||'null');}catch(e){}
    if(!s) return;
    tester.value=s.tester||''; overall.value=s.notes||'';
    var by={}; (s.items||[]).forEach(function(r){by[r.id]=r;});
    items.forEach(function(li){
      var r=by[li.getAttribute('data-id')]; if(!r) return;
      [].forEach.call(li.querySelectorAll('input'),function(i){i.checked=i.value===r.result;});
      li.querySelector('.note').value=r.note||'';
    });
  }
  function tally(){
    var d=read().items, n={pass:0,fail:0,skip:0,todo:0};
    d.forEach(function(r){ n[r.result||'todo']++; });
    items.forEach(function(li,i){ li.className='item'+(d[i].result==='fail'&&!d[i].note?' need':''); });
    count.textContent=n.pass+' work · '+n.fail+' do not · '+n.skip+' not tried · '+n.todo+' to go';
    return n;
  }
  function block(){
    var d=read(), n=tally();
    var payload={v:1,build:BUILD.id,tester:d.tester,overall:n.fail?'fail':(n.todo||n.skip?'':'pass'),notes:d.notes,
      items:d.items.filter(function(r){return r.result;})};
    var lines=['Test results — '+BUILD.name+' — '+BUILD.label, n.pass+' work, '+n.fail+' do not, '+n.skip+' not tried, '+n.todo+' not marked.'];
    d.items.forEach(function(r,i){ if(r.result==='fail') lines.push('Does not work: '+items[i].querySelector('.t').textContent+(r.note?' — '+r.note:'')); });
    return lines.join('\\n')+'\\n\\n'+BEGIN+'\\n'+JSON.stringify(payload)+'\\n'+END+'\\n';
  }
  document.addEventListener('change',save); document.addEventListener('input',save);
  document.getElementById('copy').addEventListener('click',function(){
    var text=block();
    out.value=text; out.className='show';
    function done(ok){ said.textContent=ok?'Copied. Paste it into a message to the person who sent you this build.':'Select all of the text above, copy it, and send it to the person who sent you this build.'; out.focus(); out.select(); }
    if(navigator.clipboard&&navigator.clipboard.writeText){ navigator.clipboard.writeText(text).then(function(){done(true);},function(){done(false);}); }
    else { out.focus(); out.select(); var ok=false; try{ok=document.execCommand('copy');}catch(e){} done(ok); }
  });
  load(); tally();
})();
`;

/** The whole sheet, as one HTML document. */
export function renderTestSheet(d: SheetData): string {
  let n = 0;
  const list = (items: SheetItem[]) => (items.length ? `<ol class="items">${items.map((i) => itemHtml(i, ++n)).join('\n')}</ol>` : '<p class="hint">Nothing to check here.</p>');
  const features = d.features.map((f) => `<section class="card">
  <h2><span class="tag">${esc(KIND_LABEL[f.kind] ?? 'Changed')}</span>${esc(f.title)}</h2>
  <div class="log">${changelogHtml(f.changelog)}</div>
  ${list(d.items.filter((i) => i.goalId === f.goalId))}
</section>`).join('\n');
  const known = new Set(d.features.map((f) => f.goalId));
  const general = d.items.filter((i) => !known.has(i.goalId));
  const where = d.installed
    ? `<p>Open the app you already have installed. It fetches this build when it starts — if it still shows an older version, close it completely and open it again.</p>${d.url ? `<p>More about this build: <a href="${esc(d.url)}" rel="noopener noreferrer">${esc(d.url)}</a></p>` : ''}`
    : d.url
    ? `<p>Open the app here: <a href="${esc(d.url)}" rel="noopener noreferrer">${esc(d.url)}</a></p>`
    : d.artifacts.length
      ? `<p>The build is in the same folder as this sheet:</p><ul class="files">${d.artifacts.map((a) => `<li>${esc(a)}</li>`).join('')}</ul>`
      : '';
  const title = `${d.projectName} — ${d.label} — test sheet`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<meta name="referrer" content="no-referrer">
<title>${esc(title)}</title>
<style>${CSS}</style>
</head>
<body>
<main>
<header>
  <h1>${esc(d.projectName)} — ${esc(d.label)}</h1>
  <p class="meta">Test sheet · ${esc(d.date)}${d.commit ? ` · version ${esc(d.commit.slice(0, 10))}` : ''}</p>
</header>
<section class="card">
  <h2>How to use this sheet</h2>
  <p>Try each item below in the app. Mark it <b>Works</b>, <b>Does not work</b> or <b>Could not try</b>. When something does not work, write what you did and what happened. At the end, press <b>Copy results</b> and send the copied text back.</p>
  ${where}
  <label class="hint" for="tester">Your name</label>
  <input type="text" id="tester" maxlength="100" autocomplete="name">
</section>
${features}
${general.length ? `<section class="card"><h2>${d.features.length ? 'Always check' : 'What to check'}</h2>${list(general)}</section>` : ''}
<section class="card">
  <h2>Anything else?</h2>
  <textarea id="overall-notes" rows="3" maxlength="${RESULT_NOTE_MAX}" placeholder="Anything you noticed that is not in the list" aria-label="Other notes"></textarea>
  <textarea id="out" readonly aria-label="Results to send back"></textarea>
  <p class="hint" id="said" role="status"></p>
</section>
</main>
<div class="bar"><div><span id="count"></span><button type="button" id="copy">Copy results</button></div></div>
<script>var BUILD=${scriptJson({ id: d.buildId, name: d.projectName, label: d.label })},BEGIN=${scriptJson(RESULTS_BEGIN)},END=${scriptJson(RESULTS_END)};${JS}</script>
</body>
</html>
`;
}

// ── the block that comes back ────────────────────────────────────────────────────

export interface ReturnedItem { id: string; result: ItemResult; note: string }
export interface ReturnedResults { build: string; tester: string; overall: '' | 'pass' | 'fail'; notes: string; items: ReturnedItem[] }

/** The block as the sheet writes it — the format, in one place (the sheet's script writes the same thing). */
export function resultsBlock(r: ReturnedResults): string {
  return `${RESULTS_BEGIN}\n${JSON.stringify({ v: 1, ...r })}\n${RESULTS_END}\n`;
}

const line = (v: unknown, max: number): string => (typeof v === 'string' ? v : '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim().slice(0, max);

/**
 * Read a pasted block. It may arrive wrapped in a message ("here you go: …"), so the part between
 * the markers is taken; without markers the text must be the JSON itself. Untrusted: anything that
 * is not the expected shape is refused or dropped, and every string is cut to its limit.
 */
export function parseResultsBlock(raw: unknown): { ok: true; value: ReturnedResults; dropped: number } | { ok: false; error: string } {
  if (typeof raw !== 'string' || !raw.trim()) return { ok: false, error: 'paste the results the tester sent back' };
  if (raw.length > RESULTS_MAX_CHARS) return { ok: false, error: `that is too long to be a results block (${raw.length} characters; at most ${RESULTS_MAX_CHARS})` };
  const a = raw.indexOf(RESULTS_BEGIN);
  const b = raw.lastIndexOf(RESULTS_END);
  const body = (a >= 0 && b > a ? raw.slice(a + RESULTS_BEGIN.length, b) : raw).trim();
  let parsed: unknown;
  try { parsed = JSON.parse(body); } catch { return { ok: false, error: 'this is not a results block from a test sheet — paste everything "Copy results" produced, including the BEGIN and END lines' }; }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { ok: false, error: 'this is not a results block from a test sheet' };
  const p = parsed as Record<string, unknown>;
  if (p.v !== 1) return { ok: false, error: 'this results block is of a version NeonCore does not read' };
  if (typeof p.build !== 'string' || !p.build) return { ok: false, error: 'this results block does not say which test build it is for' };
  if (!Array.isArray(p.items)) return { ok: false, error: 'this results block has no items' };
  if (p.items.length > RESULT_ITEMS_MAX) return { ok: false, error: `this results block has too many items (${p.items.length})` };
  const items: ReturnedItem[] = [];
  const seen = new Set<string>();
  let dropped = 0;
  for (const it of p.items) {
    const r = (it && typeof it === 'object' ? it : {}) as Record<string, unknown>;
    const id = typeof r.id === 'string' ? r.id.slice(0, 200) : '';
    const result = (ITEM_RESULTS as readonly string[]).includes(String(r.result)) ? r.result as ItemResult : null;
    if (!id || !result || seen.has(id)) { dropped++; continue; }
    seen.add(id);
    items.push({ id, result, note: line(r.note, RESULT_NOTE_MAX) });
  }
  return {
    ok: true, dropped,
    value: { build: p.build.slice(0, 100), tester: line(p.tester, 100).replace(/\s+/g, ' '), overall: p.overall === 'pass' || p.overall === 'fail' ? p.overall : '', notes: line(p.notes, RESULT_NOTE_MAX), items },
  };
}
