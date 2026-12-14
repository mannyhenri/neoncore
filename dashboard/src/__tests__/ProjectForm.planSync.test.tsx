import { act, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

const syncProjectPlan = vi.fn();
vi.mock('../lib/api', () => ({ api: { getAgents: vi.fn().mockResolvedValue([]), syncProjectPlan: (...a: unknown[]) => syncProjectPlan(...a) } }));
import { ProjectForm } from '../components/ProjectParts';

/** REQUESTED: "all the artifacts and planning … needs to be commit-able … continue in another computer from pulling the latest commits." */
describe('the plan, kept in the repo', () => {
  const box = () => screen.getByRole('checkbox', { name: /keep the plan in the repo/i }) as HTMLInputElement;

  it('is on for a new project, and saving sends what it is set to', () => {
    const onSave = vi.fn();
    render(<ProjectForm onSave={onSave} onCancel={vi.fn()} />);
    expect(box().checked).toBe(true);
    fireEvent.change(screen.getByPlaceholderText('e.g. Customer portal'), { target: { value: 'Beam' } });
    fireEvent.click(box());
    fireEvent.click(screen.getByRole('button', { name: 'Create project' }));
    expect(onSave.mock.calls[0][0].planSync).toBe(false);
  });

  it('a project says where and when it last synced, and what went wrong', () => {
    render(<ProjectForm initial={{ id: 'p1', name: 'Beam', planSync: { enabled: true, dir: 'neoncore', syncedAt: new Date().toISOString(), error: 'neoncore/features/x.json could not be read (a merge conflict?)' } }} onSave={vi.fn()} onCancel={vi.fn()} />);
    expect(box().checked).toBe(true);
    expect(screen.getByText('neoncore/', { selector: 'code' })).toBeTruthy();
    expect(screen.getByText(/Synced/)).toBeTruthy();
    expect(screen.getByText(/could not be read/)).toBeTruthy();
  });

  it('Sync now syncs, and says what it did', async () => {
    syncProjectPlan.mockResolvedValue({ written: ['neoncore/project.json'], loaded: ['feature:g1', 'epic:e1'], removed: [], conflicts: ['feature "Add": name changed on both sides — kept the newer edit (this computer)'], errors: [], at: new Date().toISOString() });
    render(<ProjectForm initial={{ id: 'p1', name: 'Beam', planSync: { enabled: true, dir: 'neoncore', syncedAt: '', error: '' } }} onSave={vi.fn()} onCancel={vi.fn()} />);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Sync now' })); });
    expect(syncProjectPlan).toHaveBeenCalledWith('p1');
    expect(screen.getByText(/1 written, 2 loaded/)).toBeTruthy();
    expect(screen.getByText(/changed on both sides/)).toBeTruthy();
  });
});
