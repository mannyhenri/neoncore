/**
 * THE DESIGN STAGE — one place, three parts, in the order the designing goes:
 *
 *   The app        every feature's blueprint side by side: the whole app, drawn
 *   Design system  the colours, type and components every screen is drawn on
 *   Architecture   how it is built: the notes and the page with diagrams
 *
 * Above the parts, on all three: whether each repo of the project holds the design, and one button
 * that commits it (the `design/` folder; the design system publishes its own `design-system/`).
 *
 * A design made outside NeonCore is loaded as an HTML file into any of them: a page of the whole
 * app, a page of the design system, the architecture page, or one feature's screen.
 */
import { EmptyScene } from './EmptyScene';
import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react';
import { api } from '../lib/api';
import type { Agent, DesignAssets, DesignFeature, DesignLoadTarget, DesignPage, DesignRepo, DesignRepoResult, Goal, MockupSummary, Project } from '../types';
import { DESIGN_PARTS, DESIGN_PART_LABEL, type DesignPart } from '../lib/projectStages';
import { BlueprintBay } from './BlueprintBay';
import { DesignSystemTab } from './DesignSystemTab';
import { DocsBar, RefreshFromCode, ArchitectureTab, REFRESH_INITIAL } from './ProjectHub';

const primaryBtn = 'inline-flex items-center justify-center whitespace-nowrap h-10 px-4 btn-primary rounded-[10px] text-[13px] font-semibold transition-colors disabled:opacity-40 disabled:cursor-not-allowed';
const quietBtn = 'inline-flex items-center justify-center whitespace-nowrap h-9 px-3 btn-ghost rounded-[8px] text-[13px] font-semibold transition-colors disabled:opacity-40';
const eyebrow = 'font-mono text-[11px] uppercase tracking-[0.12em] text-gray-400';
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const baseName = (p: string) => p.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || p;

type ScreenStatus = Exclude<MockupSummary['status'], 'superseded'> | 'none';
/** What a feature's row says about its blueprint. */
const SCREEN_LABEL: Record<ScreenStatus, string> = {
  none: 'Not drawn yet', pending: 'Being drawn', ready: 'Waiting for your review', approved: 'Approved',
  skipped: 'Building without a blueprint', failed: 'Did not finish',
};
const statusOf = (f: DesignFeature): ScreenStatus => (!f.mockup || f.mockup.status === 'superseded' ? 'none' : f.mockup.status);
const isDrawn = (f: DesignFeature) => !!f.mockup?.hasHtml && (f.mockup.status === 'ready' || f.mockup.status === 'approved');

const REPO_LABEL: Record<DesignRepo['state'], string> = { current: 'Committed', behind: 'Changed since the last commit', none: 'Not committed yet', unavailable: 'Cannot commit here' };
const REPO_TONE: Record<DesignRepo['state'], string> = {
  current: 'border-emerald-400/40 text-emerald-200', behind: 'border-[#F5A524]/55 text-[#FFC14D]',
  none: 'border-white/15 text-gray-300', unavailable: 'border-ember-500/50 text-ember-300',
};

/** The server keeps a loaded page under this many characters (lib/design-pages.ts). */
const MAX_LOADED_BYTES = 4_000_000;
const readText = (file: File) => new Promise<string>((resolve, reject) => {
  const r = new FileReader();
  r.onload = () => resolve(String(r.result ?? ''));
  r.onerror = () => reject(new Error('the file could not be read'));
  r.readAsText(file);
});

/**
 * "Load an HTML file" for one item of the stage. `replaces` names what the file takes the place of:
 * it is asked before anything is sent. `onLoad` answers what was done to the page (its notes).
 */
function LoadHtml({ target, label, replaces, compact, onLoad }: {
  target: DesignLoadTarget; label: string; replaces?: string; compact?: boolean; onLoad: (name: string, html: string) => Promise<string[]>;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [picked, setPicked] = useState<{ name: string; html: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<{ ok: boolean; text: string } | null>(null);
  const send = async (f: { name: string; html: string }) => {
    setBusy(true); setPicked(null);
    try { const notes = await onLoad(f.name, f.html); setSaid({ ok: true, text: [`Loaded ${f.name}.`, ...notes].join(' ') }); }
    catch (e) { setSaid({ ok: false, text: `Not loaded: ${f.name}: ${errText(e)}` }); }
    finally { setBusy(false); }
  };
  const pick = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setSaid(null);
    if (file.size > MAX_LOADED_BYTES) { setSaid({ ok: false, text: `Not loaded: ${file.name} is ${(file.size / 1_000_000).toFixed(1)} MB, and a loaded page is kept under ${MAX_LOADED_BYTES / 1_000_000} MB` }); return; }
    let html = '';
    try { html = await readText(file); } catch (err) { setSaid({ ok: false, text: `Not loaded: ${file.name}: ${errText(err)}` }); return; }
    if (replaces) setPicked({ name: file.name, html }); else await send({ name: file.name, html });
  };
  return (
    <span className={compact ? 'inline-flex items-center gap-2' : 'inline-flex items-center gap-2 flex-wrap'}>
      <input ref={input} type="file" accept=".html,.htm,text/html" className="hidden" data-load-target={target} onChange={pick} />
      {!picked && <button type="button" className={quietBtn} disabled={busy} title="A page designed outside NeonCore, as one HTML file" onClick={() => input.current?.click()}>{busy ? 'Loading…' : label}</button>}
      {picked && (
        <span data-testid="load-replace" className="inline-flex items-center gap-2 flex-wrap text-[13px] text-[#FFC14D]">
          Replace {replaces} with {picked.name}?
          <button type="button" className={quietBtn} onClick={() => void send(picked)}>Replace</button>
          <button type="button" className={quietBtn} onClick={() => setPicked(null)}>Cancel</button>
        </span>
      )}
      {said && <span data-testid="load-said" role="status" className={`text-[12px] ${said.ok ? 'text-gray-400' : 'text-ember-300'} ${compact ? 'max-w-[220px]' : 'max-w-xl'}`}>{said.text}</span>}
    </span>
  );
}

const pageSrc = (id: string) => `/api/design-assets/pages/${id}/html`;

/** The pages loaded into one part: side by side, each opened full size, each removable. */
function LoadedPages({ pages, title, onRemove }: { pages: DesignPage[]; title: string; onRemove: (id: string) => Promise<void> }) {
  const [open, setOpen] = useState<string | null>(null);
  const [removing, setRemoving] = useState(false);
  const [err, setErr] = useState('');
  const opened = pages.find((p) => p.id === open) ?? null;
  useEffect(() => { setRemoving(false); setErr(''); }, [open]);
  if (pages.length === 0) return null;
  if (opened) {
    const remove = async () => { setErr(''); try { await onRemove(opened.id); setOpen(null); } catch (e) { setErr(errText(e)); } };
    return (
      <div data-testid="loaded-page-open" className="space-y-3">
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <div className="min-w-0">
            <h3 className="font-display text-[18px] text-white font-semibold truncate">{opened.name}</h3>
            <p className="text-[12px] text-gray-500">Loaded from {opened.source || 'a file'} · kept as a static page</p>
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            {removing
              ? (<><span className="text-[13px] text-[#FFC14D]">Remove this page from the design?</span>
                <button type="button" className={quietBtn} onClick={remove}>Remove it</button>
                <button type="button" className={quietBtn} onClick={() => setRemoving(false)}>Keep it</button></>)
              : <button type="button" className={quietBtn} onClick={() => setRemoving(true)}>Remove</button>}
            <button type="button" className={quietBtn} onClick={() => setOpen(null)}>Back</button>
          </div>
        </div>
        {err && <p className="text-[13px] text-ember-300">Not removed: {err}</p>}
        <iframe title={opened.name} sandbox="" src={pageSrc(opened.id)} className="block w-full h-[78vh] rounded-[14px] border border-white/10 bg-white" />
      </div>
    );
  }
  return (
    <div className="space-y-2">
      <span className={eyebrow}>{title} · {pages.length}</span>
      <div className="grid gap-4 [grid-template-columns:repeat(auto-fill,minmax(280px,1fr))]">
        {pages.map((p) => (
          <button key={p.id} type="button" data-loaded-page={p.id} onClick={() => setOpen(p.id)}
            className="group text-left rounded-[14px] border border-white/10 bg-white/[0.03] overflow-hidden hover:border-neon-500/60 transition-colors">
            <span className="block relative aspect-[16/10] overflow-hidden bg-white">
              <iframe title={`${p.name}: loaded page`} sandbox="" loading="lazy" tabIndex={-1} src={pageSrc(p.id)}
                className="absolute top-0 left-0 w-[400%] h-[400%] origin-top-left scale-[0.25] pointer-events-none border-0" />
            </span>
            <span className="flex items-center justify-between gap-2 px-3 py-2 border-t border-white/10">
              <span className="text-[13px] font-semibold text-gray-100 truncate">{p.name}</span>
              <span className="shrink-0 text-[12px] text-gray-400">Loaded</span>
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}

/** The set, read feature by feature: what a server without the one-set route can still give. */
async function readOneByOne(features: Goal[]): Promise<DesignFeature[]> {
  const out: DesignFeature[] = new Array(features.length);
  let next = 0;
  const worker = async () => {
    for (let i = next++; i < features.length; i = next++) {
      const f = features[i];
      let mockup: MockupSummary | null = null;
      try { mockup = (await api.getFeatureMockup(f.id))?.mockup ?? null; } catch { mockup = null; }
      out[i] = { goalId: f.id, name: f.name, slug: '', area: '', imported: f.origin === 'imported', mockup };
    }
  };
  await Promise.all(Array.from({ length: Math.min(6, features.length) }, worker));
  return out;
}

export function DesignStage({ project, agents, repos, features, version, onChanged, part, onPart }: {
  project: Project; agents: Agent[]; repos: string[]; features: Goal[]; version: number; onChanged: () => void;
  part: DesignPart; onPart: (p: DesignPart) => void;
}) {
  const [assets, setAssets] = useState<DesignAssets | null>(null);
  /** The server answered without the one-set route: the gallery is read feature by feature, and nothing can be committed. */
  const [older, setOlder] = useState(false);
  const [list, setList] = useState<DesignFeature[] | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [committing, setCommitting] = useState(false);
  const [results, setResults] = useState<DesignRepoResult[] | null>(null);
  const [err, setErr] = useState('');
  /** Bumped when a loaded page changes what a part shows from its own read (the opened screen, the architecture page). */
  const [reread, setReread] = useState(0);
  const featureKey = useMemo(() => features.map((f) => f.id).join(','), [features]);

  const load = useCallback(async () => {
    try {
      const a = await api.getDesignAssets(project.id);
      // Anything but the set itself (an older server answers its page shell) is read as "no such route".
      if (!Array.isArray(a?.features) || !a.designSystem || !a.architecture || !Array.isArray(a.repos)) throw new Error('not the design set');
      setAssets(a); setList(a.features); setOlder(false);
    } catch {
      setOlder(true); setAssets(null);
      setList(await readOneByOne(features));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project.id, featureKey]);
  useEffect(() => { void load(); }, [load, version]);
  const drawing = !!list?.some((f) => f.mockup?.status === 'pending');
  useEffect(() => {
    if (!drawing) return;
    const t = setInterval(load, 6000);
    return () => clearInterval(t);
  }, [drawing, load]);

  const commit = async () => {
    setErr(''); setCommitting(true);
    try { const r = await api.commitDesign(project.id); setResults(r.repos); setAssets(r.assets); setList(r.assets.features); }
    catch (e) { setErr(errText(e)); } finally { setCommitting(false); }
  };

  const take = (a: DesignAssets) => { setAssets(a); setList(a.features); };
  const loadPage = (target: Exclude<DesignLoadTarget, 'feature'>) => async (name: string, html: string) => {
    const r = await api.loadDesignPage(project.id, target, name, html);
    take(r.assets);
    if (target === 'architecture') { setReread((n) => n + 1); onChanged(); }
    return r.notes;
  };
  const loadScreen = (goalId: string) => async (name: string, html: string) => {
    const r = await api.loadMockup(goalId, name, html);
    setReread((n) => n + 1);
    await load();
    return r.notes;
  };
  const removePage = async (id: string) => { take((await api.removeDesignPage(project.id, id)).assets); };
  const pagesOf = (p: DesignPage['part']) => (assets?.pages ?? []).filter((x) => x.part === p);
  /** Loading needs the one-set server: an older one has nowhere to keep the page. */
  const canLoad = !older && !!assets;

  const shown = (list ?? []).filter(isDrawn);
  const waiting = (list ?? []).filter((f) => !isDrawn(f) && !f.imported);
  const approved = shown.filter((f) => f.mockup?.status === 'approved').length;
  const opened = open ? (list ?? []).find((f) => f.goalId === open) ?? null : null;
  const system = assets?.designSystem ?? null;
  const hasArchitecture = assets ? assets.architecture.notes || assets.architecture.page : !!(project.architecture?.trim() || project.hasArchitecturePage);
  const partNote: Record<DesignPart, string> = {
    app: list ? `${shown.length} of ${shown.length + waiting.length} screens drawn` : '',
    system: system ? (system.finalized ? `${system.name || 'Finalized'} · v${system.version}` : 'Not finalized yet') : '',
    architecture: hasArchitecture ? 'Written' : 'Not written yet',
  };
  const repoRows: DesignRepo[] = assets?.repos ?? repos.map((r) => ({ repoPath: r, state: 'none' as const, detail: '' }));

  return (
    <div className="space-y-4" data-design-stage>
      <section data-testid="design-in-repo" className="glass rounded-[14px] border border-white/10 p-4 space-y-2">
        <div className="flex items-start justify-between gap-3 flex-wrap">
          <div className="max-w-2xl">
            <span className={eyebrow}>In the repo</span>
            <p className="text-[13px] text-gray-400 mt-1">
              The design is kept with the code: every drawn screen, the page that shows them together, and the architecture, in <code className="font-mono text-gray-200">design/</code>.
              One commit of exactly that folder, pushed, in each repo of the project. The design system has its own folder, <code className="font-mono text-gray-200">design-system/</code>, published from its part below.
            </p>
          </div>
          {!older && assets && repoRows.length > 0 && (
            <button type="button" className={primaryBtn} disabled={committing} onClick={commit}>
              {committing ? 'Committing…' : `Commit the design to ${repoRows.length === 1 ? 'the repo' : `${repoRows.length} repos`}`}
            </button>
          )}
        </div>
        {older && <p className="text-[13px] text-[#FFC14D]">This server is older than this page. Restart it on the current build to commit the design to the repo.</p>}
        {!older && repoRows.length === 0 && <p className="text-[13px] text-gray-500">This project has no repo yet. Add one in Setup, then commit the design.</p>}
        {!older && repoRows.length > 0 && (
          <ul className="space-y-1">
            {repoRows.map((r) => {
              const res = results?.find((x) => x.repoPath === r.repoPath);
              return (
                <li key={r.repoPath} data-repo={r.repoPath} data-state={r.state} className="flex items-center gap-2 flex-wrap text-[13px]">
                  <span className="font-mono text-gray-200" title={r.repoPath}>{baseName(r.repoPath)}</span>
                  <span className={`px-2 h-6 inline-flex items-center rounded-full text-[12px] border ${REPO_TONE[r.state]}`}>{REPO_LABEL[r.state]}</span>
                  <span className="text-gray-500">{res ? `${res.detail}${res.commit && res.status !== 'failed' ? ` · ${res.commit}` : ''}` : r.detail}</span>
                </li>
              );
            })}
          </ul>
        )}
        {err && <p className="text-[13px] text-ember-300">Not committed: {err}</p>}
      </section>

      <div role="tablist" aria-label="Parts of the design" className="flex gap-1.5 flex-wrap">
        {DESIGN_PARTS.map((p, i) => {
          const on = part === p;
          return (
            <button key={p} type="button" role="tab" aria-selected={on} data-design-part={p} onClick={() => onPart(p)}
              className={`flex-1 min-w-[180px] text-left rounded-[8px] border px-3 py-2 transition-colors ${on ? 'border-neon-500/70 bg-neon-500/15 shadow-[inset_0_-2px_0_#3FB4FF]' : 'border-white/10 bg-white/[0.03] hover:bg-white/[0.06]'}`}>
              <span className="block font-mono text-[11px] text-gray-500">{String(i + 1).padStart(2, '0')}</span>
              <span className={`block text-[14px] font-bold ${on ? 'text-white' : 'text-gray-200'}`}>{DESIGN_PART_LABEL[p]}</span>
              <span className="block text-[12px] font-mono text-gray-400 min-h-[18px] truncate">{partNote[p]}</span>
            </button>
          );
        })}
      </div>

      {part === 'app' && (
        <section data-testid="design-gallery" className="space-y-4">
          {opened ? (
            <div className="space-y-3" data-opened-screen={opened.goalId}>
              <div className="flex items-center justify-between gap-3 flex-wrap">
                <h3 className="font-display text-[18px] text-white font-semibold">{opened.name}</h3>
                <div className="flex items-center gap-2 flex-wrap">
                  {canLoad && <LoadHtml target="feature" label="Load an HTML file for this screen" replaces={opened.mockup?.hasHtml ? 'the current screen' : undefined} onLoad={loadScreen(opened.goalId)} />}
                  <button type="button" className={quietBtn} onClick={() => { setOpen(null); void load(); onChanged(); }}>Back to all screens</button>
                </div>
              </div>
              <BlueprintBay key={`${opened.goalId}:${reread}`} goalId={opened.goalId} agents={agents} projectRepos={repos} />
            </div>
          ) : (<>
            <div className="flex items-start justify-between gap-3 flex-wrap">
              <p className="text-[13px] text-gray-400 max-w-3xl">
                The whole app, drawn: one screen per feature, on the project's design system. Open a screen to review it, ask for changes or approve it.
                {list && shown.length > 0 && ` ${approved} of ${shown.length} drawn screens approved.`}
                {canLoad && ' A design made outside NeonCore is loaded as an HTML file: the whole app here, or one screen from its feature.'}
              </p>
              {canLoad && <LoadHtml target="app" label="Load a design of the whole app" onLoad={loadPage('app')} />}
            </div>
            <LoadedPages pages={pagesOf('app')} title="The whole app, loaded" onRemove={removePage} />
            {!list && <p className="text-[13px] text-gray-500">Reading the screens…</p>}
            {list && shown.length === 0 && <EmptyScene scene="drawing"><p className="text-[13px] text-gray-500">No screen is drawn yet. Open a feature below to have a cartridge draw it.</p></EmptyScene>}
            {shown.length > 0 && (
              <div className="grid gap-4 [grid-template-columns:repeat(auto-fill,minmax(280px,1fr))]">
                {shown.map((f) => (
                  <button key={f.goalId} type="button" data-screen={f.goalId} onClick={() => setOpen(f.goalId)}
                    className="group text-left rounded-[14px] border border-white/10 bg-white/[0.03] overflow-hidden hover:border-neon-500/60 transition-colors">
                    <span className="block relative aspect-[16/10] overflow-hidden bg-white">
                      <iframe title={`${f.name}: blueprint`} sandbox="" loading="lazy" tabIndex={-1} src={`/api/mockups/${f.mockup!.id}/html`}
                        className="absolute top-0 left-0 w-[400%] h-[400%] origin-top-left scale-[0.25] pointer-events-none border-0" />
                    </span>
                    <span className="flex items-center justify-between gap-2 px-3 py-2 border-t border-white/10">
                      <span className="text-[13px] font-semibold text-gray-100 truncate">{f.name}</span>
                      <span className={`shrink-0 text-[12px] ${f.mockup!.status === 'approved' ? 'text-emerald-300' : 'text-[#FFC14D]'}`}>{SCREEN_LABEL[statusOf(f)]}</span>
                    </span>
                  </button>
                ))}
              </div>
            )}
            {waiting.length > 0 && (
              <div className="space-y-2">
                <span className={eyebrow}>Not drawn · {waiting.length}</span>
                <ul className="grid gap-1.5 [grid-template-columns:repeat(auto-fill,minmax(320px,1fr))]">
                  {waiting.map((f) => (
                    <li key={f.goalId} data-not-drawn={f.goalId} className="flex items-center justify-between gap-2 rounded-[8px] border border-white/10 bg-white/[0.03] px-3 py-1.5">
                      <span className="min-w-0">
                        <span className="block text-[13px] text-gray-200 truncate">{f.name}</span>
                        <span className={`block text-[12px] ${statusOf(f) === 'failed' ? 'text-ember-300' : 'text-gray-500'}`}>{SCREEN_LABEL[statusOf(f)]}</span>
                      </span>
                      <span className="shrink-0 inline-flex items-center gap-1.5">
                        {canLoad && <LoadHtml compact target="feature" label="Load" onLoad={loadScreen(f.goalId)} />}
                        <button type="button" className={quietBtn} onClick={() => setOpen(f.goalId)}>{statusOf(f) === 'pending' ? 'Open' : 'Draw'}</button>
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </>)}
        </section>
      )}

      {part === 'system' && (<>
        {canLoad && (
          <section className="glass rounded-[14px] border border-white/10 p-4 space-y-3">
            <div className="flex items-start justify-between gap-3 flex-wrap">
              <p className="text-[13px] text-gray-400 max-w-2xl">A design system made outside NeonCore (a style guide, a component sheet) is loaded as an HTML file. It is kept beside the one built here and committed with the design.</p>
              <LoadHtml target="system" label="Load a design system page" onLoad={loadPage('system')} />
            </div>
            <LoadedPages pages={pagesOf('system')} title="Loaded" onRemove={removePage} />
          </section>
        )}
        <DesignSystemTab project={project} />
      </>)}

      {part === 'architecture' && (<>
        <DocsBar project={project} onChanged={onChanged} />
        <RefreshFromCode key="architecture" project={project} agents={agents} version={version} onChanged={onChanged} initial={REFRESH_INITIAL.architecture} />
        {canLoad && (
          <section className="glass rounded-[14px] border border-white/10 p-4 flex items-start justify-between gap-3 flex-wrap">
            <p className="text-[13px] text-gray-400 max-w-2xl">An architecture page made outside NeonCore is loaded as an HTML file. It becomes the page with diagrams shown below, and is committed with the design.</p>
            <LoadHtml target="architecture" label="Load an architecture page" replaces={assets?.architecture.page ? 'the architecture page' : undefined} onLoad={loadPage('architecture')} />
          </section>
        )}
        <ArchitectureTab key={reread} project={project} version={version + reread} onChanged={onChanged} />
      </>)}
    </div>
  );
}
