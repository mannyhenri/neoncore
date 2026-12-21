/**
 * PROJECT SETUP: ONE READINESS LIST — every setting a project is given once, on one page: what is
 * ready, what is missing, and the stage each missing one blocks. The list itself comes from the
 * server (lib/project-readiness.ts); this only shows it, so a setting added there appears here.
 */
import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { SegMeter } from './SectionTitle';
import type { Project, ProjectReadiness, ReadinessItem } from '../types';

const stageName = (stage: string) => stage.charAt(0).toUpperCase() + stage.slice(1);
const label = 'font-mono text-[11px] uppercase tracking-[0.12em]';

function Row({ item, onGoStage }: { item: ReadinessItem; onGoStage?: (stage: string) => void }) {
  const blocks = `blocks ${stageName(item.blocks)}`;
  return (
    <li
      data-readiness-item={item.key}
      data-ready={item.ready ? 'true' : 'false'}
      className={`flex items-start gap-3 rounded-xl border px-3 py-2.5 ${item.ready ? 'border-white/[0.08] bg-white/[0.03]' : 'border-ember-500/45 bg-ember-500/[0.08]'}`}
    >
      {item.ready ? (
        <svg aria-label="Ready" role="img" viewBox="0 0 16 16" className="w-4 h-4 mt-0.5 shrink-0 text-emerald-400" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M3 8.5l3.2 3.2L13 4.8" />
        </svg>
      ) : (
        <span aria-label="Missing" role="img" className="w-4 h-4 mt-0.5 shrink-0 flex items-center justify-center">
          <span className="w-2 h-2 rounded-full border border-ember-500" />
        </span>
      )}
      <div className="min-w-0 flex-1">
        <div className={`${label} ${item.ready ? 'text-gray-300' : 'text-ember-500'}`}>{item.label}</div>
        {item.ready ? (
          <p className="text-[13px] text-gray-400 mt-0.5 break-words">{item.detail}</p>
        ) : (
          <>
            <p className="text-[13px] text-ember-500 mt-0.5 break-words">{item.hint}</p>
            <p className="text-[12px] text-gray-500 mt-0.5 break-words">{item.detail}</p>
          </>
        )}
      </div>
      {!item.ready && (onGoStage ? (
        <button type="button" data-blocks={item.blocks} onClick={() => onGoStage(item.blocks)} className={`${label} shrink-0 text-ember-500 hover:text-ember-300 transition-colors`}>
          {blocks}
        </button>
      ) : (
        <span data-blocks={item.blocks} className={`${label} shrink-0 text-ember-500`}>{blocks}</span>
      ))}
    </li>
  );
}

export function ProjectSetup({ project, version, onGoStage }: { project: Project; version?: number; onGoStage?: (stage: string) => void }) {
  const [data, setData] = useState<ProjectReadiness | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let current = true;
    api.getProjectReadiness(project.id)
      .then((r) => { if (current) { setData(r); setError(''); } })
      .catch((err: unknown) => { if (current) setError(err instanceof Error ? err.message : String(err)); });
    return () => { current = false; };
  }, [project.id, version]);

  // What is on screen belongs to the project on screen: another project's list is never shown under this one's name.
  const shown = data && data.projectId === project.id ? data : null;
  if (!shown) {
    return (
      <div data-project-setup className={`${label} ${error ? 'text-ember-500' : 'text-gray-500'}`}>
        {error ? `Setup could not be read: ${error}` : 'Reading setup'}
      </div>
    );
  }

  const countLine = `${shown.ready} of ${shown.total} ready`;
  return (
    <div data-project-setup className="space-y-3">
      <div>
        <div className="flex items-center justify-between gap-3 mb-2">
          <h3 className="text-[12px] text-gray-500 uppercase tracking-[0.12em]">Setup</h3>
          <span data-readiness-count className={`${label} ${shown.ready === shown.total ? 'text-emerald-400' : 'text-gray-300'}`}>{countLine}</span>
        </div>
        <SegMeter pct={shown.total ? (shown.ready / shown.total) * 100 : 0} cells={Math.max(shown.total, 1)} height={12} label={countLine} />
        {error && <p className="text-[12px] text-ember-500 mt-2">Could not be read again: {error}</p>}
      </div>
      <ul className="space-y-2">
        {shown.items.map((item) => <Row key={item.key} item={item} onGoStage={onGoStage} />)}
      </ul>
    </div>
  );
}
