// Mirrors dev.locklane.engine.github.GhIssue. `state` is GitHub's own OPEN/CLOSED, or
// DELETED (#1035) for an issue deleted on GitHub that still has a work area or a
// running agent or shell here -- TreeNode.state below carries the same three.
export interface GhIssue {
  number: number;
  title: string;
  state: string;
  labels: string[];
  body: string;
  createdAt: string;
  updatedAt: string;
}

// Mirrors dev.locklane.engine.github.GhLabel (#962): one label defined in the repo,
// not just labels currently on some loaded issue -- what the sidenav's per-row
// label-assign popup lists (#963), distinct from TreeNode.labels below.
export interface GhLabel {
  name: string;
  color: string;
}

// Mirrors dev.locklane.engine.github.FlowStep.
export interface FlowStep {
  name: string;
  done: boolean;
}

// Mirrors dev.locklane.engine.github.CheckRun: one CI check, its outcome, and the
// link to its run (#397). `url` is null when the rollup carried no link.
export interface CheckRun {
  name: string;
  state: 'passing' | 'failing' | 'pending';
  url: string | null;
}

// Mirrors dev.locklane.engine.github.ChecksSummary.
export interface ChecksSummary {
  passing: number;
  failing: number;
  pending: number;
  runs: CheckRun[];
}

// Mirrors dev.locklane.engine.github.IssueDetail.
export interface IssueDetail {
  number: number;
  recordPath: string | null;
  checks: ChecksSummary;
  branch: string | null;
  prNumber: number | null;
  prState: string | null;
  prDraft: boolean;
  flowSteps: FlowStep[];
}

// Mirrors dev.locklane.engine.github.TreeNode.
export interface TreeNode {
  number: number;
  title: string;
  kind: 'INITIATIVE' | 'TASK';
  state: string;
  // Same PR-derived signal as IssueDetail.branch's presence (#110).
  hasActiveBranch: boolean;
  // Verbatim from GhIssue.labels (#111) -- the sidebar's tag filter picks its own
  // classification subset out of these.
  labels: string[];
  // Verbatim from GhIssue.author (#930): the GitHub login of whoever opened the
  // issue, '' when GitHub reports none. The sidebar's author picker filters on it.
  author: string;
  children: TreeNode[];
}

/**
 * Mirrors dev.locklane.engine.github.GhRefreshStatus (#619): the outcome of the
 * engine's most recent GitHub fetch for a project. `lastSuccessAt` is an ISO instant,
 * null until one fetch has ever succeeded.
 */
export interface GithubRefreshStatus {
  failing: boolean;
  failure: string | null;
  lastSuccessAt: string | null;
}

/** Mirrors dev.locklane.engine.github.TreeResponse (#619). */
export interface TreeResponse {
  nodes: TreeNode[];
  github: GithubRefreshStatus;
}

// Mirrors dev.locklane.engine.persistence.WorktreeController.ResumeSessionView:
// one past Claude/Codex/OpenCode conversation captured in one of the issue's
// agent sessions (#102), reopenable from the Overview tab (#103). Since #372 the
// project agent session page lists its own agent sessions' conversations through the same
// shape. `worktreeId` is the agent session the conversation was captured in, not a
// agent session to attach to.
export interface ResumeSession {
  worktreeId: string;
  tool: string;
  // The server's display label for `tool` (#695), from the same table the settings
  // picker's buttons are labeled from -- the client never names an agent itself.
  toolLabel: string;
  resumeId: string;
  capturedAt: string;
  // The short name the CLI generated for the conversation (#373), or null when it has
  // none: too short a conversation to have been titled, a Codex older than v0.150.0,
  // or a tool that isn't installed. Null is ordinary, and falls back to the captured
  // time in the list.
  title: string | null;
}

// Mirrors dev.locklane.engine.persistence.ProjectController.ProjectView.
export interface Project {
  id: number;
  name: string;
  gitUrl: string;
  workareaPath: string;
  defaultBranch: string | null;
  status: 'CLONING' | 'READY' | 'FAILED';
  createdAt: string;
  accentColor: string | null;
  /** The project template this project was created from (#536), or null for none. */
  template: string | null;
  /**
   * When the template's one seeded agent session was launched (#537), or null while the
   * project still owes it (and always null with no template). Optional so the many
   * spec fixtures that build a Project literal need not all name it.
   */
  templateSeededAt?: string | null;
  /**
   * The owner's chosen position (#541) of this project among their own — lower sorts
   * first. Optional so existing spec fixtures need not all name it; the sidenav's own
   * drag order falls back to array order when it's absent.
   */
  sortOrder?: number;
}
