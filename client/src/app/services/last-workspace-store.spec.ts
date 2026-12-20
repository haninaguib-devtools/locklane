import { LastWorkspaceStore } from './last-workspace-store';

describe('LastWorkspaceStore (#1029)', () => {
  const KEY = 'locklane.lastWorkspace';
  beforeEach(() => localStorage.removeItem(KEY));
  afterEach(() => localStorage.removeItem(KEY));

  it('remembers nothing at first', () => {
    expect(new LastWorkspaceStore().get()).toBeNull();
  });

  it('remembers an id across instances, and null clears it', () => {
    new LastWorkspaceStore().set('ws-1');
    expect(new LastWorkspaceStore().get()).toBe('ws-1');

    new LastWorkspaceStore().set(null);
    expect(new LastWorkspaceStore().get()).toBeNull();
    expect(localStorage.getItem(KEY)).toBeNull();
  });
});
