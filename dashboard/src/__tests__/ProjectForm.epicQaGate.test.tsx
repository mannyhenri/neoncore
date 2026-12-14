import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../lib/api', () => ({ api: { getAgents: vi.fn().mockResolvedValue([]) } }));
import { ProjectForm } from '../components/ProjectParts';

/** REQUESTED: 'Add the "next epic waits for QA" switch to project settings. It exists in the database, but nothing can turn it on.' */
describe('the "next epic waits for QA" switch', () => {
  const box = () => screen.getByRole('checkbox', { name: /next epic waits/i }) as HTMLInputElement;

  it('is off for a new project, and saving sends what it is set to', () => {
    const onSave = vi.fn();
    render(<ProjectForm onSave={onSave} onCancel={vi.fn()} />);
    expect(box().checked).toBe(false);
    fireEvent.change(screen.getByPlaceholderText("e.g. Customer portal"), { target: { value: 'Beam' } });
    fireEvent.click(box());
    fireEvent.click(screen.getByRole('button', { name: 'Create project' }));
    expect(onSave.mock.calls[0][0].epicQaGate).toBe(true);
  });

  it('shows a project\'s setting, and can turn it off', () => {
    const onSave = vi.fn();
    render(<ProjectForm initial={{ id: 'p1', name: 'Beam', epicQaGate: true }} onSave={onSave} onCancel={vi.fn()} />);
    expect(box().checked).toBe(true);
    fireEvent.click(box());
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(onSave.mock.calls[0][0].epicQaGate).toBe(false);
  });
});
