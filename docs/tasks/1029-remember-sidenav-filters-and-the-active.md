# 1029 — Remember sidenav filters and the active workspace across restarts
Issue: #1029

## Asked
Make the sidenav's filter selections survive closing and reopening Locklane. Today the author picker, the label picker's Show column (`filterLabels`) and its Hide column (`hideLabels`) are plain component state in `SidenavComponent` and are never persisted; the text filter and "hide shipped" are persisted only onto the active workspace (#938) and reset to defaults (empty text, hide-shipped on) on every load when no workspace is active; and the active workspace itself lives only in the URL's `ws=<id>` query param (#934/#935), so a fresh launch always opens on "all projects" and even a workspace's saved filters appear forgotten. After this task, all five filters — text, hide-shipped, authors, shown labels, hidden labels — are persisted in localStorage (client-only, the same way `WorkspaceStore`, `PinStore` and `CollapseStore` already persist), with one independent set for the "all projects" view and one per workspace (stored on the `Workspace` record, extending its existing `filterText`/`hideShipped` with the three list filters; a workspace record saved before this change, missing those fields, loads with empty lists). Switching workspaces swaps in that view's saved set, as #938 already does for text and hide-shipped. The last active workspace (or "all projects", if that was the last choice) is also remembered in localStorage and restored when the app starts on a URL that carries no `ws` param; a URL that does carry `ws` always wins, a focused window (`focus=1`, #286) is not redirected into a workspace it was not opened with, and a remembered id that no longer names a stored workspace (deleted) falls back to "all projects".

## Done when
- With no workspace active: set a text filter, untick hide-shipped, pick an author, tick a label in Show and one in Hide, reload the page — all five are still in effect and shown in the pickers.
- The same with a workspace active, and the two views keep independent values: changing a filter in one does not change the other.
- Select a workspace, reload the page with the bare app URL (no `ws`) — that workspace is active again with its filters; select "all projects", reload — "all projects" is active.
- A URL carrying `ws=<id>` opens that workspace regardless of what is remembered; a `focus=1` window is not switched into the remembered workspace; a remembered workspace that was deleted falls back to "all projects".
- A `locklane.workspaces` entry written before this change (no author/label fields) still loads, with empty author/label filters.
- Unit specs cover the persistence of each filter in both views, the workspace restore and its three exceptions, and the old-record migration; `scripts/check.sh` passes.

## Explicitly not
- No syncing of filters or the active workspace to the engine or across browsers/devices — localStorage only (#934's Non-goals stand).
- The label picker's find-as-you-type box (`labelSearch`) and which picker is open stay unpersisted: they narrow the picker, not the tree.
- No change to how the filters themselves match (`tree-filter.ts`) or to the existing localStorage key names' meaning.

## Decisions made along the way
- The "all projects" view's filters live in a new `SidenavFilterStore` (`locklane.sidenavFilters`); each workspace's own set stays on its `Workspace` record, which now extends the shared `SidenavFilters` shape (author/label lists added; pre-#1029 records load them empty via `normalizeSidenavFilters`).
- The last active workspace is a separate `LastWorkspaceStore` (`locklane.lastWorkspace`). `AppComponent` looks at this window's first navigation: with no `ws` and no `focus=1`, it navigates (`replaceUrl`) to the remembered workspace if it still exists; every later navigation records the active one (an unknown id records "all projects"). Focused windows neither restore nor record. If the router has already navigated when `AppComponent` is constructed, that navigation is examined immediately, so a user's first click is never mistaken for the launch.
- The sidenav's existing workspace effect now swaps in all five filters; the pickers' toggles write through `saveFilters`, which targets the workspace or, with none active, the "all projects" store.
- The #938 sidenav spec's "back to all projects … nothing saved" step now asserts the change is saved to the "all projects" set: that behaviour is what this issue changes.

## Deviations / notes
- `CHANGELOG.md` is listed in Scope but left untouched: release notes are generated from squash commits at release time (`/l-release`), and recent tasks do not edit it.
- `workspace-picker.component.ts` and `current-project.service.ts` (in Scope) needed no change: recording off router navigation in `AppComponent` covers every switch the picker makes.

## Agents
- work: claude-code / claude-opus-5-5
