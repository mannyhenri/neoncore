/**
 * The Atlas Inspector: the selected star, planet or system (docs/codeatlas-starmap/plan.md T9;
 * acceptance/codeatlas-starmap/contract.ts). Details as dt/dd rows; a file's "Depends on" and "Used by"
 * are its file-level import and call links, each one selecting that file. Everything shown comes from
 * the mapped repo and is rendered as React text only.
 */
import type { MeaningState } from '@neoncore/client';
import type { Scene } from '../atlas/scene';
import { InspectorSummary } from './atlas/InspectorSummary';
import { fileOf } from '../atlas/scene';

const PANEL = 'rounded-[18px] bg-gl-surface border border-white/[0.08] p-4 space-y-3';
const DT = 'text-[11px] uppercase tracking-wide text-gray-500';
const DD = 'text-[13px] text-gray-100 font-mono break-all';

function Rows({ rows }: { rows: [string, string][] }) {
  return (
    <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1.5 items-baseline">
      {rows.map(([k, v]) => (
        <div key={k} className="contents">
          <dt className={DT}>{k}</dt>
          <dd className={DD}>{v}</dd>
        </div>
      ))}
    </dl>
  );
}

function Links({ title, testId, files, onSelect }: { title: string; testId: string; files: string[]; onSelect: (id: string) => void }) {
  return (
    <div>
      <div className={`${DT} mb-1`}>{title} · {files.length}</div>
      <ul data-testid={testId} className="space-y-0.5">
        {files.map((p) => (
          <li key={p}>
            <button type="button" data-id={p} onClick={() => onSelect(p)} className="text-left text-[13px] font-mono text-neon-300 hover:text-neon-100 break-all">
              {p}
            </button>
          </li>
        ))}
        {!files.length && <li className="text-[12px] text-gray-500">none</li>}
      </ul>
    </div>
  );
}

const utcDate = (unix: number | null) => (unix == null ? '—' : new Date(unix * 1000).toISOString().slice(0, 10));

/** "Impact": what changing the selected file or symbol would affect. */
function ImpactButton({ onClick }: { onClick: () => void }) {
  return (
    <button type="button" data-testid="inspector-impact" onClick={onClick}
      className="w-full h-9 rounded-[10px] border border-neon-400/40 text-[13px] font-semibold text-neon-200 hover:bg-neon-400/[0.08]">
      Impact
    </button>
  );
}

export function AtlasInspector({ scene, selected, meaning, onSelect, onClose, onImpact }: {
  scene: Scene; selected: string | null; meaning?: MeaningState | null; onSelect: (id: string) => void; onClose: () => void;
  /** Ask what changing this file or symbol would affect (CodeAtlas 4). Absent: no Impact button. */
  onImpact?: (change: { symbol: string } | { file: string }) => void;
}) {
  if (!selected) return null;
  const p = scene.payload;
  const file = p.files.find((f) => f.path === selected);
  const symbol = !file ? p.symbols.find((s) => s.id === selected) : undefined;
  const system = !file && !symbol ? p.systems.find((s) => s.path === selected) : undefined;
  if (!file && !symbol && !system) return null;

  const header = (kind: string) => (
    <div className="flex items-center justify-between gap-2">
      <div className="text-[12px] uppercase tracking-wide text-neon-300">{kind}</div>
      <button type="button" onClick={onClose} aria-label="Close inspector" className="text-gray-400 hover:text-gray-100 text-[13px]">Close</button>
    </div>
  );

  return (
    <aside aria-label="Inspector" className={PANEL}>
      {file && (
        <>
          {header('File')}
          <Rows rows={[
            ['Path', file.path],
            ['Language', file.language],
            ['Lines', String(file.loc)],
            ['Complexity', String(file.complexity)],
            ['Commits', String(file.commits)],
            ['Authors', String(file.authors)],
            ['Main author', file.mainAuthor ?? '—'],
            ['Last changed', utcDate(file.lastChanged)],
          ]} />
          <Links title="Depends on" testId="inspector-depends-on" files={[...scene.dependsOn(file.path)].sort()} onSelect={onSelect} />
          <Links title="Used by" testId="inspector-used-by" files={[...scene.usedBy(file.path)].sort()} onSelect={onSelect} />
          <InspectorSummary level="file" id={file.path} meaning={meaning} />
          {onImpact && <ImpactButton onClick={() => onImpact({ file: file.path })} />}
        </>
      )}
      {symbol && (
        <>
          {header('Symbol')}
          <Rows rows={[['Name', symbol.name], ['Kind', symbol.kind], ['Line', String(symbol.line)], ['Complexity', String(symbol.complexity)]]} />
          <div>
            <div className={`${DT} mb-1`}>In</div>
            <button type="button" onClick={() => onSelect(fileOf(symbol.id))} className="text-left text-[13px] font-mono text-neon-300 hover:text-neon-100 break-all">
              {symbol.file}
            </button>
          </div>
          <InspectorSummary level={symbol.kind === 'function' || symbol.kind === 'method' ? 'function' : null} id={symbol.id} meaning={meaning} />
          {onImpact && <ImpactButton onClick={() => onImpact({ symbol: symbol.id })} />}
        </>
      )}
      {system && (
        <>
          {header('Folder')}
          <Rows rows={[['Folder', system.path], ['Files', String(p.files.filter((f) => f.path.startsWith(`${system.path}/`)).length)]]} />
          <InspectorSummary level="folder" id={system.path} meaning={meaning} />
        </>
      )}
    </aside>
  );
}
