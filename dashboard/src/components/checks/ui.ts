/** The few classes the project's checks screens share — the hub's own (ProjectHub.tsx), Night Glass. */
export const card = 'rounded-[14px] border border-white/[0.1] bg-white/[0.02] p-4 space-y-3';
export const heading = 'text-[14px] font-semibold text-gray-100';
export const hint = 'text-[12px] text-gray-400 leading-relaxed';
export const label = 'block text-[12px] font-medium text-gray-300 mb-1';
export const field = 'w-full glass-input rounded-[10px] px-3 py-2 text-[13px] text-gray-200 placeholder-gray-500 focus:outline-none disabled:opacity-50';
export const mono = `${field} font-mono text-[12px]`;
export const primaryBtn = 'inline-flex items-center justify-center whitespace-nowrap h-9 px-4 btn-primary rounded-[10px] text-[13px] font-semibold transition-colors disabled:opacity-40 disabled:cursor-not-allowed';
export const quietBtn = 'inline-flex items-center justify-center whitespace-nowrap h-9 px-3 btn-ghost rounded-[10px] text-[13px] font-semibold transition-colors disabled:opacity-40 disabled:cursor-not-allowed';
export const linkBtn = 'text-[12px] text-neon-400 hover:text-neon-300 disabled:opacity-40';
export const errorText = 'text-[13px] text-red-300';
export const okText = 'text-[13px] text-emerald-300';
export const chip = 'inline-flex items-center h-6 px-2 rounded-full border text-[11px] font-semibold whitespace-nowrap';
export const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));
