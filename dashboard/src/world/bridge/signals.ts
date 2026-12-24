/**
 * WHAT A PAGE TELLS THE ROOM AROUND IT. A page knows what is going on in it (its runs, its issues, its
 * lines); the figure beside it and the room behind it are drawn by App. A page says it with useTell, the
 * room reads it with useSignal. When the page closes, what it said is gone.
 */
import { useEffect, useSyncExternalStore } from 'react';

export type SignalName = 'logs' | 'qa' | 'triage' | 'stage';
const said = new Map<SignalName, string>();
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((l) => l());
const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };

export function useTell(name: SignalName, value: string): void {
  useEffect(() => {
    said.set(name, value); changed();
    return () => { said.delete(name); changed(); };
  }, [name, value]);
}
export function useSignal(name: SignalName): string | null {
  return useSyncExternalStore(subscribe, () => said.get(name) ?? null, () => null);
}
