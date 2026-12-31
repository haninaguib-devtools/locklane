# 1035 — Stop showing issues that were deleted on GitHub
Issue: #1035

## Asked
An issue deleted on GitHub kept showing in Locklane, and refreshing did not remove it. When
GitHub says an issue no longer exists (`410` deleted, or `404`), drop it from the lists on the
next refresh, without a restart. A deleted initiative parent goes with its place in the hierarchy;
its living children show without a parent. An issue that has a work area or a running session is
not silently dropped: it shows as deleted, and the work area and session are left alone. A
transferred issue (GitHub redirects it) is not treated as deleted.

## Done when

- Deleting an issue on GitHub removes it from Locklane after a refresh, shown with a test that answers `410` for a known issue.
- The same for a deleted initiative parent with living children.
- An issue with a work area shows as deleted instead of vanishing.

## Explicitly not
none

## Decisions made along the way
- What the issue left unknown, answered from the code: Locklane keeps issues only in memory
  (`GhIssueCache`), never in its database. Every refresh but the daily full one (#995) asks GitHub
  only for issues *updated since* the last fetch, and a deletion updates nothing, so a deleted
  issue stayed until the daily full fetch or a restart. Both of those did clear it. A work area or
  session never kept it visible. The hierarchy was already right once the parent left the list.
- Detection is a count, not a per-issue poll: `GhClient.totals()` is one small GraphQL request for
  the repo's issue and PR counts. An incremental fetch only adds and replaces, so a cache holding
  more than GitHub counts holds something gone, and everything is fetched again in full, at once.
  The sidenav's refresh button (`tree?fresh=true`, now `GhIssueCache.refreshOnRequest()`) compares
  every time; the scheduled poll compares once per
  `locklane.github.issue-poll.deletion-check-interval-ms` (5 min by default), to keep #991's
  saving. This lifts #995's "Explicitly not: detecting deleted or transferred issues between daily
  full fetches".
- `410`/`404` is asked per issue (`GhClient.issuePresence`, `gh api -i repos/{owner}/{repo}/issues/<n>`)
  only for an issue that is missing from the list *and* still held — a work area git has
  registered, or a recorded session (`HeldIssues`, implemented by `persistence.HeldIssueNumbers`).
  GONE → the issue stays in the tree as a standalone node in state `DELETED`, under its last-seen
  title, and its page (`GET /issues/{n}`) answers in that state. A transferred issue ends in a 200
  after gh follows the redirect → not deleted; it leaves the list as it always did at a full fetch.
  A GitHub that cannot be asked is never read as "deleted". Asked once per issue, then remembered.
- `GhIssueCache.issue(n)` and `issues()` never return a deleted issue, so nothing else treats one
  as a live issue: no new work area can be started for it, and the cleanup sweep still refuses to
  remove its work area ("could not be found"), exactly as before.
- The last-seen title lives in memory only. After a restart a held, deleted issue is still found
  (the held number is missing from the list, GitHub answers 410) and shows as "Deleted issue".
- If GitHub's count ever stays different from its own listing, the gap seen right after a full
  fetch is remembered and the same gap again does not trigger another full fetch.
- Client: the sidenav's state tag already prints the state, so it reads `deleted`; the hide-shipped
  filter only hides `CLOSED`, so it stays visible. The issue header adds one line saying the issue
  was deleted on GitHub and that its work area is left as it is.

## Deviations / notes
- Done-when 1 says "shown with a test that answers `410` for a known issue". Removal from the list
  is driven by the count and the full listing, not by the `410`; the `410` is what marks a *held*
  issue as deleted rather than transferred. Both are tested: `DeletedIssueTest` (list, hierarchy,
  held, transferred, restart, GitHub unreachable) and `CliGhClientTest` (`410`, `404`, a followed
  redirect, a failure).
- #995's test `aFreshTreeOnAWarmCacheWithNothingChangedMakesOnlyTheConditionalProbe` is renamed and
  now expects the probe plus one count: the refresh button costs two small requests, not one.
- `GhIssueCacheIncrementalTest.FakeRepo` lost `final` and gained `totals()`/`issuePresence()` so the
  new tests reuse it; `WorktreeCleanupSweeper.allIssueWorktrees()` had its per-project body
  extracted to `issueWorktreesOf(project)`, no behaviour change.
- Not done, proposed as a follow-up: the project page's manual "remove worktree" shares the sweep's
  guard and so refuses a deleted issue's work area ("issue could not be found"). The owner can
  still remove it with git by hand; letting the button do it touches the ADR-102 guard.
- Not verified against live GitHub: that deleting an issue leaves the change probe's ETag alone
  (assumed; the count check does not depend on it either way), and gh's exact output for a `410`.
- Scope widened by the human during the work (2026-12-31, "Fix them in 1035!"): the 16 engine tests
  that failed on macOS — and had been written off as environment-only since #991 — are fixed here.
  Two were real defects, fixed in the engine:
  - `PtySession.close()`: a session closed within a moment of being opened left its shell
    (`zsh -i`) running for good; `destroy()` alone was missed while the shell was still starting.
    A process still alive 2 s after close is now killed, off the caller's thread.
    (`SessionRegistryReattachTest.closeStopsTheSessionAndForgetsItsRecord`.)
  - `SessionRegistry.hasLiveSessionIn`: compared paths as written, so a live session went unseen
    when its directory was reached through a symlink (git reports the real path) and its worktree
    looked free to remove. It now compares real paths. (`WorktreeCleanupSweeperTest` x3,
    `WorktreeCreationServiceTest` x1, `ProjectWorktreesServiceTest` x2.)
  The rest were tests reading the host instead of what they set up, fixed in the tests with their
  assertions kept: `ProjectCheckoutServiceTest` x3 and `ProjectAgentSessionWebSocketIntegrationTest`
  x1 (a host `GH_TOKEN` / `GIT_CONFIG_*` credential helper; now `git config --local`, and "no token
  injected" means the host's own value), `ProjectWorktreesServiceTest` x2 (expected the symlinked
  temp path), `ProcessTreesTest` (`/bin/true` → `true`), `BellHookCommandDetachedShapeTest` x2
  (`setsid` program → the same `setsid(2)` through perl where the program is absent). No test was
  skipped or loosened.

## Agents
- work: claude-code / claude-fable-5-2
