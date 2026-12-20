import { SidenavFilterStore, normalizeSidenavFilters } from './sidenav-filter-store';

describe('SidenavFilterStore (#1029)', () => {
  const KEY = 'locklane.sidenavFilters';
  beforeEach(() => localStorage.removeItem(KEY));
  afterEach(() => localStorage.removeItem(KEY));

  it('starts with no narrowing and hide-shipped on', () => {
    expect(new SidenavFilterStore().get()).toEqual({
      filterText: '',
      hideShipped: true,
      filterAuthors: [],
      filterLabels: [],
      hideLabels: [],
    });
  });

  it('update changes only the fields given', () => {
    const store = new SidenavFilterStore();
    store.update({ filterText: 'bug' });
    store.update({ filterAuthors: ['octo'] });

    expect(store.get()).toEqual(jasmine.objectContaining({ filterText: 'bug', hideShipped: true, filterAuthors: ['octo'] }));
  });

  it('persists across a new instance (simulating a reload)', () => {
    new SidenavFilterStore().update({
      filterText: 'x',
      hideShipped: false,
      filterAuthors: ['a'],
      filterLabels: ['l'],
      hideLabels: ['h'],
    });

    expect(new SidenavFilterStore().get()).toEqual({
      filterText: 'x',
      hideShipped: false,
      filterAuthors: ['a'],
      filterLabels: ['l'],
      hideLabels: ['h'],
    });
  });

  it('get returns a copy the caller cannot mutate the store through', () => {
    const store = new SidenavFilterStore();
    store.get().filterText = 'changed';
    expect(store.get().filterText).toBe('');
  });

  it('falls back to defaults when storage holds garbage', () => {
    localStorage.setItem(KEY, '{not json');
    expect(new SidenavFilterStore().get().hideShipped).toBeTrue();
  });

  it('normalizes field by field, dropping malformed values', () => {
    expect(normalizeSidenavFilters({ filterText: 3, hideShipped: false, filterAuthors: ['a', 1, 'a'], hideLabels: 'x' })).toEqual({
      filterText: '',
      hideShipped: false,
      filterAuthors: ['a'],
      filterLabels: [],
      hideLabels: [],
    });
    expect(normalizeSidenavFilters(null).filterAuthors).toEqual([]);
  });
});
