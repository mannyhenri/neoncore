import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import type { Agent } from '../../../types';
import type { Scene3D } from '../world3d';

vi.mock('../../../components/CartridgeGrid', () => ({ CartridgeGrid: ({ agents }: { agents: Agent[] }) => <div data-testid="card">{agents.map((a) => a.id).join(',')}</div> }));
vi.mock('../../../hooks/useLiveWork', () => ({ useLiveWork: () => ({ confers: [], runs: [] }) }));
vi.mock('../../useCrewExtras', () => ({ useCrewExtras: () => ({ queue: { items: [], lanes: [] }, burn: new Map(), machines: [], projects: [], goals: [], ready: true }) }));
// What the browser can do is the one thing a test has to set: jsdom has no WebGL.
const env = vi.hoisted(() => ({ webgl: false, reduced: false }));
vi.mock('../world3d', async (orig) => ({ ...(await orig<typeof import('../world3d')>()), hasWebGL: () => env.webgl, prefersReducedMotion: () => env.reduced }));
// The renderer itself needs a GPU; here it reports the scene model it was handed, and can "lose" its context.
vi.mock('../View3D', () => ({
  default: ({ scene, onSelect, onLost }: { scene: Scene3D; onSelect: (k: string) => void; onLost: () => void }) => (
    <div data-testid="world-3d" data-nodes={scene.nodes.length} data-terrain={scene.terrain ?? ''}>
      {scene.crew.map((c) => <button key={c.key} data-crew-3d={c.key} data-clip={c.clip} data-model={c.model} onClick={() => onSelect(c.key)}>{c.name}</button>)}
      <button onClick={onLost}>lose the context</button>
    </div>
  ),
}));

import { WorldScene } from '../../WorldScene';
import { CREW_STATUSES } from '../../crew';
import { OUTPOST, STATION } from '../../sites';
import { ANIMATION_NAMES } from '../../anim';
import { VIEW3D_KEY, crewModel } from '../world3d';
import { CHARACTERS } from '../../sheets';

const iso = () => new Date().toISOString();
const agent = (over: Partial<Agent> & { id: string }): Agent => ({
  name: over.id, machine: 'm1', repoPath: `/r/${over.id}`, repoName: over.id, branch: 'main', currentTask: '', status: 'idle', trustMode: false, plansIncluded: false, mode: 'manual',
  agentType: 'claude', lastSeen: iso(), sessionId: `s-${over.id}`, lastMessage: '', pendingQuestion: '', recoveryStatus: '', interruptedAt: '', activeObjective: '', ...over,
} as Agent);
const noop = () => {};
const handlers = { onDecidePermission: noop, onSetMode: noop, onSendCommand: noop, onDelete: noop, onDismiss: noop, onRestore: noop, onDismissStuck: noop };
const agents = CREW_STATUSES.map((s) => agent({ id: `repo-${s}`, status: s, currentTask: `task for ${s}` }));
const scene = (plate = OUTPOST) => render(<WorldScene agents={agents} activitiesByAgent={{}} pendingPermissions={[]} stuckAlerts={[]} {...handlers} plate={plate} />);
const sprites = () => document.querySelector('[data-world-stage]');
const switchOf = () => document.querySelector('[data-view-switch]');

afterEach(() => { cleanup(); env.webgl = false; env.reduced = false; window.localStorage.removeItem(VIEW3D_KEY); });

describe('2D / 3D on the Agents scene', () => {
  it('without WebGL there is no switch and the sprites are drawn — even if 3D was chosen before', () => {
    window.localStorage.setItem(VIEW3D_KEY, '1');
    scene();
    expect(switchOf()).toBeNull();
    expect(sprites()).not.toBeNull();
    expect(screen.queryByTestId('world-3d')).toBeNull();
    expect(document.querySelectorAll('.world-member')).toHaveLength(CREW_STATUSES.length);
  });

  it('under reduced motion, and on a plate with no models, it stays on sprites', () => {
    env.webgl = true; env.reduced = true;
    window.localStorage.setItem(VIEW3D_KEY, '1');
    scene();
    expect(switchOf()).toBeNull();
    expect(sprites()).not.toBeNull();
    cleanup();
    env.reduced = false;
    scene(STATION);
    expect(switchOf()).toBeNull();
    expect(sprites()).not.toBeNull();
  });

  it('3D is opt-in: with WebGL the switch is there, and the scene opens on sprites', () => {
    env.webgl = true;
    scene();
    expect(switchOf()).not.toBeNull();
    expect(screen.getByRole('button', { name: '2D' }).getAttribute('aria-pressed')).toBe('true');
    expect(sprites()).not.toBeNull();
    expect(screen.queryByTestId('world-3d')).toBeNull();
  });

  it('turned on, EVERY crew member on the map is handed to the models with a clip they have, and the sprites are gone', async () => {
    env.webgl = true;
    scene();
    fireEvent.click(screen.getByRole('button', { name: '3D' }));
    const three = await screen.findByTestId('world-3d');
    expect(window.localStorage.getItem(VIEW3D_KEY)).toBe('1');
    expect(sprites()).toBeNull();
    expect(document.querySelectorAll('.world-member')).toHaveLength(0);
    expect(screen.queryByRole('group', { name: 'Zoom' })).toBeNull();
    expect(three.dataset.terrain).toBe('/world3d/terrain/terrain-outpost.glb');
    // Every structure that is always there (gates and shuttles come and go with the records).
    expect(Number(three.dataset.nodes)).toBeGreaterThanOrEqual(OUTPOST.structures.filter((st) => st.when !== 'in-service').length);
    const figures = [...document.querySelectorAll<HTMLElement>('[data-crew-3d]')];
    expect(figures.map((f) => f.getAttribute('data-crew-3d')).sort()).toEqual(agents.map((a) => `${a.machine}:${a.repoName}`).sort());
    for (const f of figures) {
      expect(ANIMATION_NAMES as readonly string[], f.textContent ?? '').toContain(f.dataset.clip);
      expect(CHARACTERS.map(crewModel), f.textContent ?? '').toContain(f.dataset.model);
    }
  });

  it('a figure picked in 3D opens the same cartridge card, and picking it again closes it', async () => {
    env.webgl = true;
    window.localStorage.setItem(VIEW3D_KEY, '1');
    scene();
    const first = (await screen.findByTestId('world-3d')).querySelector<HTMLElement>('[data-crew-3d]')!;
    fireEvent.click(first);
    expect(screen.getByTestId('card').textContent).toBe(first.textContent);
    fireEvent.click(first);
    expect(screen.queryByTestId('card')).toBeNull();
  });

  it('a lost GPU context goes back to sprites and says so; 2D and back to 3D tries again', async () => {
    env.webgl = true;
    window.localStorage.setItem(VIEW3D_KEY, '1');
    scene();
    await screen.findByTestId('world-3d');
    fireEvent.click(screen.getByText('lose the context'));
    await waitFor(() => expect(sprites()).not.toBeNull());
    expect(screen.queryByTestId('world-3d')).toBeNull();
    expect(screen.getByRole('status').textContent).toMatch(/could not be drawn/);
    fireEvent.click(screen.getByRole('button', { name: '3D' }));
    expect(await screen.findByTestId('world-3d')).toBeTruthy();
  });
});
