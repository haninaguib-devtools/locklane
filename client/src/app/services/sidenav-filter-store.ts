import { Injectable } from '@angular/core';

const STORAGE_KEY = 'locklane.sidenavFilters';

/**
 * The sidenav's tree filters (#1029): the text box, "hide shipped", the author picker
 * (#930/#947) and the label picker's Show and Hide columns (#947/#999). One set is kept
 * for the "all projects" view (this store) and one on each workspace's own record
 * (`Workspace` extends this, #938), so switching views swaps the whole set in.
 */
export interface SidenavFilters {
  filterText: string;
  hideShipped: boolean;
  filterAuthors: string[];
  filterLabels: string[];
  hideLabels: string[];
}

/** What a view with nothing saved starts with: no narrowing, shipped work hidden. */
export function defaultSidenavFilters(): SidenavFilters {
  return { filterText: '', hideShipped: true, filterAuthors: [], filterLabels: [], hideLabels: [] };
}

/**
 * Reads a stored filter set field by field, so a record written before a field existed
 * (a workspace from before #1029 has no author/label lists) or a hand-damaged one still
 * loads, each missing or malformed field falling back to its default.
 */
export function normalizeSidenavFilters(raw: unknown): SidenavFilters {
  const c = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  return {
    filterText: typeof c['filterText'] === 'string' ? c['filterText'] : '',
    hideShipped: typeof c['hideShipped'] === 'boolean' ? c['hideShipped'] : true,
    filterAuthors: strings(c['filterAuthors']),
    filterLabels: strings(c['filterLabels']),
    hideLabels: strings(c['hideLabels']),
  };
}

/**
 * The "all projects" view's filters (#1029), persisted in localStorage the same way
 * workspaces (`workspace-store.ts`), pins and initiative folds are -- client-only,
 * never synced to the engine. A workspace's own filters live on its record instead.
 */
@Injectable({ providedIn: 'root' })
export class SidenavFilterStore {
  private filters: SidenavFilters = load();

  get(): SidenavFilters {
    return { ...this.filters };
  }

  update(changes: Partial<SidenavFilters>): void {
    this.filters = { ...this.filters, ...changes };
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(this.filters));
    } catch {
      // Storage unavailable (private browsing, quota) -- the filters still apply for
      // this session, they just won't survive a reload.
    }
  }
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? [...new Set(value.filter((v): v is string => typeof v === 'string'))] : [];
}

function load(): SidenavFilters {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? normalizeSidenavFilters(JSON.parse(raw)) : defaultSidenavFilters();
  } catch {
    return defaultSidenavFilters();
  }
}
