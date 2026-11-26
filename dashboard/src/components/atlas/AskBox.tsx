/**
 * Ask about this map (docs/codeatlas-meaning/plan.md T11). Enter sends the question; a dedicated
 * read-only cartridge answers, and the server keeps only citations that are files or symbols of the
 * map. Shown here: the LATEST answer only — its text and its citations in order (each one selects its
 * star), or "Not enough evidence" with no answer text when nothing it cited is in the map. Answer and
 * citations come from a cartridge: rendered as React text only.
 */
import { useEffect, useRef, useState } from 'react';
import type { AtlasAsk } from '@neoncore/client';
import { api } from '../../lib/api';

const POLL_MS = 1500;

export function AskBox({ mapId, onAnswer, onCite }: { mapId: string; onAnswer: (a: AtlasAsk) => void; onCite: (id: string) => void }) {
  const [question, setQuestion] = useState('');
  const [ask, setAsk] = useState<AtlasAsk | null>(null);
  const [error, setError] = useState<string | null>(null);
  const seq = useRef(0);
  const poll = useRef<ReturnType<typeof setTimeout> | null>(null);
  const stop = () => { if (poll.current) clearTimeout(poll.current); poll.current = null; };
  useEffect(() => () => { seq.current++; stop(); }, []);
  useEffect(() => { seq.current++; stop(); setAsk(null); setError(null); }, [mapId]);

  const settle = (n: number, a: AtlasAsk) => {
    if (n !== seq.current) return;
    setAsk(a);
    if (a.status === 'pending') { poll.current = setTimeout(() => follow(n, a.id), POLL_MS); return; }
    onAnswer(a);
  };
  const follow = (n: number, id: string) => {
    api.getAtlasAsk(mapId, id).then((a) => settle(n, a), (e) => { if (n === seq.current) setError(e instanceof Error ? e.message : String(e)); });
  };
  const send = () => {
    const q = question.trim();
    if (!q) return;
    const n = ++seq.current;
    stop();
    setError(null);
    setAsk({ id: '', mapId, question: q, status: 'pending', evidence: null, text: null, citations: [], dropped: [], summariesMissing: false });
    api.askAtlas(mapId, q).then((a) => settle(n, a), (e) => { if (n === seq.current) { setAsk(null); setError(e instanceof Error ? e.message : String(e)); } });
  };

  return (
    <div className="space-y-2">
      <input
        type="text"
        aria-label="Ask about this map"
        placeholder="Ask about this code… (Enter)"
        className="glass-input w-full rounded-[10px] bg-gl-code border border-white/[0.1] px-3 h-9 text-[13px] text-gray-100 placeholder:text-gray-500"
        value={question}
        onChange={(e) => setQuestion(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); send(); } }}
      />
      {error && <p className="text-[13px] text-red-300">{error}</p>}
      {ask && (
        <div data-testid="atlas-ask-answer" className="space-y-2 text-[13px] text-gray-200">
          {ask.status === 'pending' && <p className="text-gray-400">Asking a read-only cartridge…</p>}
          {ask.status === 'failed' && <p className="text-gray-400">This question could not be answered{ask.error ? `: ${ask.error}` : '.'}</p>}
          {ask.status === 'answered' && ask.evidence === 'insufficient' && (
            <p className="text-amber-200">
              Not enough evidence in this map to answer.{ask.dropped.length ? ` ${ask.dropped.length} citation${ask.dropped.length === 1 ? ' was' : 's were'} not in the map.` : ''}
            </p>
          )}
          {ask.status === 'answered' && ask.evidence === 'cited' && (
            <>
              <p className="whitespace-pre-wrap break-words">{ask.text}</p>
              <div>
                <div className="text-[11px] uppercase tracking-wide text-gray-500 mb-1">Cited</div>
                <ul className="space-y-0.5">
                  {ask.citations.map((c) => (
                    <li key={c}>
                      <button type="button" data-citation={c} onClick={() => onCite(c)} className="text-left font-mono text-neon-300 hover:text-neon-100 break-all">{c}</button>
                    </li>
                  ))}
                </ul>
              </div>
            </>
          )}
          {ask.status === 'answered' && ask.summariesMissing && <p className="text-[12px] text-gray-500">No summaries yet: answered from the code alone.</p>}
        </div>
      )}
    </div>
  );
}
