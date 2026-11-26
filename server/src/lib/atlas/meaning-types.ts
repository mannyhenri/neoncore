/**
 * The meaning layer's shapes as the server speaks them (the wire contract is the header of
 * acceptance/codeatlas-meaning/helpers.ts). The store itself is packages/codeatlas meaning-store.ts.
 */
export type Level = 'function' | 'file' | 'folder' | 'repository';
export interface Item { level: Level; id: string }
export interface SummaryText { purpose: string; inputsOutputs: string; sideEffects: string; surprises: string }
export const REPOSITORY_ID = '.';
export const itemKey = (i: Item) => `${i.level} ${i.id}`;
export const parentOf = (p: string) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : REPOSITORY_ID);
