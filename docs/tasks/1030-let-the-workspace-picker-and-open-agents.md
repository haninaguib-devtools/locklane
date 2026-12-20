# 1030 — Let the workspace picker and open-agents dialog close on Esc and outside click
Issue: #1030

## Asked
The header's workspace picker ("Workspaces — Choose which projects this window shows") can't be closed with Esc or by clicking outside it. The open-agents dialog next to it is built the same way and has the same fault. Both popups should close on Esc and on any click outside them, in a browser tab and in the installed app window.

A headless Chrome run against v0.2.53 traced it to two causes:

1. **Focus never moves into the popup.** `toggle()` focuses the listbox through `queueMicrotask(() => this.resultsRef?.nativeElement.focus())`. Under zone.js that microtask runs before change detection draws the `@if (open())` block, so `resultsRef` is still undefined and focus stays on the trigger button (in the run, `document.activeElement` was `.trigger` right after opening). Esc is handled only by the listbox's own `(keydown)`, so Esc does nothing. Focus also leaves the listbox whenever the user clicks a part of the popup that can't take focus, such as the header or the `esc` keycap, and from then on Esc does nothing either.
2. **Header clicks drag the window in the installed app.** With Window Controls Overlay active, `.wco-active .topbar` is `-webkit-app-region: drag` and the scrim is not `no-drag`. A click on the header area while a popup is open drags the window instead of reaching the scrim's `(click)="close()"`.

The fix: focus the listbox only after it has been drawn (for example with `afterNextRender`, not `queueMicrotask`). Close on Escape while open even when focus is no longer in the listbox, for example with a document-level listener that acts only while open. Mark the popup scrim `no-drag` under `.wco-active`. Apply all three to `workspace-picker` and `agent-session-indicator`.

## Done when
- Right after the trigger is clicked, focus is inside the popup's listbox, for both popups. A unit spec opens the popup, lets microtasks drain before change detection runs (the real ordering), and asserts `document.activeElement` is the listbox.
- Esc closes each popup even after a click on its non-focusable header, with a unit spec for each.
- Clicking the scrim closes each popup. Existing behaviour, still covered.
- `client/src/styles.css` sets `-webkit-app-region: no-drag` on the popup scrims under `.wco-active`.
- `scripts/check.sh` passes.

## Explicitly not
- Other dialogs that already close on a document-level Escape (settings, confirm, about, add-project). They are unchanged.
- Restyling either popup.

## Decisions made along the way
- Focus moves with `afterNextRender(..., { injector })` instead of `queueMicrotask`, so it lands after the render that draws the `@if (open())` block. Returning focus to the trigger on close keeps `queueMicrotask`: the trigger is always in the DOM.
- Escape is also handled by a `document:keydown.escape` host listener that does nothing while the popup is closed, so it never takes Escape from the terminal or another dialog. The listbox's own `(keydown)` Escape case stays: it closes first, and the document listener then sees the popup closed and does nothing.
- `.scrim` joins the existing `.wco-active` no-drag list in `styles.css`, not a separate rule. While a scrim covers the viewport, the whole window, the header included, is no-drag, so a header click closes the popup. Only these two popups use `.scrim`. The other dialogs use `.backdrop` and are outside this task.
- Verification: with the old `toggle()`/Escape code restored temporarily, the new focus and Escape specs fail (2 FAILED in workspace-picker). With the fix they pass. A scrim-click spec is added to each component. Neither had one before.

## Deviations / notes
- none

## Agents
- work: claude-code / claude-opus-5-5
