/**
 * CONNECT A JIRA BOARD — one link, nothing else.
 *
 * Paste the board's address and NeonCore makes the source: the site and projects from the link and
 * Jira, each project's repository from NeonCore's own projects, the cartridge from who is open
 * there (server/src/lib/triage/connect.ts). There is no login field: the server reads the
 * variables JIRA_EMAIL and JIRA_API_TOKEN where it runs.
 */
import { useState } from 'react';
import { BTN_GHOST, BTN_PRIMARY, CARD, INPUT } from './ui';

export function ConnectBoard({ onConnect, onCancel }: {
  /** Rejects with the reason when the link cannot be used. */
  onConnect: (url: string) => Promise<void>;
  onCancel?: () => void;
}) {
  const [link, setLink] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const connect = async () => {
    const url = link.trim();
    if (!url || busy) return;
    setBusy(true); setError('');
    try { await onConnect(url); } catch (e) { setError((e as Error).message); setBusy(false); }
  };

  return (
    <div data-triage-connect className={`${CARD} space-y-2`}>
      <div className="text-[14px] font-semibold text-gray-100">Paste a Jira board link</div>
      <div className="flex gap-2">
        <input className={`${INPUT} flex-1`} value={link} aria-label="Jira board link"
          placeholder="https://your-team.atlassian.net/jira/software/projects/DEMO/boards/1"
          onChange={(e) => setLink(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') void connect(); }} />
        <button className={BTN_PRIMARY} disabled={busy || !link.trim()} onClick={() => void connect()}>{busy ? 'Connecting…' : 'Connect'}</button>
        {onCancel && <button className={BTN_GHOST} onClick={onCancel}>Cancel</button>}
      </div>
      <div className="text-[12px] text-gray-500">
        Open the board in Jira and copy its address. NeonCore reads its projects, finds the repository each one's code lives in, and starts watching for bugs. The agent proposes and people approve — a fix is merged only when you approve it, and nothing is deployed.
      </div>
      {error && <div data-triage-connect-error role="alert" className="text-[13px] text-amber-200">{error}</div>}
    </div>
  );
}
