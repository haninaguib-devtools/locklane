import { Injectable } from '@angular/core';

const STORAGE_KEY = 'locklane.lastWorkspace';

/**
 * The workspace this browser last had active (#1029), or null for "all projects".
 * The active workspace itself still lives in the URL's `ws=<id>` (#934/#935); this only
 * remembers it so a launch on a URL with no `ws` -- reopening the PWA, which starts on
 * its bare start URL -- can put it back. Client-only localStorage, like the other stores.
 */
@Injectable({ providedIn: 'root' })
export class LastWorkspaceStore {
  get(): string | null {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      return raw ? raw : null;
    } catch {
      return null;
    }
  }

  set(id: string | null): void {
    try {
      if (id === null) {
        localStorage.removeItem(STORAGE_KEY);
      } else {
        localStorage.setItem(STORAGE_KEY, id);
      }
    } catch {
      // Storage unavailable -- a reopen just starts on "all projects", as before #1029.
    }
  }
}
