// @vitest-environment jsdom
/** The Dev Console shows what it is doing while data arrives (canvas: LoadDashboard). */
import { describe, expect, it } from 'vitest';
import { loadingState, emptyState } from '../devflow/dashboard/ui/views.js';

describe('dashboard loading and idle states', () => {
  it('shows milestones while starting, with the first step in progress', () => {
    const el = loadingState(false);
    expect(el.textContent).toContain('Starting up');
    expect(el.textContent).toContain('step 1 of 5');
    const states = [...el.querySelectorAll('.load-step')].map((e) => e.getAttribute('data-state'));
    expect(states).toEqual(['now', 'todo', 'todo', 'todo', 'todo']);
  });

  it('marks the failed step and says what still works when offline', () => {
    const el = loadingState(true);
    expect(el.textContent).toContain('Offline');
    expect([...el.querySelectorAll('.load-step')][0].getAttribute('data-state')).toBe('failed');
    expect(el.textContent).toContain('Showing the last snapshot');
  });

  it('idle state says it is ready and how to start', () => {
    const t = emptyState(null).textContent;
    expect(t).toContain('Ready · no active task');
    expect(t).toContain('Start one from the chat');
  });
});
