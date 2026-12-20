import { TestBed, fakeAsync, tick } from '@angular/core/testing';
import { signal } from '@angular/core';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { Router, provideRouter } from '@angular/router';
import { CdkDragDrop } from '@angular/cdk/drag-drop';
import { Section, SidenavComponent } from './sidenav.component';
import { PinStore } from '../../services/pin-store';
import { CollapseStore } from '../../services/collapse-store';
import { ProjectSectionStore } from '../../services/project-section-store';
import { EventsService } from '../../services/events.service';
import { CurrentProjectService } from '../../services/current-project.service';
import { WorkspaceStore } from '../../services/workspace-store';
import { SidenavFilterStore } from '../../services/sidenav-filter-store';
import { IssuesService } from '../../services/issues.service';
import { Project, TreeNode } from '../../models/issue.model';
import { UsageSnapshot } from '../../models/usage.model';
import { InstalledAgent } from '../../services/default-agent-store';

// Session ids ("<projectId>-console[-<hex>]"), "<repo>-console-<hex>" worktree directories, the
// /console and /consoles REST paths and the 'console' route segment below keep their persisted and
// on-the-wire shape: compatibility surfaces kept under ADR-112 (#766 renamed only the identifiers).

describe('SidenavComponent', () => {

  const GITHUB_OK = { failing: false, failure: null, lastSuccessAt: null };
  let httpMock: HttpTestingController;

  const PROJECT_A: Project = {
    id: 1,
    name: 'proj-a',
    gitUrl: 'url-a',
    workareaPath: '/tmp/a',
    defaultBranch: 'main',
    accentColor: null,
    template: null,
    status: 'READY',
    createdAt: '',
  };
  const PROJECT_B: Project = { ...PROJECT_A, id: 2, name: 'proj-b', gitUrl: 'url-b', workareaPath: '/tmp/b' };

  // The active workspace's project set (#937), as the sidenav reads it off the shared
  // CurrentProjectService -- stubbed, since the real one fetches /api/projects on its
  // own and would double every project-list expectation below.
  let visibleProjectIds: ReturnType<typeof signal<number[] | null>>;
  // The active workspace's id (#938), as the sidenav reads it for its filters.
  let activeWorkspaceId: ReturnType<typeof signal<string | null>>;

  beforeEach(() => {
    localStorage.removeItem('locklane.pinnedIssues');
    localStorage.removeItem('locklane.collapsedInitiatives');
    localStorage.removeItem('locklane.collapsedProjectSections');
    // The header "+" picker (#886) reads DefaultAgentStore, which falls back to
    // this on an empty installed list -- cleared so an earlier spec file's choice
    // never leaks into what these tests see as "known".
    localStorage.removeItem('locklane.defaultAgent');
    localStorage.removeItem('locklane.workspaces');
    localStorage.removeItem('locklane.sidenavFilters');
    visibleProjectIds = signal<number[] | null>(null);
    activeWorkspaceId = signal<string | null>(null);
    TestBed.configureTestingModule({
      imports: [SidenavComponent],
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideRouter([]),
        { provide: CurrentProjectService, useValue: { visibleProjectIds, activeWorkspaceId } },
      ],
    });
    httpMock = TestBed.inject(HttpTestingController);
  });

  // The usage widget (#137) keeps polling /api/usage on its own timer for as long as
  // it's mounted -- fakeAsync's tick() calls elsewhere in these tests can fast-forward
  // that timer, so a poll this test never asked about may still be outstanding. Drain
  // it here rather than asserting on it in every unrelated test.
  afterEach(() => {
    httpMock.match('/api/usage').forEach((request) => request.flush(EMPTY_USAGE));
    httpMock.verify();
    localStorage.removeItem('locklane.pinnedIssues');
    localStorage.removeItem('locklane.collapsedInitiatives');
    localStorage.removeItem('locklane.collapsedProjectSections');
    localStorage.removeItem('locklane.defaultAgent');
    localStorage.removeItem('locklane.workspaces');
    localStorage.removeItem('locklane.sidenavFilters');
  });

  function tree(): TreeNode[] {
    return [
      {
        number: 1,
        title: 'Initiative',
        kind: 'INITIATIVE',
        state: 'OPEN',
        hasActiveBranch: false,
        labels: [],
        author: '',
        children: [
          { number: 2, title: 'Child A', kind: 'TASK', state: 'OPEN', hasActiveBranch: false, labels: [], author: '', children: [] },
          { number: 3, title: 'Child B', kind: 'TASK', state: 'CLOSED', hasActiveBranch: false, labels: [], author: '', children: [] },
        ],
      },
      { number: 4, title: 'Standalone', kind: 'TASK', state: 'OPEN', hasActiveBranch: false, labels: [], author: '', children: [] },
    ];
  }

  const EMPTY_USAGE: UsageSnapshot = {
    providers: [],
    updatedAt: new Date().toISOString(),
  };

  /**
   * Creates the component and flushes its project list, the usage widget's own
   * fetch (#137) -- a child of the sidenav that fetches independently of the project
   * list on its own `ngOnInit` -- and the "+" picker's own installed-agents fetch
   * (#886, mirroring the agent session page's own #698 fix): every test that renders
   * the sidenav owes each of these a response or `httpMock.verify()` fails on an
   * unflushed request. `installedAgents` defaults empty, matching a browser where
   * nothing has resolved yet -- the picker's own fallback to the Settings default.
   */
  function init(
    projects: Project[] = [PROJECT_A],
    installedAgents: InstalledAgent[] = [],
  ): ReturnType<typeof TestBed.createComponent<SidenavComponent>> {
    const fixture = TestBed.createComponent(SidenavComponent);
    fixture.detectChanges();
    httpMock.expectOne('/api/projects').flush(projects);
    httpMock.expectOne('/api/usage').flush(EMPTY_USAGE);
    httpMock.expectOne('/api/agents/installed').flush({ installed: installedAgents });
    return fixture;
  }

  function flushTree(projectId: number, nodes: TreeNode[], fresh = false): void {
    httpMock
      .expectOne(`/api/projects/${projectId}/issues/tree${fresh ? '?fresh=true' : ''}`)
      .flush({ nodes: nodes, github: GITHUB_OK });
    flushAgentSessions();
  }

  /**
   * The sidenav fetches each listed project's open agent sessions to drive its
   * open-agent-session dot (#108) as soon as the project list arrives (#787), and again
   * after an event-driven re-fetch. A no-op when no such fetch is outstanding.
   */
  function flushAgentSessions(): void {
    httpMock.match((req) => /\/api\/projects\/\d+\/consoles$/.test(req.url)).forEach((request) => request.flush([]));
  }

  it('loads one section per project from the backend', () => {
    const fixture = init();
    flushTree(1, tree());

    const section = fixture.componentInstance.projectSections[0];
    expect(fixture.componentInstance.mainNodesFor(section)).toHaveSize(2);
    expect(fixture.componentInstance.loading).toBeFalse();
  });

  it('renders one section per project, each with its own tree', () => {
    const fixture = init([PROJECT_A, PROJECT_B]);
    httpMock.expectOne('/api/projects/1/issues/tree').flush({ nodes: tree(), github: GITHUB_OK });
    httpMock.expectOne('/api/projects/2/issues/tree').flush({ nodes: [
      { number: 9, title: 'Only in B', kind: 'TASK', state: 'OPEN', hasActiveBranch: false, labels: [], author: '', children: [] },
    ], github: GITHUB_OK });
    flushAgentSessions();

    const [sectionA, sectionB] = fixture.componentInstance.projectSections;
    expect(fixture.componentInstance.mainNodesFor(sectionA).map((n) => n.number)).toEqual([1, 4]);
    expect(fixture.componentInstance.mainNodesFor(sectionB).map((n) => n.number)).toEqual([9]);
  });

  it('a failed tree fetch marks that project failed, not the whole sidenav (#787)', () => {
    const fixture = init();
    httpMock.expectOne('/api/projects/1/issues/tree').error(new ProgressEvent('network error'));
    flushAgentSessions();
    fixture.detectChanges();

    expect(fixture.componentInstance.error).toBeFalse();
    expect(fixture.componentInstance.loading).toBeFalse();
    expect(fixture.componentInstance.projectSections[0].treeState).toBe('failed');
    const compiled = fixture.nativeElement as HTMLElement;
    expect(compiled.querySelector('.project-section[data-project-id="1"] .tree-error')?.textContent).toContain(
      'could not load issues',
    );
    expect(compiled.querySelector('.section-header .issue-count')).toBeNull();
  });

  it('renders each project as soon as its own tree lands, in project-list order, whatever order the responses arrive in (#787)', () => {
    const fixture = init([PROJECT_A, PROJECT_B]);
    fixture.detectChanges();
    const compiled = fixture.nativeElement as HTMLElement;
    const ids = () => fixture.componentInstance.projectSections.map((s) => s.project.id);
    const states = () => fixture.componentInstance.projectSections.map((s) => s.treeState);
    const hrefs = () => Array.from(compiled.querySelectorAll('a.row')).map((row) => row.getAttribute('href'));

    // Both sections exist, in list order, before any tree has come back -- each
    // showing its own loading state rather than the sidenav-wide one.
    expect(fixture.componentInstance.loading).toBeFalse();
    expect(ids()).toEqual([1, 2]);
    expect(states()).toEqual(['loading', 'loading']);
    expect(compiled.querySelectorAll('.project-section .tree-loading')).toHaveSize(2);
    expect(hrefs()).toEqual([]);

    // B answers first: its rows render while A is still loading, and A stays first.
    httpMock.expectOne('/api/projects/2/issues/tree').flush({ nodes: [
      { number: 9, title: 'Only in B', kind: 'TASK', state: 'OPEN', hasActiveBranch: false, labels: [], author: '', children: [] },
    ], github: GITHUB_OK });
    fixture.detectChanges();
    expect(ids()).toEqual([1, 2]);
    expect(states()).toEqual(['loading', 'loaded']);
    expect(hrefs()).toEqual(['/projects/2/issues/9']);
    expect(compiled.querySelectorAll('.project-section .tree-loading')).toHaveSize(1);
    expect(compiled.querySelector('.project-section[data-project-id="1"] .tree-loading')).toBeTruthy();
    // The open-issue count (#186) appears only once that project's tree is in.
    expect(compiled.querySelector('.project-section[data-project-id="1"] .issue-count')).toBeNull();
    expect(compiled.querySelector('.project-section[data-project-id="2"] .issue-count')?.textContent).toBe('(1)');

    httpMock.expectOne('/api/projects/1/issues/tree').flush({ nodes: tree(), github: GITHUB_OK });
    flushAgentSessions();
    fixture.detectChanges();
    expect(ids()).toEqual([1, 2]);
    expect(states()).toEqual(['loaded', 'loaded']);
    expect(hrefs()).toEqual(['/projects/1/issues/1', '/projects/1/issues/2', '/projects/1/issues/4', '/projects/2/issues/9']);
    expect(compiled.querySelectorAll('.project-section .tree-loading')).toHaveSize(0);
  });

  it("one project's failed tree fetch leaves the others' loaded sections untouched (#787)", () => {
    const fixture = init([PROJECT_A, PROJECT_B]);
    httpMock.expectOne('/api/projects/2/issues/tree').flush({ nodes: tree(), github: GITHUB_OK });
    httpMock.expectOne('/api/projects/1/issues/tree').error(new ProgressEvent('network error'));
    flushAgentSessions();
    fixture.detectChanges();

    expect(fixture.componentInstance.error).toBeFalse();
    expect(fixture.componentInstance.loading).toBeFalse();
    const [sectionA, sectionB] = fixture.componentInstance.projectSections;
    expect(sectionA.treeState).toBe('failed');
    expect(sectionB.treeState).toBe('loaded');
    expect(fixture.componentInstance.mainNodesFor(sectionB).map((n) => n.number)).toEqual([1, 4]);

    const compiled = fixture.nativeElement as HTMLElement;
    const errors = compiled.querySelectorAll('.tree-error');
    expect(errors).toHaveSize(1);
    expect(errors[0].closest('.project-section')?.getAttribute('data-project-id')).toBe('1');
    const hrefs = Array.from(compiled.querySelectorAll('a.row')).map((row) => row.getAttribute('href'));
    expect(hrefs).toEqual(['/projects/2/issues/1', '/projects/2/issues/2', '/projects/2/issues/4']);
    // Not the sidenav-wide error state: that one replaces every section.
    expect(compiled.querySelectorAll('.project-section')).toHaveSize(2);
  });

  it('a project new to the list shows its own loading state while the rest keep their rows (#787)', () => {
    const fixture = init([PROJECT_A]);
    flushTree(1, tree());
    fixture.detectChanges();

    emitAppEvent({ type: 'projectCreated', projectId: 2 });
    httpMock.expectOne('/api/projects').flush([PROJECT_A, PROJECT_B]);
    fixture.detectChanges();

    const compiled = fixture.nativeElement as HTMLElement;
    expect(fixture.componentInstance.projectSections.map((s) => s.treeState)).toEqual(['loaded', 'loading']);
    // A's rows never flash back to a loading state while its new tree is out.
    expect(compiled.querySelectorAll('.project-section[data-project-id="1"] a.row')).toHaveSize(3);
    expect(compiled.querySelector('.project-section[data-project-id="1"] .tree-loading')).toBeNull();
    expect(compiled.querySelector('.project-section[data-project-id="2"] .tree-loading')).toBeTruthy();

    flushTree(2, tree());
    flushTree(1, tree());
  });

  it("a focused window renders its one project as soon as that project's tree lands (#286, #787)", () => {
    const fixture = TestBed.createComponent(SidenavComponent);
    fixture.componentInstance.focusedProjectId = 2;
    fixture.detectChanges();
    httpMock.expectOne('/api/projects').flush([PROJECT_A, PROJECT_B]);
    httpMock.expectOne('/api/usage').flush(EMPTY_USAGE);
    httpMock.expectOne('/api/agents/installed').flush({ installed: [] });
    fixture.detectChanges();

    const compiled = fixture.nativeElement as HTMLElement;
    expect(fixture.componentInstance.projectSections.map((s) => s.project.id)).toEqual([2]);
    expect(fixture.componentInstance.projectSections[0].treeState).toBe('loading');
    expect(compiled.querySelectorAll('.project-section .tree-loading')).toHaveSize(1);
    httpMock.expectNone('/api/projects/1/issues/tree');

    httpMock.expectOne('/api/projects/2/issues/tree').flush({ nodes: tree(), github: GITHUB_OK });
    flushAgentSessions();
    fixture.detectChanges();
    const hrefs = Array.from(compiled.querySelectorAll('a.row')).map((row) => row.getAttribute('href'));
    expect(hrefs).toEqual(['/projects/2/issues/1', '/projects/2/issues/2', '/projects/2/issues/4']);
    httpMock.expectNone('/api/projects/1/issues/tree');
  });

  it("the selected row is focused once its project's tree lands, even while a sibling is still loading (#747, #787)", fakeAsync(() => {
    const fixture = init([PROJECT_A, PROJECT_B]);
    fixture.componentInstance.selected = { projectId: 2, issueNumber: 4 };
    tick(); // nothing to focus yet -- the row's tree has not arrived

    httpMock.expectOne('/api/projects/2/issues/tree').flush({ nodes: tree(), github: GITHUB_OK });
    fixture.detectChanges();
    tick();

    const row = fixture.nativeElement.querySelector('a.row[data-project-id="2"][data-issue-number="4"]');
    expect(row).toBeTruthy();
    expect(document.activeElement).toBe(row);
    httpMock.expectOne('/api/projects/1/issues/tree').flush({ nodes: tree(), github: GITHUB_OK });
    flushAgentSessions();
  }));

  it('open-agent dots are fetched as soon as the list arrives, so rows carry them when they render (#108, #787)', () => {
    const fixture = init([PROJECT_A]);
    // The agent sessions request is already out before the tree has come back.
    httpMock.expectOne((req) => /\/api\/projects\/1\/consoles$/.test(req.url)).flush(['1-4-standalone']);
    httpMock.expectOne('/api/projects/1/issues/tree').flush({ nodes: tree(), github: GITHUB_OK });
    fixture.detectChanges();

    expect(fixture.componentInstance.hasOpenAgentSession(1, 4)).toBeTrue();
    expect(fixture.nativeElement.querySelector('a.row[data-issue-number="4"] .agent-session-dot')).toBeTruthy();
  });

  it('a githubRefreshStatus event that lands before the tree does shows on that project alone (#619, #787)', () => {
    const fixture = init([PROJECT_A, PROJECT_B]);
    emitAppEvent({ type: 'githubRefreshStatus', projectId: 1, failing: true, failure: 'gh exited 1: HTTP 401' });
    fixture.detectChanges();

    const compiled = fixture.nativeElement as HTMLElement;
    expect(compiled.querySelector('.project-section[data-project-id="1"] .github-error')?.textContent).toContain('HTTP 401');
    expect(compiled.querySelector('.project-section[data-project-id="2"] .github-error')).toBeNull();

    const failing = { failing: true, failure: 'gh exited 1: HTTP 401', lastSuccessAt: null };
    httpMock.expectOne('/api/projects/1/issues/tree').flush({ nodes: tree(), github: failing });
    httpMock.expectOne('/api/projects/2/issues/tree').flush({ nodes: tree(), github: GITHUB_OK });
    flushAgentSessions();
    fixture.detectChanges();
    expect(compiled.querySelectorAll('.github-error')).toHaveSize(1);
    expect(compiled.querySelector('.project-section[data-project-id="1"] .github-error')).toBeTruthy();
  });

  it('a tree response from a load whose list a later reload has already replaced is dropped (#787)', () => {
    const fixture = init([PROJECT_A]);
    flushTree(1, tree());

    fixture.componentInstance.refresh();
    httpMock.expectOne('/api/projects').flush([PROJECT_A]);
    const stale = httpMock.expectOne('/api/projects/1/issues/tree?fresh=true');

    // A reconnect reloads directly (not through refresh()), rebuilding the list
    // while the refresh's own tree request is still out.
    emitReconnected();
    httpMock.expectOne('/api/projects').flush([PROJECT_A]);
    const updated: TreeNode[] = [
      ...tree(),
      { number: 5, title: 'New from GitHub', kind: 'TASK', state: 'OPEN', hasActiveBranch: false, labels: [], author: '', children: [] },
    ];
    flushTree(1, updated);
    expect(fixture.componentInstance.mainNodesFor(fixture.componentInstance.projectSections[0]).map((n) => n.number)).toEqual([1, 4, 5]);

    // The older response lands last and must not overwrite the newer tree -- but it
    // still settles the refresh it belonged to.
    expect(fixture.componentInstance.refreshing).toBeTrue();
    stale.flush({ nodes: tree(), github: GITHUB_OK });
    expect(fixture.componentInstance.mainNodesFor(fixture.componentInstance.projectSections[0]).map((n) => n.number)).toEqual([1, 4, 5]);
    expect(fixture.componentInstance.refreshing).toBeFalse();
  });

  it('a failed event-driven re-fetch marks that project failed while keeping its tree, and the next success clears it (#787)', () => {
    const fixture = init();
    flushTree(1, tree());

    emitAppEvent({ type: 'issuesChanged', projectId: 1 });
    httpMock.expectOne('/api/projects/1/issues/tree').error(new ProgressEvent('network error'));
    fixture.detectChanges();

    const compiled = fixture.nativeElement as HTMLElement;
    expect(fixture.componentInstance.projectSections[0].treeState).toBe('failed');
    expect(compiled.querySelector('.tree-error')).toBeTruthy();
    expect(compiled.querySelectorAll('a.row')).toHaveSize(3);

    emitAppEvent({ type: 'issuesChanged', projectId: 1 });
    flushTree(1, tree());
    fixture.detectChanges();
    expect(fixture.componentInstance.projectSections[0].treeState).toBe('loaded');
    expect(compiled.querySelector('.tree-error')).toBeNull();
  });

  it('renders each issue row, nested children included, as a real link to its issue route (#170)', () => {
    const fixture = init();
    flushTree(1, tree());
    fixture.detectChanges();

    const rows = Array.from(fixture.nativeElement.querySelectorAll('a.row')) as HTMLAnchorElement[];
    // Initiative #1, its open child #2 (closed #3 is hidden by hideShipped), standalone #4.
    expect(rows.map((row) => row.getAttribute('href'))).toEqual([
      '/projects/1/issues/1',
      '/projects/1/issues/2',
      '/projects/1/issues/4',
    ]);
  });

  it('a pinned row is a real link too (#170)', () => {
    const fixture = init();
    flushTree(1, tree());
    TestBed.inject(PinStore).toggle(1, 4);
    fixture.detectChanges();

    const pinnedRow = fixture.nativeElement.querySelector('a.row') as HTMLAnchorElement;
    expect(pinnedRow.getAttribute('href')).toBe('/projects/1/issues/4');
  });

  it('left-clicking a row navigates in-app through the router, not a page load (#170)', () => {
    const fixture = init();
    flushTree(1, tree());
    fixture.detectChanges();
    const navigate = spyOn(TestBed.inject(Router), 'navigateByUrl').and.resolveTo(true);

    const rows = Array.from(fixture.nativeElement.querySelectorAll('a.row')) as HTMLAnchorElement[];
    rows.find((row) => row.getAttribute('href') === '/projects/1/issues/4')!.click();

    expect(navigate).toHaveBeenCalledTimes(1);
    expect(String(navigate.calls.mostRecent().args[0])).toBe('/projects/1/issues/4');
  });

  it('the row twisty, kebab, and pin controls do not trigger navigation (#170)', () => {
    const fixture = init();
    flushTree(1, tree());
    fixture.detectChanges();
    const navigate = spyOn(TestBed.inject(Router), 'navigateByUrl').and.resolveTo(true);

    (fixture.nativeElement.querySelector('a.row .twist') as HTMLElement).click();
    fixture.detectChanges();
    (fixture.nativeElement.querySelector('a.row .kebab') as HTMLElement).click();
    fixture.detectChanges();
    (fixture.nativeElement.querySelector('a.row .menu button') as HTMLElement).click();

    expect(navigate).not.toHaveBeenCalled();
  });

  it('selecting a row moves DOM focus onto it (#747)', fakeAsync(() => {
    const fixture = init();
    flushTree(1, tree());
    fixture.detectChanges();

    fixture.componentInstance.selected = { projectId: 1, issueNumber: 4 };
    tick();

    const row = fixture.nativeElement.querySelector('a.row[data-issue-number="4"]');
    expect(document.activeElement).toBe(row);
  }));

  it('ArrowDown moves focus and drives the same navigation as clicking the next row (#747)', fakeAsync(() => {
    const fixture = init();
    flushTree(1, tree());
    fixture.detectChanges();
    const navigate = spyOn(TestBed.inject(Router), 'navigateByUrl').and.resolveTo(true);

    // Render order: initiative #1, its open child #2, standalone #4 (#3 hidden by hideShipped).
    const rows = Array.from(fixture.nativeElement.querySelectorAll('a.row')) as HTMLAnchorElement[];
    rows[0].focus();
    rows[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));

    expect(document.activeElement).toBe(rows[1]);
    expect(navigate).toHaveBeenCalledTimes(1);
    expect(String(navigate.calls.mostRecent().args[0])).toBe('/projects/1/issues/2');
  }));

  it('ArrowUp moves focus and drives the same navigation as clicking the previous row (#747)', fakeAsync(() => {
    const fixture = init();
    flushTree(1, tree());
    fixture.detectChanges();
    const navigate = spyOn(TestBed.inject(Router), 'navigateByUrl').and.resolveTo(true);

    const rows = Array.from(fixture.nativeElement.querySelectorAll('a.row')) as HTMLAnchorElement[];
    rows[1].focus();
    rows[1].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true }));

    expect(document.activeElement).toBe(rows[0]);
    expect(navigate).toHaveBeenCalledTimes(1);
    expect(String(navigate.calls.mostRecent().args[0])).toBe('/projects/1/issues/1');
  }));

  it('ArrowDown skips a collapsed row\'s hidden children, following visible render order (#747)', fakeAsync(() => {
    const fixture = init();
    flushTree(1, tree());
    TestBed.inject(CollapseStore).toggle(1, 1); // collapse initiative #1
    fixture.detectChanges();
    const navigate = spyOn(TestBed.inject(Router), 'navigateByUrl').and.resolveTo(true);

    const rows = Array.from(fixture.nativeElement.querySelectorAll('a.row')) as HTMLAnchorElement[];
    // Collapsed: child #2 is out of the DOM entirely, same as closed #3.
    expect(rows.map((r) => r.getAttribute('href'))).toEqual(['/projects/1/issues/1', '/projects/1/issues/4']);

    rows[0].focus();
    rows[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));

    expect(document.activeElement).toBe(rows[1]);
    expect(String(navigate.calls.mostRecent().args[0])).toBe('/projects/1/issues/4');
  }));

  it('ArrowDown/ArrowUp do nothing at the ends of the visible list (#747)', fakeAsync(() => {
    const fixture = init();
    flushTree(1, tree());
    fixture.detectChanges();
    const navigate = spyOn(TestBed.inject(Router), 'navigateByUrl').and.resolveTo(true);

    const rows = Array.from(fixture.nativeElement.querySelectorAll('a.row')) as HTMLAnchorElement[];
    rows[rows.length - 1].focus();
    rows[rows.length - 1].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));

    expect(document.activeElement).toBe(rows[rows.length - 1]);
    expect(navigate).not.toHaveBeenCalled();
  }));

  it('arrow keys keep their normal behavior in the filter input, not just outside a row (#747)', () => {
    const fixture = init();
    flushTree(1, tree());
    fixture.detectChanges();
    const navigate = spyOn(TestBed.inject(Router), 'navigateByUrl').and.resolveTo(true);

    const input = fixture.nativeElement.querySelector('.filter-input') as HTMLInputElement;
    input.focus();
    const event = new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true });
    input.dispatchEvent(event);

    expect(event.defaultPrevented).toBeFalse();
    expect(navigate).not.toHaveBeenCalled();
  });

  it('the author picker (#930, #947) lists the distinct authors of the loaded trees, sorted, as checkboxes', () => {
    const fixture = init([PROJECT_A, PROJECT_B]);
    httpMock.expectOne('/api/projects/1/issues/tree').flush({
      nodes: [
        { ...tree()[1], author: 'carol' },
        { ...tree()[0], author: 'alice', children: [{ ...tree()[0].children[0], author: 'bob' }] },
      ],
      github: GITHUB_OK,
    });
    httpMock.expectOne('/api/projects/2/issues/tree').flush({
      nodes: [{ ...tree()[1], author: 'alice' }],
      github: GITHUB_OK,
    });
    flushAgentSessions();
    fixture.detectChanges();

    expect(fixture.componentInstance.authors).toEqual(['alice', 'bob', 'carol']);
    expect(fixture.nativeElement.querySelector('.author-picker')).toBeNull();
    const button = fixture.nativeElement.querySelector('.author-picker-button') as HTMLButtonElement;
    expect(button.textContent!.trim()).toContain('authors');
    button.click();
    fixture.detectChanges();
    const options = Array.from(
      fixture.nativeElement.querySelectorAll('.author-picker .picker-option') as NodeListOf<HTMLLabelElement>,
    );
    expect(options.map((o) => o.textContent!.trim())).toEqual(['alice', 'bob', 'carol']);
    expect(options.every((o) => !(o.querySelector('input') as HTMLInputElement).checked)).toBeTrue();
    expect(fixture.componentInstance.filterAuthors).toEqual([]);
  });

  it('ticking authors (#930, #947) keeps rows any ticked login opened, composing with the text filter', () => {
    const fixture = init();
    const [initiative, standalone] = tree();
    flushTree(1, [
      {
        ...initiative,
        author: 'bob',
        children: [
          { ...initiative.children[0], author: 'alice' },
          { ...initiative.children[1], state: 'OPEN', author: 'bob' },
        ],
      },
      { ...standalone, author: 'carol' },
    ]);
    fixture.detectChanges();
    const shown = () =>
      Array.from(fixture.nativeElement.querySelectorAll('.project-section .row') as NodeListOf<HTMLElement>).map(
        (row) => Number(row.dataset['issueNumber']),
      );
    expect(shown()).toEqual([1, 2, 3, 4]);

    (fixture.nativeElement.querySelector('.author-picker-button') as HTMLButtonElement).click();
    fixture.detectChanges();
    const tick = (login: string) => {
      const box = Array.from(
        fixture.nativeElement.querySelectorAll('.author-picker .picker-option') as NodeListOf<HTMLLabelElement>,
      ).find((o) => o.textContent!.trim() === login)!.querySelector('input') as HTMLInputElement;
      box.click();
      fixture.detectChanges();
    };

    tick('alice');
    expect(fixture.componentInstance.filterAuthors).toEqual(['alice']);
    // The initiative bob opened survives only for alice's child; bob's child and the
    // initiative's own authorship do not keep #3.
    expect(shown()).toEqual([1, 2]);
    expect((fixture.nativeElement.querySelector('.author-picker-button') as HTMLElement).textContent).toContain('1 author');

    tick('carol');
    expect(fixture.componentInstance.filterAuthors).toEqual(['alice', 'carol']);
    expect(shown()).toEqual([1, 2, 4]);
    expect((fixture.nativeElement.querySelector('.author-picker-button') as HTMLElement).textContent).toContain('2 authors');

    fixture.componentInstance.filterText = 'standalone';
    fixture.detectChanges();
    expect(shown()).toEqual([4]);

    tick('alice');
    tick('carol');
    expect(fixture.componentInstance.filterAuthors).toEqual([]);
    expect(shown()).toEqual([4]);
  });

  it('the label picker (#947) filters the tree by any ticked label and its search box only narrows the list', () => {
    const fixture = init();
    const [initiative, standalone] = tree();
    flushTree(1, [
      {
        ...initiative,
        labels: ['feature'],
        children: [
          { ...initiative.children[0], labels: ['bug'] },
          { ...initiative.children[1], state: 'OPEN', labels: ['feature-request'] },
        ],
      },
      { ...standalone, labels: ['chore'] },
    ]);
    fixture.detectChanges();
    const shown = () =>
      Array.from(fixture.nativeElement.querySelectorAll('.project-section .row') as NodeListOf<HTMLElement>).map(
        (row) => Number(row.dataset['issueNumber']),
      );
    const listed = () =>
      Array.from(fixture.nativeElement.querySelectorAll('.label-picker .label-name') as NodeListOf<HTMLElement>).map(
        (o) => o.textContent!.trim(),
      );
    const tick = (label: string) => {
      (fixture.nativeElement.querySelector(`.label-picker input[aria-label="Show ${label}"]`) as HTMLInputElement).click();
      fixture.detectChanges();
    };
    expect(fixture.componentInstance.labels).toEqual(['bug', 'chore', 'feature', 'feature-request']);
    expect(shown()).toEqual([1, 2, 3, 4]);

    (fixture.nativeElement.querySelector('.label-picker-button') as HTMLButtonElement).click();
    fixture.detectChanges();
    expect(listed()).toEqual(['bug', 'chore', 'feature', 'feature-request']);

    tick('bug');
    expect(fixture.componentInstance.filterLabels).toEqual(['bug']);
    // The initiative carries "feature", not "bug": it survives only for its "bug" child.
    expect(shown()).toEqual([1, 2]);

    // The search box narrows the picker's list, not the tree, and "bug" stays ticked.
    const search = fixture.nativeElement.querySelector('.picker-search') as HTMLInputElement;
    search.value = 'FEA';
    search.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    expect(listed()).toEqual(['feature', 'feature-request']);
    expect(shown()).toEqual([1, 2]);
    expect(fixture.componentInstance.filterLabels).toEqual(['bug']);

    tick('feature');
    expect(fixture.componentInstance.filterLabels).toEqual(['bug', 'feature']);
    // A matching initiative keeps its children, each still subject to the label filter.
    expect(shown()).toEqual([1, 2]);
    expect((fixture.nativeElement.querySelector('.label-picker-button') as HTMLElement).textContent).toContain('2 shown');

    search.value = '';
    search.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    expect(listed()).toEqual(['bug', 'chore', 'feature', 'feature-request']);
    expect((listed().indexOf('bug') >= 0)).toBeTrue();
    tick('bug');
    tick('feature');
    expect(shown()).toEqual([1, 2, 3, 4]);
  });

  it("the label picker's Hide column (#999) drops issues carrying a ticked label, exclusive of Show", () => {
    const fixture = init();
    const [initiative, standalone] = tree();
    flushTree(1, [
      {
        ...initiative,
        labels: ['feature'],
        children: [
          { ...initiative.children[0], labels: ['bug'] },
          { ...initiative.children[1], state: 'OPEN', labels: ['feature-request'] },
        ],
      },
      { ...standalone, labels: ['chore'] },
    ]);
    fixture.detectChanges();
    const shown = () =>
      Array.from(fixture.nativeElement.querySelectorAll('.project-section .row') as NodeListOf<HTMLElement>).map(
        (row) => Number(row.dataset['issueNumber']),
      );
    const box = (column: 'Show' | 'Hide', label: string) =>
      fixture.nativeElement.querySelector(`.label-picker input[aria-label="${column} ${label}"]`) as HTMLInputElement;
    const click = (column: 'Show' | 'Hide', label: string) => {
      box(column, label).click();
      fixture.detectChanges();
    };
    const buttonText = () =>
      (fixture.nativeElement.querySelector('.label-picker-button') as HTMLElement).textContent!;

    (fixture.nativeElement.querySelector('.label-picker-button') as HTMLButtonElement).click();
    fixture.detectChanges();
    const heads = Array.from(
      fixture.nativeElement.querySelectorAll('.label-picker .label-col-head') as NodeListOf<HTMLElement>,
    ).map((h) => h.textContent!.trim());
    expect(heads).toEqual(['Show', 'Hide']);

    click('Hide', 'bug');
    expect(fixture.componentInstance.hideLabels).toEqual(['bug']);
    expect(shown()).toEqual([1, 3, 4]);
    expect(buttonText()).toContain('1 hidden');

    click('Hide', 'chore');
    expect(shown()).toEqual([1, 3]);

    // Ticking "bug" under Show unticks it under Hide.
    click('Show', 'bug');
    expect(fixture.componentInstance.filterLabels).toEqual(['bug']);
    expect(fixture.componentInstance.hideLabels).toEqual(['chore']);
    expect(box('Hide', 'bug').checked).toBeFalse();
    expect(shown()).toEqual([1, 2]);
    expect(buttonText()).toContain('1 shown, 1 hidden');

    // And the other way round.
    click('Hide', 'bug');
    expect(fixture.componentInstance.filterLabels).toEqual([]);
    expect(box('Show', 'bug').checked).toBeFalse();

    click('Hide', 'bug');
    click('Hide', 'chore');
    expect(buttonText()).toContain('labels');
    expect(shown()).toEqual([1, 2, 3, 4]);
  });

  it('only one picker (#947) is open at a time, and a click elsewhere closes it', () => {
    const fixture = init();
    flushTree(1, tree());
    fixture.detectChanges();

    (fixture.nativeElement.querySelector('.author-picker-button') as HTMLButtonElement).click();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.author-picker')).not.toBeNull();

    (fixture.nativeElement.querySelector('.label-picker-button') as HTMLButtonElement).click();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.author-picker')).toBeNull();
    expect(fixture.nativeElement.querySelector('.label-picker')).not.toBeNull();

    document.body.click();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.label-picker')).toBeNull();
  });

  it('isSelected only matches the exact project/issue pair', () => {
    const fixture = init([PROJECT_A, PROJECT_B]);
    httpMock.expectOne('/api/projects/1/issues/tree').flush({ nodes: tree(), github: GITHUB_OK });
    httpMock.expectOne('/api/projects/2/issues/tree').flush({ nodes: tree(), github: GITHUB_OK });
    flushAgentSessions();
    fixture.componentInstance.selected = { projectId: 1, issueNumber: 4 };

    expect(fixture.componentInstance.isSelected(1, 4)).toBeTrue();
    expect(fixture.componentInstance.isSelected(2, 4)).toBeFalse();
  });

  it('a pinned issue moves out of mainNodesFor and into pinnedGroups', () => {
    const fixture = init();
    flushTree(1, tree());

    TestBed.inject(PinStore).toggle(1, 4);
    fixture.detectChanges();

    const section = fixture.componentInstance.projectSections[0];
    expect(fixture.componentInstance.pinnedGroups[0].nodes.map((n) => n.number)).toEqual([4]);
    expect(fixture.componentInstance.mainNodesFor(section).map((n) => n.number)).toEqual([1]);
  });

  it('a pin in one project does not pin the same issue number in another project', () => {
    const fixture = init([PROJECT_A, PROJECT_B]);
    httpMock.expectOne('/api/projects/1/issues/tree').flush({ nodes: tree(), github: GITHUB_OK });
    httpMock.expectOne('/api/projects/2/issues/tree').flush({ nodes: tree(), github: GITHUB_OK });
    flushAgentSessions();

    TestBed.inject(PinStore).toggle(1, 4);
    fixture.detectChanges();

    expect(fixture.componentInstance.pinnedGroups).toHaveSize(1);
    expect(fixture.componentInstance.pinnedGroups[0].project.id).toBe(1);
  });

  it('pinning a child task removes it from its unpinned parent in mainNodesFor too', () => {
    const fixture = init();
    flushTree(1, tree());
    fixture.componentInstance.hideShipped = false;

    TestBed.inject(PinStore).toggle(1, 2); // pin child A; initiative #1 stays unpinned

    const section = fixture.componentInstance.projectSections[0];
    const initiativeInMain = fixture.componentInstance.mainNodesFor(section).find((n) => n.number === 1)!;
    expect(initiativeInMain.children.map((c) => c.number)).toEqual([3]); // 2 moved to Pinned
    expect(fixture.componentInstance.pinnedGroups[0].nodes.map((n) => n.number)).toEqual([2]);
  });

  it('a pinned child is excluded from its pinned parent to avoid duplication', () => {
    const fixture = init();
    flushTree(1, tree());

    fixture.componentInstance.hideShipped = false; // isolate de-duplication from ship-filtering
    const pins = TestBed.inject(PinStore);
    pins.toggle(1, 1); // pin the initiative
    pins.toggle(1, 2); // also pin one of its children
    fixture.detectChanges();

    const pinned = fixture.componentInstance.pinnedGroups[0].nodes;
    expect(pinned.map((n) => n.number)).toEqual([2, 1]); // most-recently-pinned first
    const initiativeEntry = pinned.find((n) => n.number === 1)!;
    expect(initiativeEntry.children.map((c) => c.number)).toEqual([3]); // 2 removed, not duplicated
  });

  it('hideShipped never removes a pinned entry itself, even if it is closed', () => {
    const fixture = init();
    flushTree(1, tree());

    TestBed.inject(PinStore).toggle(1, 3); // pin the CLOSED child directly
    fixture.detectChanges();

    expect(fixture.componentInstance.hideShipped).toBeTrue();
    expect(fixture.componentInstance.pinnedGroups[0].nodes.map((n) => n.number)).toEqual([3]);
  });

  it('isCollapsed reflects CollapseStore, but an active filter always shows children', () => {
    const fixture = init();
    flushTree(1, tree());
    const section = fixture.componentInstance.projectSections[0];
    const initiative = fixture.componentInstance.mainNodesFor(section)[0];

    TestBed.inject(CollapseStore).toggle(1, 1);
    expect(fixture.componentInstance.isCollapsed(1, initiative)).toBeTrue();

    fixture.componentInstance.filterText = 'child';
    expect(fixture.componentInstance.isCollapsed(1, initiative)).toBeFalse();
  });

  it('a fold in one project does not fold the same issue number in another project', () => {
    const fixture = init([PROJECT_A, PROJECT_B]);
    httpMock.expectOne('/api/projects/1/issues/tree').flush({ nodes: tree(), github: GITHUB_OK });
    httpMock.expectOne('/api/projects/2/issues/tree').flush({ nodes: tree(), github: GITHUB_OK });
    flushAgentSessions();
    const [sectionA] = fixture.componentInstance.projectSections;
    const initiative = fixture.componentInstance.mainNodesFor(sectionA)[0];

    TestBed.inject(CollapseStore).toggle(1, 1);

    expect(fixture.componentInstance.isCollapsed(1, initiative)).toBeTrue();
    expect(fixture.componentInstance.isCollapsed(2, initiative)).toBeFalse();
  });

  it('toggling a project section folds and unfolds it, and persists via ProjectSectionStore', () => {
    const fixture = init();
    flushTree(1, tree());

    expect(fixture.componentInstance.isProjectCollapsed(1)).toBeFalse();
    fixture.componentInstance.toggleProjectCollapse(1, new Event('click'));

    expect(fixture.componentInstance.isProjectCollapsed(1)).toBeTrue();
    expect(TestBed.inject(ProjectSectionStore).isCollapsed(1)).toBeTrue();
  });

  it('hideShipped is on by default and hides the closed child', () => {
    const fixture = init();
    flushTree(1, tree());

    expect(fixture.componentInstance.hideShipped).toBeTrue();
    const section = fixture.componentInstance.projectSections[0];
    const initiative = fixture.componentInstance.mainNodesFor(section)[0];
    expect(initiative.children.map((c) => c.number)).toEqual([2]);
  });

  it('hides the per-row status label while hideShipped is checked (#351)', () => {
    const fixture = init();
    flushTree(1, tree());
    fixture.detectChanges();

    expect(fixture.componentInstance.hideShipped).toBeTrue();
    expect(fixture.nativeElement.querySelectorAll('.issue-state')).toHaveSize(0);
  });

  it('shows the per-row status label once hideShipped is unchecked (#351)', () => {
    const fixture = init();
    flushTree(1, tree());
    fixture.componentInstance.hideShipped = false;
    fixture.detectChanges();

    const labels = Array.from(fixture.nativeElement.querySelectorAll('.issue-state')) as HTMLElement[];
    expect(labels.map((el) => el.textContent?.trim())).toEqual(['open', 'open', 'closed', 'open']);
  });

  it('an issue with an open agent session stays visible under hideShipped even when closed (#263)', () => {
    const fixture = init();
    httpMock.expectOne('/api/projects/1/issues/tree').flush({ nodes: tree(), github: GITHUB_OK });
    httpMock.expectOne((req) => /\/api\/projects\/1\/consoles$/.test(req.url)).flush(['1-3-fix-thing']);

    const section = fixture.componentInstance.projectSections[0];
    const initiative = fixture.componentInstance.mainNodesFor(section)[0];

    expect(fixture.componentInstance.hideShipped).toBeTrue();
    expect(initiative.children.map((c) => c.number)).toEqual([2, 3]);
  });

  it('while hideShipped is checked, still shows the status label for a CLOSED row kept visible by an open agent session (#366)', () => {
    const fixture = init();
    httpMock.expectOne('/api/projects/1/issues/tree').flush({ nodes: tree(), github: GITHUB_OK });
    httpMock.expectOne((req) => /\/api\/projects\/1\/consoles$/.test(req.url)).flush(['1-3-fix-thing']);
    fixture.detectChanges();

    expect(fixture.componentInstance.hideShipped).toBeTrue();
    // #1, #2, #4 are OPEN and stay label-less; #3 is CLOSED but visible only via
    // its open agent session (#263), so its label is the one signal telling the user that.
    const labels = Array.from(fixture.nativeElement.querySelectorAll('.issue-state')) as HTMLElement[];
    expect(labels.map((el) => el.textContent?.trim())).toEqual(['closed']);
  });

  it('an issue with an open agent session stays visible regardless of the typed search text (#263)', () => {
    const fixture = init();
    httpMock.expectOne('/api/projects/1/issues/tree').flush({ nodes: tree(), github: GITHUB_OK });
    httpMock.expectOne((req) => /\/api\/projects\/1\/consoles$/.test(req.url)).flush(['1-4-standalone']);

    fixture.componentInstance.filterText = 'no match at all';
    const section = fixture.componentInstance.projectSections[0];

    expect(fixture.componentInstance.mainNodesFor(section).map((n) => n.number)).toEqual([4]);
  });

  it('an issue with no open agent session is unaffected by either filter (#263)', () => {
    const fixture = init();
    flushTree(1, tree());

    fixture.componentInstance.filterText = 'no match at all';
    const section = fixture.componentInstance.projectSections[0];

    expect(fixture.componentInstance.mainNodesFor(section)).toEqual([]);
  });

  it('refresh() re-fetches everything and updates the list in place', () => {
    const fixture = init();
    flushTree(1, tree());

    fixture.componentInstance.refresh();
    expect(fixture.componentInstance.refreshing).toBeTrue();
    fixture.detectChanges();
    const compiled = fixture.nativeElement as HTMLElement;
    // The icon spins, not the button (#1005).
    expect(compiled.querySelector('.refresh-icon')?.classList).toContain('spinning');
    expect(compiled.querySelector('button.refresh')?.classList).not.toContain('spinning');

    httpMock.expectOne('/api/projects').flush([PROJECT_A]);
    const updated: TreeNode[] = [
      ...tree(),
      { number: 5, title: 'New from GitHub', kind: 'TASK', state: 'OPEN', hasActiveBranch: false, labels: [], author: '', children: [] },
    ];
    flushTree(1, updated, true);

    expect(fixture.componentInstance.refreshing).toBeFalse();
    fixture.detectChanges();
    expect(compiled.querySelector('.refresh-icon')?.classList).not.toContain('spinning');
    const section = fixture.componentInstance.projectSections[0];
    expect(fixture.componentInstance.mainNodesFor(section).map((n) => n.number)).toEqual([1, 4, 5]);
  });

  it('refresh() requests the tree with fresh=true, bypassing the engine cache (#545)', () => {
    const fixture = init();
    flushTree(1, tree());

    fixture.componentInstance.refresh();
    httpMock.expectOne('/api/projects').flush([PROJECT_A]);
    const req = httpMock.expectOne((r) => r.url === '/api/projects/1/issues/tree');
    expect(req.request.params.get('fresh')).toBe('true');
    req.flush({ nodes: tree(), github: GITHUB_OK });
    flushAgentSessions();
  });

  it('the initial load does not request fresh=true (#545)', () => {
    init();
    const req = httpMock.expectOne((r) => r.url === '/api/projects/1/issues/tree');
    expect(req.request.params.has('fresh')).toBeFalse();
    req.flush({ nodes: tree(), github: GITHUB_OK });
    flushAgentSessions();
  });

  it('refresh() coalesces a call that arrives while one is already in flight (#738)', () => {
    const fixture = init();
    flushTree(1, tree());

    fixture.componentInstance.refresh();
    fixture.componentInstance.refresh();

    // Only one in-flight request pair while the first settles: the second refresh()
    // call is queued rather than firing its own request right away.
    httpMock.expectOne('/api/projects').flush([PROJECT_A]);
    flushTree(1, tree(), true);
    expect(fixture.componentInstance.refreshing).toBeTrue();

    // The queued call now runs for real, rather than being dropped -- a refresh
    // requested during the first one may need to see state the first started too
    // early to reflect (#738).
    httpMock.expectOne('/api/projects').flush([PROJECT_A]);
    flushTree(1, tree(), true);
    expect(fixture.componentInstance.refreshing).toBeFalse();
  });

  it('refresh() surfaces a failed project-list request without clearing the existing list (#801)', () => {
    const fixture = init();
    flushTree(1, tree());

    fixture.componentInstance.refresh();
    httpMock.expectOne('/api/projects').error(new ProgressEvent('network error'));
    fixture.detectChanges();

    expect(fixture.componentInstance.refreshing).toBeFalse();
    // Not the sidenav-wide error state: that one only ever covers the first load,
    // with nothing yet rendered to fall back to replacing.
    expect(fixture.componentInstance.error).toBeFalse();
    expect(fixture.componentInstance.listRefreshFailed).toBeTrue();
    const section = fixture.componentInstance.projectSections[0];
    expect(fixture.componentInstance.mainNodesFor(section).map((n) => n.number)).toEqual([1, 4]);

    const compiled = fixture.nativeElement as HTMLElement;
    expect(compiled.querySelector('.list-refresh-error')?.textContent).toContain('could not refresh issues');
    expect(compiled.querySelectorAll('.project-section')).toHaveSize(1);
    const hrefs = Array.from(compiled.querySelectorAll('a.row')).map((row) => row.getAttribute('href'));
    expect(hrefs).toEqual(['/projects/1/issues/1', '/projects/1/issues/2', '/projects/1/issues/4']);
  });

  it('the refresh-failed notice clears on the next successful list load (#801)', () => {
    const fixture = init();
    flushTree(1, tree());

    fixture.componentInstance.refresh();
    httpMock.expectOne('/api/projects').error(new ProgressEvent('network error'));
    fixture.detectChanges();
    expect(fixture.componentInstance.listRefreshFailed).toBeTrue();

    fixture.componentInstance.refresh();
    httpMock.expectOne('/api/projects').flush([PROJECT_A]);
    flushTree(1, tree(), true);
    fixture.detectChanges();

    expect(fixture.componentInstance.listRefreshFailed).toBeFalse();
    const compiled = fixture.nativeElement as HTMLElement;
    expect(compiled.querySelector('.list-refresh-error')).toBeNull();
  });

  it("the first load's failure still shows the sidenav-wide error state, not the refresh notice (#801)", () => {
    const fixture = TestBed.createComponent(SidenavComponent);
    fixture.detectChanges();
    httpMock.expectOne('/api/projects').error(new ProgressEvent('network error'));
    httpMock.expectOne('/api/usage').flush(EMPTY_USAGE);
    httpMock.expectOne('/api/agents/installed').flush({ installed: [] });
    fixture.detectChanges();

    expect(fixture.componentInstance.error).toBeTrue();
    expect(fixture.componentInstance.listRefreshFailed).toBeFalse();
    const compiled = fixture.nativeElement as HTMLElement;
    expect(compiled.querySelector('.state')?.textContent).toContain('could not load issues');
    expect(compiled.querySelectorAll('.project-section')).toHaveSize(0);
  });

  it('a tree fetch that fails during refresh() marks that project failed and keeps its previous tree (#787)', () => {
    const fixture = init([PROJECT_A, PROJECT_B]);
    flushTree(1, tree());
    flushTree(2, tree());

    fixture.componentInstance.refresh();
    httpMock.expectOne('/api/projects').flush([PROJECT_A, PROJECT_B]);
    httpMock.expectOne('/api/projects/1/issues/tree?fresh=true').error(new ProgressEvent('network error'));
    expect(fixture.componentInstance.refreshing).toBeTrue(); // B's tree is still out
    const updated: TreeNode[] = [
      ...tree(),
      { number: 5, title: 'New from GitHub', kind: 'TASK', state: 'OPEN', hasActiveBranch: false, labels: [], author: '', children: [] },
    ];
    flushTree(2, updated, true);

    expect(fixture.componentInstance.refreshing).toBeFalse();
    expect(fixture.componentInstance.error).toBeFalse();
    const [sectionA, sectionB] = fixture.componentInstance.projectSections;
    expect(sectionA.treeState).toBe('failed');
    expect(fixture.componentInstance.mainNodesFor(sectionA).map((n) => n.number)).toEqual([1, 4]);
    expect(sectionB.treeState).toBe('loaded');
    expect(fixture.componentInstance.mainNodesFor(sectionB).map((n) => n.number)).toEqual([1, 4, 5]);
  });

  it('refreshing stays on, and a queued refresh waits, until every project\'s tree has settled (#738, #787)', () => {
    const fixture = init([PROJECT_A, PROJECT_B]);
    flushTree(1, tree());
    flushTree(2, tree());

    fixture.componentInstance.refresh();
    fixture.componentInstance.refresh(); // queued behind the first (#738)
    httpMock.expectOne('/api/projects').flush([PROJECT_A, PROJECT_B]);
    httpMock.expectOne('/api/projects/2/issues/tree?fresh=true').flush({ nodes: tree(), github: GITHUB_OK });

    // B is in, A is still out: the refresh is not over and the queued one waits.
    expect(fixture.componentInstance.refreshing).toBeTrue();
    httpMock.expectNone('/api/projects');
    httpMock.expectOne('/api/projects/1/issues/tree?fresh=true').error(new ProgressEvent('network error'));
    flushAgentSessions();

    // A failure settles A like a success would; now the queued run starts, and A
    // (failed, so not carried over) starts over as loading once its list lands.
    expect(fixture.componentInstance.projectSections[0].treeState).toBe('failed');
    httpMock.expectOne('/api/projects').flush([PROJECT_A, PROJECT_B]);
    expect(fixture.componentInstance.refreshing).toBeTrue();
    expect(fixture.componentInstance.projectSections[0].treeState).toBe('loading');
    flushTree(1, tree(), true);
    flushTree(2, tree(), true);
    expect(fixture.componentInstance.refreshing).toBeFalse();
    expect(fixture.componentInstance.projectSections.map((s) => s.treeState)).toEqual(['loaded', 'loaded']);
  });

  it("a reload keeps showing each loaded project's current tree until its own new one lands (#787)", () => {
    const fixture = init([PROJECT_A, PROJECT_B]);
    flushTree(1, tree());
    flushTree(2, tree());
    fixture.detectChanges();

    fixture.componentInstance.refresh();
    httpMock.expectOne('/api/projects').flush([PROJECT_A, PROJECT_B]);
    fixture.detectChanges();

    const compiled = fixture.nativeElement as HTMLElement;
    expect(compiled.querySelectorAll('.tree-loading')).toHaveSize(0);
    expect(compiled.querySelectorAll('a.row')).toHaveSize(6);

    const updated: TreeNode[] = [
      ...tree(),
      { number: 5, title: 'New from GitHub', kind: 'TASK', state: 'OPEN', hasActiveBranch: false, labels: [], author: '', children: [] },
    ];
    flushTree(1, updated, true);
    const [sectionA, sectionB] = fixture.componentInstance.projectSections;
    expect(fixture.componentInstance.mainNodesFor(sectionA).map((n) => n.number)).toEqual([1, 4, 5]);
    expect(fixture.componentInstance.mainNodesFor(sectionB).map((n) => n.number)).toEqual([1, 4]);
    flushTree(2, tree(), true);
  });

  it('a project still cloning shows a cloning state instead of its tree', () => {
    const cloning: Project = { ...PROJECT_A, status: 'CLONING' };
    const fixture = init([cloning]);
    flushTree(1, tree());

    const section = fixture.componentInstance.projectSections[0];
    expect(section.project.status).toBe('CLONING');
  });

  it('updates in place off a projectStatus event when a clone settles, without re-polling (#721)', fakeAsync(() => {
    const cloning: Project = { ...PROJECT_A, status: 'CLONING' };
    const fixture = init([cloning]);
    flushTree(1, tree());

    emitAppEvent({ type: 'projectStatus', projectId: 1, status: 'READY', defaultBranch: 'main' });

    expect(fixture.componentInstance.projectSections[0].project.status).toBe('READY');
    expect(fixture.componentInstance.projectSections[0].project.defaultBranch).toBe('main');
    // A newly READY row fetches its real tree once (#729) -- one fetch, no poll.
    flushTree(1, tree());
    tick(3000);
    httpMock.expectNone('/api/projects');
    httpMock.expectNone('/api/projects/1/issues/tree');

    fixture.destroy();
  }));

  it('a projectStatus FAILED event marks that project failed in place (#721)', () => {
    const cloning: Project = { ...PROJECT_A, status: 'CLONING' };
    const fixture = init([cloning]);
    flushTree(1, tree());

    emitAppEvent({ type: 'projectStatus', projectId: 1, status: 'FAILED' });

    expect(fixture.componentInstance.projectSections[0].project.status).toBe('FAILED');
  });

  it('a projectStatus event for a project the reload still does not carry leaves the loaded rows alone (#721, #760)', () => {
    const fixture = init([PROJECT_A]);
    flushTree(1, tree());

    emitAppEvent({ type: 'projectStatus', projectId: 999, status: 'READY', defaultBranch: 'main' });

    // Unlisted here, so the list is reloaded (#760) -- but it still does not carry
    // 999 (another account's project, say), and nothing else changes.
    httpMock.expectOne('/api/projects').flush([PROJECT_A]);
    flushTree(1, tree());

    expect(fixture.componentInstance.projectSections.map((s) => s.project.id)).toEqual([1]);
    expect(fixture.componentInstance.projectSections[0].project.status).toBe('READY');
    httpMock.expectNone('/api/projects/999/issues/tree');
  });

  it('a projectStatus READY for a project not listed here reloads the list and, once the row exists, fetches its tree (#760)', () => {
    const fixture = init([PROJECT_A]);
    flushTree(1, tree());

    // Another window created project 2 and its clone just settled. This window
    // never listed it, and no reload of its own is in flight -- before #760 the
    // event was held for a reload that was never going to come.
    emitAppEvent({ type: 'projectStatus', projectId: 2, status: 'READY', defaultBranch: 'develop' });

    // The event-driven reload does not bypass the engine's cache (no fresh=true):
    // the list changed, not every project's cached tree.
    const cloning: Project = { ...PROJECT_B, status: 'CLONING' };
    httpMock.expectOne('/api/projects').flush([PROJECT_A, cloning]);
    flushTree(1, tree());
    flushTree(2, []);

    const section = fixture.componentInstance.projectSections[1];
    expect(section.project.id).toBe(2);
    expect(section.project.status).toBe('READY');
    expect(section.project.defaultBranch).toBe('develop');

    // The held event settled the row once it existed, and the newly READY row loads
    // its real tree instead of sitting empty -- one fetch, no further reload.
    httpMock.expectNone('/api/projects');
    flushTree(2, tree());
    expect(fixture.componentInstance.projectSections[1].tree.length).toBe(2);
  });

  it('a projectStatus event that lands while the reveal reload is still in flight settles the row once the reload lands (#729)', () => {
    const fixture = init([PROJECT_A]);
    flushTree(1, tree());

    // Import: the new project is revealed via a fresh reload. The list answers
    // CLONING, but the trees are still pending when the engine settles the clone.
    const cloning: Project = { ...PROJECT_B, status: 'CLONING' };
    fixture.componentInstance.revealProject(2);
    httpMock.expectOne('/api/projects').flush([PROJECT_A, cloning]);
    emitAppEvent({ type: 'projectStatus', projectId: 2, status: 'READY', defaultBranch: 'develop' });
    flushTree(1, tree(), true);
    httpMock.expectOne('/api/projects/2/issues/tree?fresh=true').flush({ nodes: [], github: GITHUB_OK });
    flushAgentSessions();

    const section = fixture.componentInstance.projectSections[1];
    expect(section.project.id).toBe(2);
    expect(section.project.status).toBe('READY');
    expect(section.project.defaultBranch).toBe('develop');

    // The newly READY row loads its real tree instead of sitting empty, without re-polling.
    httpMock.expectNone('/api/projects');
    flushTree(2, tree());
    expect(fixture.componentInstance.projectSections[1].tree.length).toBe(2);
  });

  it('a projectStatus event that lands before the reveal reload even lists the project is not lost (#729)', () => {
    const fixture = init([PROJECT_A]);
    flushTree(1, tree());

    const cloning: Project = { ...PROJECT_B, status: 'CLONING' };
    fixture.componentInstance.revealProject(2);
    emitAppEvent({ type: 'projectStatus', projectId: 2, status: 'FAILED' });
    httpMock.expectOne('/api/projects').flush([PROJECT_A, cloning]);
    flushTree(1, tree(), true);
    flushTree(2, [], true);

    expect(fixture.componentInstance.projectSections[1].project.status).toBe('FAILED');
    httpMock.expectNone('/api/projects/2/issues/tree');
  });

  it('a held projectStatus event is dropped once its project is deleted (#729)', () => {
    const fixture = init([PROJECT_A]);
    flushTree(1, tree());

    // The unlisted event starts the reload itself (#760); the delete lands before
    // that reload does, so the held event must not be applied to the row it brings.
    emitAppEvent({ type: 'projectStatus', projectId: 2, status: 'READY', defaultBranch: 'main' });
    emitAppEvent({ type: 'projectDeleted', projectId: 2 });
    const cloning: Project = { ...PROJECT_B, status: 'CLONING' };
    httpMock.expectOne('/api/projects').flush([PROJECT_A, cloning]);
    flushTree(1, tree());
    flushTree(2, []);

    expect(fixture.componentInstance.projectSections[1].project.status).toBe('CLONING');
    httpMock.expectNone('/api/projects/2/issues/tree');
  });

  it('a projectDeleted event drops that project\'s section without a manual refresh (#721, absorbed from #720)', () => {
    const fixture = init([PROJECT_A, PROJECT_B]);
    flushTree(1, tree());
    flushTree(2, tree());

    emitAppEvent({ type: 'projectDeleted', projectId: 1 });

    expect(fixture.componentInstance.projectSections.map((s) => s.project.id)).toEqual([2]);
  });

  it('a projectDeleted event for a project not currently loaded is a no-op (#721)', () => {
    const fixture = init([PROJECT_A]);
    flushTree(1, tree());

    emitAppEvent({ type: 'projectDeleted', projectId: 999 });

    expect(fixture.componentInstance.projectSections.map((s) => s.project.id)).toEqual([1]);
  });

  it('a cloning row shows a staged line and ticking elapsed seconds (#717)', fakeAsync(() => {
    const cloning: Project = { ...PROJECT_A, status: 'CLONING' };
    const fixture = init([cloning]);
    flushTree(1, tree());
    fixture.detectChanges();

    tick(9000);
    fixture.detectChanges();

    const compiled = fixture.nativeElement as HTMLElement;
    expect(compiled.querySelector('.project-status.cloning')?.textContent).toContain('9s');
    const line = compiled.querySelector('.cloning-state')?.textContent ?? '';
    expect(line).toContain('cloning repository…');
    expect(line).toContain('9s');

    // Settles to READY on the projectStatus event (#721), leaving no tick timer behind.
    emitAppEvent({ type: 'projectStatus', projectId: 1, status: 'READY', defaultBranch: 'main' });
    flushTree(1, tree());
    fixture.detectChanges();
    expect(compiled.querySelector('.cloning-state')).toBeFalsy();

    fixture.destroy();
  }));

  it('revealProject expands, scrolls to, and briefly highlights the new row (#717)', fakeAsync(() => {
    const cloning: Project = { ...PROJECT_B, status: 'CLONING' };
    const fixture = init([PROJECT_A, cloning]);
    flushTree(1, tree());
    flushTree(2, tree());
    fixture.detectChanges();

    TestBed.inject(ProjectSectionStore).toggle(2);
    fixture.detectChanges();
    expect(fixture.componentInstance.isProjectCollapsed(2)).toBeTrue();

    let done = 0;
    fixture.componentInstance.revealProject(2, () => done++);
    expect(fixture.componentInstance.isProjectCollapsed(2)).toBeFalse();
    // revealProject refreshes fresh (#545) so the just-created row exists.
    httpMock.expectOne('/api/projects').flush([PROJECT_A, cloning]);
    flushTree(1, tree(), true);
    flushTree(2, tree(), true);
    fixture.detectChanges();

    const compiled = fixture.nativeElement as HTMLElement;
    expect(fixture.componentInstance.revealedProjectId).toBe(2);
    expect(compiled.querySelector('.project-section.revealed[data-project-id="2"]')).toBeTruthy();
    expect(done).toBe(1);

    // The highlight clears after 3s regardless of clone status, with no re-poll.
    tick(3000);
    httpMock.expectNone('/api/projects');
    fixture.detectChanges();
    expect(fixture.componentInstance.revealedProjectId).toBeNull();

    // Settling to READY (#721) updates in place, stopping every timer.
    emitAppEvent({ type: 'projectStatus', projectId: 2, status: 'READY', defaultBranch: 'main' });
    flushTree(2, tree());
    fixture.detectChanges();

    fixture.destroy();
  }));

  it('a failed reveal reload still fires done rather than trapping the waiter (#717)', fakeAsync(() => {
    const fixture = init([PROJECT_A]);
    flushTree(1, tree());
    fixture.detectChanges();

    let done = 0;
    fixture.componentInstance.revealProject(9, () => done++);
    httpMock.expectOne('/api/projects').error(new ProgressEvent('network error'));
    fixture.detectChanges();

    expect(done).toBe(1);
    expect(fixture.componentInstance.revealedProjectId).toBeNull();
    tick(3000);
    httpMock.expectNone('/api/projects');
    fixture.destroy();
  }));

  it('revealProject during an already in-flight refresh is not lost once that refresh settles without the new row (#738)', () => {
    const fixture = init([PROJECT_A]);
    flushTree(1, tree());

    // Some other refresh (e.g. retryProject, or another reveal) is already in flight
    // when the new project's create request finishes.
    fixture.componentInstance.refresh();
    fixture.componentInstance.revealProject(2);

    // The reveal's own refresh() call is coalesced onto the one already running,
    // rather than firing a second /api/projects request immediately.
    httpMock.expectOne('/api/projects').flush([PROJECT_A]);
    flushTree(1, tree(), true);

    // That in-flight refresh started before the project existed, so it can't have
    // revealed it -- but the coalesced refresh it queued now fires for real.
    expect(fixture.componentInstance.revealedProjectId).toBeNull();
    httpMock.expectOne('/api/projects').flush([PROJECT_A, PROJECT_B]);
    flushTree(1, tree(), true);
    flushTree(2, tree(), true);

    expect(fixture.componentInstance.revealedProjectId).toBe(2);
  });

  it('retryProject calls the retry endpoint and refreshes', () => {
    const fixture = init();
    flushTree(1, tree());

    fixture.componentInstance.retryProject(1, new Event('click'));

    httpMock.expectOne('/api/projects/1/retry').flush({ ...PROJECT_A });
    httpMock.expectOne('/api/projects').flush([PROJECT_A]);
    flushTree(1, tree(), true);
  });

  it('deleteProject awaits confirmation in the dialog before calling delete', () => {
    const fixture = init();
    flushTree(1, tree());

    fixture.componentInstance.deleteProject(1, new Event('click'));

    expect(fixture.componentInstance.pendingDeleteProjectId).toBe(1);
    httpMock.expectNone('/api/projects/1');
  });

  it('confirmDeleteProject calls delete and refreshes', () => {
    const fixture = init();
    flushTree(1, tree());
    fixture.componentInstance.deleteProject(1, new Event('click'));

    fixture.componentInstance.confirmDeleteProject();

    expect(fixture.componentInstance.pendingDeleteProjectId).toBeNull();
    httpMock.expectOne('/api/projects/1').flush(null);
    httpMock.expectOne('/api/projects').flush([]);
  });

  it('cancelDeleteProject does nothing', () => {
    const fixture = init();
    flushTree(1, tree());
    fixture.componentInstance.deleteProject(1, new Event('click'));

    fixture.componentInstance.cancelDeleteProject();

    expect(fixture.componentInstance.pendingDeleteProjectId).toBeNull();
    httpMock.expectNone('/api/projects/1');
  });

  it('shows the backend refusal inline when a failed project cannot be deleted (#250)', () => {
    const failed: Project = { ...PROJECT_A, status: 'FAILED' };
    const fixture = init([failed]);
    flushTree(1, []);
    fixture.componentInstance.deleteProject(1, new Event('click'));

    fixture.componentInstance.confirmDeleteProject();
    httpMock
      .expectOne('/api/projects/1')
      .flush(
        { error: 'This project has an open worktree or agent session — close it before deleting the project.' },
        { status: 409, statusText: 'Conflict' },
      );

    expect(fixture.componentInstance.deleteErrorFor(1)).toBe(
      'This project has an open worktree or agent session — close it before deleting the project.',
    );
    fixture.detectChanges();
    expect((fixture.nativeElement as HTMLElement).textContent).toContain(
      'This project has an open worktree or agent session',
    );
  });

  it('deleteProject clears a previous delete error', () => {
    const fixture = init();
    flushTree(1, tree());
    fixture.componentInstance.deleteProject(1, new Event('click'));
    fixture.componentInstance.confirmDeleteProject();
    httpMock.expectOne('/api/projects/1').flush({ error: 'nope' }, { status: 409, statusText: 'Conflict' });
    expect(fixture.componentInstance.deleteErrorFor(1)).toBe('nope');

    fixture.componentInstance.deleteProject(1, new Event('click'));

    expect(fixture.componentInstance.deleteErrorFor(1)).toBeNull();
  });

  it('clicking a project header emits the project, without folding it (#85)', () => {
    const fixture = init();
    flushTree(1, tree());
    fixture.detectChanges();
    const emitted: number[] = [];
    fixture.componentInstance.projectSelected.subscribe((id) => emitted.push(id));

    const header = fixture.nativeElement.querySelector('.section-header') as HTMLElement;
    header.click();

    expect(emitted).toEqual([1]);
    expect(fixture.componentInstance.isProjectCollapsed(1)).toBeFalse();
  });

  it('the twisty still folds the section without selecting the project (#85)', () => {
    const fixture = init();
    flushTree(1, tree());
    fixture.detectChanges();
    const emitted: number[] = [];
    fixture.componentInstance.projectSelected.subscribe((id) => emitted.push(id));

    const twist = fixture.nativeElement.querySelector('.section-header .twist') as HTMLElement;
    twist.click();

    expect(fixture.componentInstance.isProjectCollapsed(1)).toBeTrue();
    expect(emitted).toEqual([]);
  });

  it('marks only the selected project header as active (#85)', () => {
    const fixture = init([PROJECT_A, PROJECT_B]);
    flushTree(1, tree());
    flushTree(2, tree());
    fixture.componentInstance.selectedProject = 2;
    fixture.detectChanges();

    expect(fixture.componentInstance.isProjectSelected(1)).toBeFalse();
    expect(fixture.componentInstance.isProjectSelected(2)).toBeTrue();
    const active = fixture.nativeElement.querySelectorAll('.section-header.active');
    expect(active.length).toBe(1);
  });

  /** Reaches past EventsService's public API (#129) -- there is no other way to fake an incoming socket message. */
  function emitAppEvent(event: unknown): void {
    (TestBed.inject(EventsService) as unknown as { eventsSubject: { next: (e: unknown) => void } }).eventsSubject.next(
      event,
    );
  }

  function emitReconnected(): void {
    (TestBed.inject(EventsService) as unknown as { reconnectedSubject: { next: () => void } }).reconnectedSubject.next();
  }

  it('an issuesChanged event re-fetches just that project\'s tree, in place', () => {
    const fixture = init([PROJECT_A, PROJECT_B]);
    httpMock.expectOne('/api/projects/1/issues/tree').flush({ nodes: tree(), github: GITHUB_OK });
    httpMock.expectOne('/api/projects/2/issues/tree').flush({ nodes: tree(), github: GITHUB_OK });
    flushAgentSessions();

    emitAppEvent({ type: 'issuesChanged', projectId: 1 });

    httpMock.expectNone('/api/projects'); // notify-then-fetch, not a full reload
    const updated: TreeNode[] = [
      ...tree(),
      { number: 5, title: 'New from GitHub', kind: 'TASK', state: 'OPEN', hasActiveBranch: false, labels: [], author: '', children: [] },
    ];
    httpMock.expectOne('/api/projects/1/issues/tree').flush({ nodes: updated, github: GITHUB_OK });
    flushAgentSessions();

    const [sectionA, sectionB] = fixture.componentInstance.projectSections;
    expect(fixture.componentInstance.mainNodesFor(sectionA).map((n) => n.number)).toEqual([1, 4, 5]);
    expect(fixture.componentInstance.mainNodesFor(sectionB).map((n) => n.number)).toEqual([1, 4]);
  });

  it('a githubRefreshStatus event shows the failure for that project, and a successful reload clears it (#619)', () => {
    const fixture = init([PROJECT_A, PROJECT_B]);
    httpMock.expectOne('/api/projects/1/issues/tree').flush({ nodes: tree(), github: GITHUB_OK });
    httpMock.expectOne('/api/projects/2/issues/tree').flush({ nodes: tree(), github: GITHUB_OK });
    flushAgentSessions();
    fixture.detectChanges();
    expect((fixture.nativeElement as HTMLElement).querySelector('.github-error')).toBeNull();

    emitAppEvent({
      type: 'githubRefreshStatus',
      projectId: 1,
      failing: true,
      failure: 'gh exited 1: HTTP 401: Bad credentials',
      lastSuccessAt: new Date(Date.now() - 5 * 60 * 1000).toISOString(),
    });
    fixture.detectChanges();

    httpMock.expectNone('/api/projects/1/issues/tree'); // the event carries the outcome; no re-fetch
    const errors = (fixture.nativeElement as HTMLElement).querySelectorAll('.github-error');
    expect(errors.length).toBe(1);
    expect(errors[0].textContent).toContain('HTTP 401: Bad credentials');
    expect(errors[0].textContent).toContain('last refreshed 5 min ago');
    expect((fixture.nativeElement as HTMLElement).querySelector('.github-error button')).toBeNull(); // not dismissable

    // The refresh button makes a fresh attempt and reports honestly: still failing.
    fixture.componentInstance.refresh();
    httpMock.expectOne('/api/projects').flush([PROJECT_A, PROJECT_B]);
    const failing = { failing: true, failure: 'gh exited 1: HTTP 401: Bad credentials', lastSuccessAt: null };
    httpMock.expectOne('/api/projects/1/issues/tree?fresh=true').flush({ nodes: tree(), github: failing });
    httpMock.expectOne('/api/projects/2/issues/tree?fresh=true').flush({ nodes: tree(), github: GITHUB_OK });
    flushAgentSessions();
    fixture.detectChanges();
    expect((fixture.nativeElement as HTMLElement).querySelector('.github-error')?.textContent).toContain(
      'never refreshed successfully',
    );

    // The next successful load clears it.
    emitAppEvent({ type: 'issuesChanged', projectId: 1 });
    httpMock.expectOne('/api/projects/1/issues/tree').flush({ nodes: tree(), github: GITHUB_OK });
    flushAgentSessions();
    fixture.detectChanges();
    expect((fixture.nativeElement as HTMLElement).querySelector('.github-error')).toBeNull();
  });

  it('a githubRefreshStatus event for a project not currently loaded is ignored (#619)', () => {
    const fixture = init();
    flushTree(1, tree());

    emitAppEvent({ type: 'githubRefreshStatus', projectId: 999, failing: true, failure: 'nope' });
    fixture.detectChanges();

    expect((fixture.nativeElement as HTMLElement).querySelector('.github-error')).toBeNull();
  });

  it('an issuesChanged event for a project not listed here reloads the list instead of being dropped (#760)', () => {
    const fixture = init([PROJECT_A]);
    flushTree(1, tree());

    // Project 2 was created in another window and this one never listed it: there
    // is no row to fetch a tree into, so the list itself is reloaded.
    emitAppEvent({ type: 'issuesChanged', projectId: 2 });

    httpMock.expectNone('/api/projects/2/issues/tree');
    httpMock.expectOne('/api/projects').flush([PROJECT_A, PROJECT_B]);
    flushTree(1, tree());
    flushTree(2, tree());

    expect(fixture.componentInstance.projectSections.map((s) => s.project.id)).toEqual([1, 2]);
    expect(fixture.componentInstance.mainNodesFor(fixture.componentInstance.projectSections[1]).map((n) => n.number)).toEqual([1, 4]);
  });

  it('a projectCreated event reloads the list, so a project created in another window appears here (#760)', () => {
    const fixture = init([PROJECT_A]);
    flushTree(1, tree());

    emitAppEvent({ type: 'projectCreated', projectId: 2 });

    // Not fresh (#545): the list changed, not every project's cached tree.
    const cloning: Project = { ...PROJECT_B, status: 'CLONING' };
    httpMock.expectOne('/api/projects').flush([PROJECT_A, cloning]);
    flushTree(1, tree());
    flushTree(2, []);

    expect(fixture.componentInstance.projectSections.map((s) => s.project.id)).toEqual([1, 2]);
    expect(fixture.componentInstance.projectSections[1].project.status).toBe('CLONING');
  });

  it('a projectCreated event during an in-flight refresh queues behind it rather than racing it (#738, #760)', () => {
    const fixture = init([PROJECT_A]);
    flushTree(1, tree());

    fixture.componentInstance.refresh();
    emitAppEvent({ type: 'projectCreated', projectId: 2 });

    // One list request in flight: the event's reload waits for the running one...
    httpMock.expectOne('/api/projects').flush([PROJECT_A]);
    flushTree(1, tree(), true);
    // ...then runs for real, since the running one may have been sent before the
    // row existed. Only the event asked for this run, so it is not fresh.
    httpMock.expectOne('/api/projects').flush([PROJECT_A, PROJECT_B]);
    flushTree(1, tree());
    flushTree(2, tree());

    expect(fixture.componentInstance.refreshing).toBeFalse();
    expect(fixture.componentInstance.projectSections.map((s) => s.project.id)).toEqual([1, 2]);
  });

  it('re-narrows as soon as the focusedProjectId input changes, without waiting for refresh() (#803)', () => {
    const fixture = init([PROJECT_A, PROJECT_B]);
    flushTree(1, tree());
    flushTree(2, tree());
    fixture.detectChanges();
    const compiled = fixture.nativeElement as HTMLElement;
    const ids = () => fixture.componentInstance.projectSections.map((s) => s.project.id);
    expect(ids()).toEqual([1, 2]);

    // The window becomes focused on project 2: only its section stays, and no other
    // project's tree is asked for.
    fixture.componentRef.setInput('focusedProjectId', 2);
    fixture.detectChanges();
    httpMock.expectOne('/api/projects').flush([PROJECT_A, PROJECT_B]);
    fixture.detectChanges();
    expect(ids()).toEqual([2]);
    expect(compiled.querySelectorAll('.project-section')).toHaveSize(1);
    httpMock.expectNone('/api/projects/1/issues/tree');
    flushTree(2, tree());
    fixture.detectChanges();
    expect(compiled.querySelectorAll('.project-section[data-project-id="2"] a.row')).toHaveSize(3);

    // And back to an ordinary window: every project is listed again.
    fixture.componentRef.setInput('focusedProjectId', null);
    fixture.detectChanges();
    httpMock.expectOne('/api/projects').flush([PROJECT_A, PROJECT_B]);
    fixture.detectChanges();
    expect(ids()).toEqual([1, 2]);
    expect(compiled.querySelectorAll('.project-section')).toHaveSize(2);
    flushTree(1, tree());
    flushTree(2, tree());
    expect(fixture.componentInstance.refreshing).toBeFalse();
  });

  it('a focused sidenav ignores projectCreated, issuesChanged, and projectStatus for any other project (#286, #760)', () => {
    const fixture = TestBed.createComponent(SidenavComponent);
    fixture.componentInstance.focusedProjectId = 1;
    fixture.detectChanges();
    httpMock.expectOne('/api/projects').flush([PROJECT_A, PROJECT_B]);
    flushTree(1, tree());
    httpMock.expectOne('/api/usage').flush(EMPTY_USAGE);
    httpMock.expectOne('/api/agents/installed').flush({ installed: [] });

    // A focused window lists exactly one project -- a reload could never carry
    // another, so these are not a reason to run one.
    emitAppEvent({ type: 'projectCreated', projectId: 3 });
    emitAppEvent({ type: 'issuesChanged', projectId: 2 });
    emitAppEvent({ type: 'projectStatus', projectId: 3, status: 'READY', defaultBranch: 'main' });

    httpMock.expectNone('/api/projects');
    expect(fixture.componentInstance.projectSections.map((s) => s.project.id)).toEqual([1]);
  });

  it('an in-flight issuesChanged re-fetch lands on the right project after a reload replaced the list (#760)', () => {
    const fixture = init([PROJECT_A, PROJECT_B]);
    flushTree(1, tree());
    flushTree(2, tree());

    emitAppEvent({ type: 'issuesChanged', projectId: 2 });
    const inFlight = httpMock.expectOne('/api/projects/2/issues/tree');

    // A reconnect replaces `sections` -- in a different order -- while that
    // re-fetch is still in flight, so project 2's row is now at index 0.
    emitReconnected();
    httpMock.expectOne('/api/projects').flush([PROJECT_B, PROJECT_A]);
    flushTree(2, tree());
    flushTree(1, tree());
    expect(fixture.componentInstance.projectSections.map((s) => s.project.id)).toEqual([2, 1]);

    const updated: TreeNode[] = [
      ...tree(),
      { number: 5, title: 'New from GitHub', kind: 'TASK', state: 'OPEN', hasActiveBranch: false, labels: [], author: '', children: [] },
    ];
    inFlight.flush({ nodes: updated, github: GITHUB_OK });
    flushAgentSessions();

    // Before #760 the response was written to the index captured at request time
    // (1), handing project 2's tree to project 1's row.
    const [first, second] = fixture.componentInstance.projectSections;
    expect(first.project.id).toBe(2);
    expect(fixture.componentInstance.mainNodesFor(first).map((n) => n.number)).toEqual([1, 4, 5]);
    expect(second.project.id).toBe(1);
    expect(fixture.componentInstance.mainNodesFor(second).map((n) => n.number)).toEqual([1, 4]);
  });

  it('a project-stale notification (#140) re-fetches that project\'s tree with fresh=true', () => {
    init();
    flushTree(1, tree());

    TestBed.inject(IssuesService).notifyProjectStale(1);

    const req = httpMock.expectOne((r) => r.url === '/api/projects/1/issues/tree');
    expect(req.request.params.get('fresh')).toBe('true');
    req.flush({ nodes: tree(), github: GITHUB_OK });
    flushAgentSessions();
  });

  it('a project-stale notification for a project not currently loaded is ignored', () => {
    init();
    flushTree(1, tree());

    TestBed.inject(IssuesService).notifyProjectStale(999);

    httpMock.expectNone((r) => r.url === '/api/projects/999/issues/tree');
  });

  it('a reconnect does one full reload to catch up on missed events', () => {
    const fixture = init();
    flushTree(1, tree());

    emitReconnected();

    httpMock.expectOne('/api/projects').flush([PROJECT_A]);
    const updated: TreeNode[] = [
      ...tree(),
      { number: 5, title: 'New from GitHub', kind: 'TASK', state: 'OPEN', hasActiveBranch: false, labels: [], author: '', children: [] },
    ];
    flushTree(1, updated);

    const section = fixture.componentInstance.projectSections[0];
    expect(fixture.componentInstance.mainNodesFor(section).map((n) => n.number)).toEqual([1, 4, 5]);
  });

  it('a consoleAttention waiting event marks that issue, an active event clears it (#130)', () => {
    const fixture = init();
    flushTree(1, tree());

    emitAppEvent({ type: 'consoleAttention', sessionId: '1-4-main-slug', state: 'waiting' });
    expect(fixture.componentInstance.hasAttentionWaiting(1, 4)).toBeTrue();
    expect(fixture.componentInstance.hasAttentionWaiting(1, 2)).toBeFalse();

    emitAppEvent({ type: 'consoleAttention', sessionId: '1-4-main-slug', state: 'active' });
    expect(fixture.componentInstance.hasAttentionWaiting(1, 4)).toBeFalse();
  });

  it('a consoleAttention event only marks the matching project (#130)', () => {
    const fixture = init([PROJECT_A, PROJECT_B]);
    httpMock.expectOne('/api/projects/1/issues/tree').flush({ nodes: tree(), github: GITHUB_OK });
    httpMock.expectOne('/api/projects/2/issues/tree').flush({ nodes: tree(), github: GITHUB_OK });
    flushAgentSessions();

    emitAppEvent({ type: 'consoleAttention', sessionId: '2-4-main-slug', state: 'waiting' });

    expect(fixture.componentInstance.hasAttentionWaiting(1, 4)).toBeFalse();
    expect(fixture.componentInstance.hasAttentionWaiting(2, 4)).toBeTrue();
  });

  it('a consoleAttention waiting event for a project-level agent session marks that project, an active event clears it (#450)', () => {
    const fixture = init();
    flushTree(1, tree());

    emitAppEvent({ type: 'consoleAttention', sessionId: '1-console', state: 'waiting' });
    expect(fixture.componentInstance.hasAttentionWaitingForProject(1)).toBeTrue();
    // The event lands on the project row only -- no issue row is marked.
    expect(fixture.componentInstance.hasAttentionWaiting(1, 4)).toBeFalse();

    emitAppEvent({ type: 'consoleAttention', sessionId: '1-console', state: 'active' });
    expect(fixture.componentInstance.hasAttentionWaitingForProject(1)).toBeFalse();
  });

  it('an issue-attached agent session waiting does not mark the project row -- it tracks project-level agent sessions exclusively (#450)', () => {
    const fixture = init();
    flushTree(1, tree());

    emitAppEvent({ type: 'consoleAttention', sessionId: '1-4-main-slug', state: 'waiting' });

    expect(fixture.componentInstance.hasAttentionWaiting(1, 4)).toBeTrue();
    expect(fixture.componentInstance.hasAttentionWaitingForProject(1)).toBeFalse();
  });

  it('a suffixed project-agent-session session id marks only its own project (#450)', () => {
    const fixture = init([PROJECT_A, PROJECT_B]);
    httpMock.expectOne('/api/projects/1/issues/tree').flush({ nodes: tree(), github: GITHUB_OK });
    httpMock.expectOne('/api/projects/2/issues/tree').flush({ nodes: tree(), github: GITHUB_OK });
    flushAgentSessions();

    emitAppEvent({ type: 'consoleAttention', sessionId: '2-console-abc', state: 'waiting' });

    expect(fixture.componentInstance.hasAttentionWaitingForProject(2)).toBeTrue();
    expect(fixture.componentInstance.hasAttentionWaitingForProject(1)).toBeFalse();
  });

  it('one project agent session going active does not clear another still-waiting one (#450)', () => {
    const fixture = init();
    flushTree(1, tree());

    emitAppEvent({ type: 'consoleAttention', sessionId: '1-console-a', state: 'waiting' });
    emitAppEvent({ type: 'consoleAttention', sessionId: '1-console-b', state: 'waiting' });
    emitAppEvent({ type: 'consoleAttention', sessionId: '1-console-a', state: 'active' });

    expect(fixture.componentInstance.hasAttentionWaitingForProject(1)).toBeTrue();
  });

  it('a project row is marked waiting only by a project agent session that is still open (#884)', () => {
    const fixture = init();
    flushTree(1, tree());

    emitAppEvent({ type: 'consoleAttention', sessionId: '1-console-a', state: 'waiting' });
    emitAppEvent({ type: 'consoleAttention', sessionId: '1-console-b', state: 'waiting' });
    // SessionRegistry#close's own final `active` transition (#884) for a project
    // agent closed while waiting -- not a user-driven active event.
    emitAppEvent({ type: 'consoleAttention', sessionId: '1-console-a', state: 'active' });
    expect(fixture.componentInstance.hasAttentionWaitingForProject(1)).toBeTrue();

    emitAppEvent({ type: 'consoleAttention', sessionId: '1-console-b', state: 'active' });
    expect(fixture.componentInstance.hasAttentionWaitingForProject(1)).toBeFalse();
  });

  it('starting a new agent on an issue whose previous agent was closed while waiting shows not-waiting until the new session itself signals (#884)', () => {
    const fixture = init();
    flushTree(1, tree());

    emitAppEvent({ type: 'consoleAttention', sessionId: '1-4-main-slug', state: 'waiting' });
    expect(fixture.componentInstance.hasAttentionWaiting(1, 4)).toBeTrue();

    // SessionRegistry#close's own final `active` transition (#884), fired when the
    // agent is closed while still waiting.
    emitAppEvent({ type: 'consoleAttention', sessionId: '1-4-main-slug', state: 'active' });
    expect(fixture.componentInstance.hasAttentionWaiting(1, 4)).toBeFalse();

    // A brand-new session reusing the same deterministic id
    // (WorktreeCreationService#startSession) starts ACTIVE and emits nothing on its
    // own -- the dot must not flip back to waiting by itself.
    expect(fixture.componentInstance.hasAttentionWaiting(1, 4)).toBeFalse();

    emitAppEvent({ type: 'consoleAttention', sessionId: '1-4-main-slug', state: 'waiting', reason: 'quiet' });
    expect(fixture.componentInstance.hasAttentionWaiting(1, 4)).toBeTrue();
  });

  /** The header's rendered text with whitespace collapsed, e.g. "proj-a (3)". */
  function headerText(fixture: { nativeElement: HTMLElement }): string {
    const label = fixture.nativeElement.querySelector('.section-header .project-label') as HTMLElement;
    return label.textContent!.trim().replace(/\s+/g, ' ');
  }

  it('the project header shows the open-issue count after the name (#186)', () => {
    const fixture = init();
    flushTree(1, tree());
    fixture.detectChanges();

    // Open: initiative #1, child #2, standalone #4. Closed child #3 is not counted.
    expect(headerText(fixture)).toBe('proj-a (3)');
  });

  it('the count ignores the text filter and the opened-issues toggle (#186)', () => {
    const fixture = init();
    flushTree(1, tree());

    fixture.componentInstance.filterText = 'no row matches this';
    fixture.componentInstance.hideShipped = false;
    fixture.detectChanges();

    expect(headerText(fixture)).toBe('proj-a (3)');
  });

  it('the count updates when an issuesChanged event refreshes the tree (#186)', () => {
    const fixture = init();
    flushTree(1, tree());

    emitAppEvent({ type: 'issuesChanged', projectId: 1 });
    httpMock.expectOne('/api/projects/1/issues/tree').flush({ nodes: [
      ...tree(),
      { number: 5, title: 'New from GitHub', kind: 'TASK', state: 'OPEN', hasActiveBranch: false, labels: [], author: '', children: [] },
    ], github: GITHUB_OK });
    flushAgentSessions();
    fixture.detectChanges();

    expect(headerText(fixture)).toBe('proj-a (4)');
  });

  it('a project still cloning shows no count (#186)', () => {
    const cloning: Project = { ...PROJECT_A, status: 'CLONING' };
    const fixture = init([cloning]);
    flushTree(1, tree());
    fixture.detectChanges();

    expect(headerText(fixture)).toBe('proj-a');
    expect(fixture.nativeElement.querySelector('.section-header .issue-count')).toBeNull();
  });

  it('the pinned section\'s project name line carries no count (#186)', () => {
    const fixture = init();
    flushTree(1, tree());
    TestBed.inject(PinStore).toggle(1, 4);
    fixture.detectChanges();

    const pinnedName = fixture.nativeElement.querySelector('.project-name') as HTMLElement;
    expect(pinnedName.textContent!.trim()).toBe('proj-a');
  });

  // #886: the header "+" now offers the same agent/Shell picker the agent session
  // page's own tab strip "+" does (#757, #876), sharing AgentShellPickerComponent
  // rather than always starting the Settings default straight off (#180's original
  // behaviour). Whatever gets picked still only rides in `?new` -- the click mints
  // nothing here (#370): a session the engine has never attached to is missing from
  // the agent session page's open list, so handing one over by id would land the
  // user in some other agent session and strand the new one's worktree.

  it('with no installed agent known, the header "+" launches a shell directly, no picker (#886)', () => {
    const fixture = init();
    flushTree(1, tree());
    fixture.detectChanges();
    const navigate = spyOn(TestBed.inject(Router), 'navigate').and.resolveTo(true);
    const emitted: number[] = [];
    fixture.componentInstance.projectSelected.subscribe((id) => emitted.push(id));

    (fixture.nativeElement.querySelector('.section-header .new-agent-session .plus') as HTMLElement).click();

    expect(navigate).toHaveBeenCalledWith(['/projects', 1, 'console'], { queryParams: { new: 'shell' } });
    expect(fixture.nativeElement.querySelector('.agent-picker')).toBeNull();
    httpMock.expectNone({ method: 'POST', url: '/api/projects/1/console' });
    expect(emitted).toEqual([]);
  });

  it('with installed agents known, the header "+" opens a picker listing them plus Shell (#886)', () => {
    const fixture = init([PROJECT_A], [
      { id: 'claude', label: 'Claude' },
      { id: 'codex', label: 'Codex' },
    ]);
    flushTree(1, tree());
    fixture.detectChanges();

    (fixture.nativeElement.querySelector('.section-header .new-agent-session .plus') as HTMLElement).click();
    fixture.detectChanges();

    const options = Array.from(fixture.nativeElement.querySelectorAll('.agent-option')) as HTMLElement[];
    expect(options.map((o) => o.textContent!.trim())).toEqual(['Claude', 'Codex', 'Shell']);
  });

  it('choosing an agent from the header "+" picker navigates with that agent named in `new` (#886)', () => {
    const fixture = init([PROJECT_A], [
      { id: 'claude', label: 'Claude' },
      { id: 'codex', label: 'Codex' },
    ]);
    flushTree(1, tree());
    fixture.detectChanges();
    const navigate = spyOn(TestBed.inject(Router), 'navigate').and.resolveTo(true);

    (fixture.nativeElement.querySelector('.section-header .new-agent-session .plus') as HTMLElement).click();
    fixture.detectChanges();
    (Array.from(fixture.nativeElement.querySelectorAll('.agent-option'))[1] as HTMLElement).click();
    fixture.detectChanges();

    expect(navigate).toHaveBeenCalledWith(['/projects', 1, 'console'], { queryParams: { new: 'codex' } });
    expect(fixture.nativeElement.querySelector('.agent-picker')).toBeNull();
    httpMock.expectNone({ method: 'POST', url: '/api/projects/1/console' });
  });

  it('choosing Shell from the header "+" picker navigates with `new=shell` (#886)', () => {
    const fixture = init([PROJECT_A], [{ id: 'claude', label: 'Claude' }]);
    flushTree(1, tree());
    fixture.detectChanges();
    const navigate = spyOn(TestBed.inject(Router), 'navigate').and.resolveTo(true);

    (fixture.nativeElement.querySelector('.section-header .new-agent-session .plus') as HTMLElement).click();
    fixture.detectChanges();
    (fixture.nativeElement.querySelector('.shell-option') as HTMLElement).click();
    fixture.detectChanges();

    expect(navigate).toHaveBeenCalledWith(['/projects', 1, 'console'], { queryParams: { new: 'shell' } });
  });

  it('the header "+" picker is fixed to the viewport, not clipped by the sidebar\'s own scrolling container (#886)', () => {
    const fixture = init([PROJECT_A], [{ id: 'claude', label: 'Claude' }]);
    flushTree(1, tree());
    fixture.detectChanges();
    spyOn(TestBed.inject(Router), 'navigate').and.resolveTo(true);

    (fixture.nativeElement.querySelector('.section-header .new-agent-session .plus') as HTMLElement).click();
    fixture.detectChanges();

    const menu = fixture.nativeElement.querySelector('.agent-picker') as HTMLElement;
    expect(getComputedStyle(menu).position).toBe('fixed');
  });

  it('the header "+" asks for a new agent session even when the project already has some open (#370)', () => {
    const fixture = init();
    httpMock.expectOne('/api/projects/1/issues/tree').flush({ nodes: tree(), github: GITHUB_OK });
    // This project already has an open project-level agent session -- the case that used
    // to hand the user back into that existing agent session instead of a new one.
    httpMock.expectOne((req) => /\/api\/projects\/1\/consoles$/.test(req.url)).flush(['1-console-a1b2c3d4']);
    fixture.detectChanges();
    const navigate = spyOn(TestBed.inject(Router), 'navigate').and.resolveTo(true);

    (fixture.nativeElement.querySelector('.section-header .new-agent-session .plus') as HTMLElement).click();

    expect(navigate).toHaveBeenCalledWith(['/projects', 1, 'console'], { queryParams: { new: 'shell' } });
    httpMock.expectNone({ method: 'POST', url: '/api/projects/1/console' });
  });

  it('the "+" stays enabled -- opening is the agent session page\'s job now (#370)', () => {
    const fixture = init();
    flushTree(1, tree());
    fixture.detectChanges();
    spyOn(TestBed.inject(Router), 'navigate').and.resolveTo(true);

    const plus = fixture.nativeElement.querySelector('.section-header .new-agent-session .plus') as HTMLButtonElement;
    plus.click();
    fixture.detectChanges();

    expect(plus.disabled).toBeFalse();
  });

  it('a project-level agent session with no issue attached lights the project dot (#330)', () => {
    const fixture = init();
    httpMock.expectOne('/api/projects/1/issues/tree').flush({ nodes: tree(), github: GITHUB_OK });
    httpMock.expectOne((req) => /\/api\/projects\/1\/consoles$/.test(req.url)).flush(['1-console-a1b2c3d4']);

    expect(fixture.componentInstance.hasOpenAgentSessionForProject(1)).toBeTrue();
  });

  it('the legacy project-level agent session id shape lights the project dot (#330)', () => {
    const fixture = init();
    httpMock.expectOne('/api/projects/1/issues/tree').flush({ nodes: tree(), github: GITHUB_OK });
    httpMock.expectOne((req) => /\/api\/projects\/1\/consoles$/.test(req.url)).flush(['1-console']);

    expect(fixture.componentInstance.hasOpenAgentSessionForProject(1)).toBeTrue();
  });

  it('a project with no open agent session of either shape has no project dot (#330)', () => {
    const fixture = init();
    flushTree(1, tree());

    expect(fixture.componentInstance.hasOpenAgentSessionForProject(1)).toBeFalse();
  });

  it('a project-level agent session in one project does not light another project\'s dot (#330)', () => {
    const fixture = init([PROJECT_A, PROJECT_B]);
    httpMock.expectOne('/api/projects/1/issues/tree').flush({ nodes: tree(), github: GITHUB_OK });
    httpMock.expectOne('/api/projects/2/issues/tree').flush({ nodes: tree(), github: GITHUB_OK });
    httpMock.expectOne((req) => /\/api\/projects\/1\/consoles$/.test(req.url)).flush(['1-console-a1b2c3d4']);
    httpMock.expectOne((req) => /\/api\/projects\/2\/consoles$/.test(req.url)).flush([]);

    expect(fixture.componentInstance.hasOpenAgentSessionForProject(1)).toBeTrue();
    expect(fixture.componentInstance.hasOpenAgentSessionForProject(2)).toBeFalse();
  });

  it('an issue-attached agent session alone does not light the project dot (#330)', () => {
    const fixture = init();
    httpMock.expectOne('/api/projects/1/issues/tree').flush({ nodes: tree(), github: GITHUB_OK });
    httpMock.expectOne((req) => /\/api\/projects\/1\/consoles$/.test(req.url)).flush(['1-2-fix-bug']);

    expect(fixture.componentInstance.hasOpenAgentSession(1, 2)).toBeTrue();
    expect(fixture.componentInstance.hasOpenAgentSessionForProject(1)).toBeFalse();
  });

  it('a project that is not READY has no "+" (#180)', () => {
    const cloning: Project = { ...PROJECT_A, status: 'CLONING' };
    const fixture = init([cloning]);
    flushTree(1, tree());
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector('.section-header .new-agent-session')).toBeNull();
  });

  it('the project name is not indented further than an issue row (#85)', () => {
    const fixture = init();
    flushTree(1, tree());
    fixture.detectChanges();

    const header = fixture.nativeElement.querySelector('.section-header') as HTMLElement;
    const row = fixture.nativeElement.querySelector('.row') as HTMLElement;
    const left = (el: HTMLElement) => parseFloat(getComputedStyle(el).paddingLeft);
    expect(left(header)).toBeLessThanOrEqual(left(row));
  });

  it('popOutProject opens the current route with focus=1 when the project is currently active (#286)', () => {
    const fixture = init();
    flushTree(1, tree());
    const router = TestBed.inject(Router);
    spyOnProperty(router, 'url', 'get').and.returnValue('/projects/1/issues/4?session=abc');
    fixture.componentInstance.selected = { projectId: 1, issueNumber: 4 };
    const openSpy = spyOn(window, 'open');

    fixture.componentInstance.popOutProject(1, new Event('click'));

    expect(openSpy).toHaveBeenCalledWith('/projects/1/issues/4?session=abc&focus=1', '_blank');
  });

  it("popOutProject falls back to the project's base route when it is not the active project (#286)", () => {
    const fixture = init([PROJECT_A, PROJECT_B]);
    httpMock.expectOne('/api/projects/1/issues/tree').flush({ nodes: tree(), github: GITHUB_OK });
    httpMock.expectOne('/api/projects/2/issues/tree').flush({ nodes: tree(), github: GITHUB_OK });
    flushAgentSessions();
    fixture.componentInstance.selected = { projectId: 1, issueNumber: 4 };
    const openSpy = spyOn(window, 'open');

    fixture.componentInstance.popOutProject(2, new Event('click'));

    expect(openSpy).toHaveBeenCalledWith('/projects/2/issues?focus=1', '_blank');
  });

  it('clicking the pop-out control does not select the project (#286)', () => {
    const fixture = init();
    flushTree(1, tree());
    fixture.detectChanges();
    spyOn(window, 'open');
    const emitted: number[] = [];
    fixture.componentInstance.projectSelected.subscribe((id) => emitted.push(id));

    (fixture.nativeElement.querySelector('.section-header .pop-out') as HTMLElement).click();

    expect(emitted).toEqual([]);
  });

  it('dragging a project section reorders it immediately and persists the new order (#541)', () => {
    const fixture = init([PROJECT_A, PROJECT_B]);
    httpMock.expectOne('/api/projects/1/issues/tree').flush({ nodes: tree(), github: GITHUB_OK });
    httpMock.expectOne('/api/projects/2/issues/tree').flush({ nodes: tree(), github: GITHUB_OK });
    flushAgentSessions();

    fixture.componentInstance.onProjectSectionDrop({ previousIndex: 0, currentIndex: 1 } as unknown as CdkDragDrop<Section[]>);

    expect(fixture.componentInstance.projectSections.map((s) => s.project.id)).toEqual([2, 1]);
    httpMock.expectOne('/api/projects/order').flush(null);
  });

  it('dropping a project section back on its own position is a no-op (#541)', () => {
    const fixture = init([PROJECT_A, PROJECT_B]);
    httpMock.expectOne('/api/projects/1/issues/tree').flush({ nodes: tree(), github: GITHUB_OK });
    httpMock.expectOne('/api/projects/2/issues/tree').flush({ nodes: tree(), github: GITHUB_OK });
    flushAgentSessions();

    fixture.componentInstance.onProjectSectionDrop({ previousIndex: 0, currentIndex: 0 } as unknown as CdkDragDrop<Section[]>);

    expect(fixture.componentInstance.projectSections.map((s) => s.project.id)).toEqual([1, 2]);
    httpMock.expectNone('/api/projects/order');
  });

  it('a failed persist reloads to fall back to whatever order the server actually kept (#541)', () => {
    const fixture = init([PROJECT_A, PROJECT_B]);
    httpMock.expectOne('/api/projects/1/issues/tree').flush({ nodes: tree(), github: GITHUB_OK });
    httpMock.expectOne('/api/projects/2/issues/tree').flush({ nodes: tree(), github: GITHUB_OK });
    flushAgentSessions();

    fixture.componentInstance.onProjectSectionDrop({ previousIndex: 0, currentIndex: 1 } as unknown as CdkDragDrop<Section[]>);
    httpMock.expectOne('/api/projects/order').error(new ProgressEvent('network error'));

    httpMock.expectOne('/api/projects').flush([PROJECT_A, PROJECT_B]);
    flushTree(1, tree());
    httpMock.expectOne('/api/projects/2/issues/tree').flush({ nodes: tree(), github: GITHUB_OK });
    flushAgentSessions();
    expect(fixture.componentInstance.projectSections.map((s) => s.project.id)).toEqual([1, 2]);
  });

  it('a focused project only loads and renders that one project, never fetching another (#286)', () => {
    const fixture = TestBed.createComponent(SidenavComponent);
    fixture.componentInstance.focusedProjectId = 2;
    fixture.detectChanges();

    httpMock.expectOne('/api/projects').flush([PROJECT_A, PROJECT_B]);
    httpMock.expectOne('/api/projects/2/issues/tree').flush({ nodes: tree(), github: GITHUB_OK });
    flushAgentSessions();
    httpMock.expectOne('/api/usage').flush(EMPTY_USAGE);
    httpMock.expectOne('/api/agents/installed').flush({ installed: [] });

    httpMock.expectNone('/api/projects/1/issues/tree');
    expect(fixture.componentInstance.projectSections.map((s) => s.project.id)).toEqual([2]);
  });

  describe('per-row labels popup (#963)', () => {
    function labeledTree(): TreeNode[] {
      return [
        { number: 4, title: 'Standalone', kind: 'TASK', state: 'OPEN', hasActiveBranch: false, labels: ['bug'], author: '', children: [] },
      ];
    }

    function rowFor(fixture: { nativeElement: HTMLElement }, issueNumber: number): HTMLElement {
      return fixture.nativeElement.querySelector(`a.row[data-issue-number="${issueNumber}"]`) as HTMLElement;
    }

    it('clicking "Labels" in the kebab menu opens a popup listing every repo label, checked for the ones the issue already carries', () => {
      const fixture = init();
      flushTree(1, labeledTree());
      fixture.detectChanges();

      (rowFor(fixture, 4).querySelector('.kebab') as HTMLElement).click();
      fixture.detectChanges();
      const labelsItem = Array.from(rowFor(fixture, 4).querySelectorAll('.menu button')).find(
        (button) => button.textContent?.trim() === 'Labels',
      ) as HTMLElement;
      labelsItem.click();
      fixture.detectChanges();
      httpMock
        .expectOne('/api/projects/1/issues/labels')
        .flush([
          { name: 'bug', color: 'd73a4a' },
          { name: 'enhancement', color: 'a2eeef' },
        ]);
      fixture.detectChanges();

      const options = Array.from(rowFor(fixture, 4).querySelectorAll('.picker .picker-option')) as HTMLLabelElement[];
      expect(options.map((o) => o.textContent?.trim())).toEqual(['bug', 'enhancement']);
      expect((options[0].querySelector('input') as HTMLInputElement).checked).toBeTrue();
      expect((options[1].querySelector('input') as HTMLInputElement).checked).toBeFalse();
    });

    it('the row popup anchors to the right edge of its menu-wrap so it opens leftward inside the sidebar (#975)', () => {
      const fixture = init();
      flushTree(1, labeledTree());
      fixture.componentInstance.openLabelAssign(1, 4, new Event('click'));
      httpMock.expectOne('/api/projects/1/issues/labels').flush([{ name: 'bug', color: 'd73a4a' }]);
      fixture.detectChanges();

      const picker = rowFor(fixture, 4).querySelector('.menu-wrap .picker') as HTMLElement;
      expect(picker).not.toBeNull();
      const wrap = rowFor(fixture, 4).querySelector('.menu-wrap') as HTMLElement;
      expect(getComputedStyle(picker).position).toBe('absolute');
      // Right edges coincide: the popup grows leftward from the kebab, not off the sidebar.
      expect(picker.getBoundingClientRect().right).toBeCloseTo(wrap.getBoundingClientRect().right, 0);
    });

    it('opening the popup a second time on the same row closes it without fetching again', () => {
      const fixture = init();
      flushTree(1, labeledTree());
      fixture.componentInstance.openLabelAssign(1, 4, new Event('click'));
      httpMock.expectOne('/api/projects/1/issues/labels').flush([{ name: 'bug', color: 'd73a4a' }]);

      fixture.componentInstance.openLabelAssign(1, 4, new Event('click'));

      expect(fixture.componentInstance.isLabelAssignOpen(1, 4)).toBeFalse();
      httpMock.expectNone('/api/projects/1/issues/labels');
    });

    it('a failed label fetch shows an inline error instead of leaving the popup blank', () => {
      const fixture = init();
      flushTree(1, labeledTree());
      fixture.componentInstance.openLabelAssign(1, 4, new Event('click'));

      httpMock.expectOne('/api/projects/1/issues/labels').error(new ProgressEvent('network error'));

      expect(fixture.componentInstance.labelsLoading).toBeFalse();
      expect(fixture.componentInstance.labelsError).toBeTruthy();
    });

    it("toggling a label the issue doesn't carry adds it, and the row's shown labels update on success", () => {
      const fixture = init();
      flushTree(1, labeledTree());
      const node = fixture.componentInstance.mainNodesFor(fixture.componentInstance.projectSections[0])[0];
      fixture.componentInstance.openLabelAssign(1, 4, new Event('click'));
      httpMock.expectOne('/api/projects/1/issues/labels').flush([
        { name: 'bug', color: 'd73a4a' },
        { name: 'enhancement', color: 'a2eeef' },
      ]);

      fixture.componentInstance.toggleIssueLabel(1, node, 'enhancement', new Event('change'));

      expect(fixture.componentInstance.isLabelPending('enhancement')).toBeTrue();
      const req = httpMock.expectOne('/api/projects/1/issues/4/labels');
      expect(req.request.method).toBe('PATCH');
      expect(req.request.body).toEqual({ add: ['enhancement'], remove: [] });
      req.flush({ number: 4, title: 'Standalone', state: 'OPEN', labels: ['bug', 'enhancement'], body: '', createdAt: '', updatedAt: '' });

      expect(node.labels).toEqual(['bug', 'enhancement']);
      expect(fixture.componentInstance.isLabelPending('enhancement')).toBeFalse();
    });

    it('toggling a label the issue already carries removes it', () => {
      const fixture = init();
      flushTree(1, labeledTree());
      const node = fixture.componentInstance.mainNodesFor(fixture.componentInstance.projectSections[0])[0];
      fixture.componentInstance.openLabelAssign(1, 4, new Event('click'));
      httpMock.expectOne('/api/projects/1/issues/labels').flush([{ name: 'bug', color: 'd73a4a' }]);

      fixture.componentInstance.toggleIssueLabel(1, node, 'bug', new Event('change'));

      const req = httpMock.expectOne('/api/projects/1/issues/4/labels');
      expect(req.request.body).toEqual({ add: [], remove: ['bug'] });
      req.flush({ number: 4, title: 'Standalone', state: 'OPEN', labels: [], body: '', createdAt: '', updatedAt: '' });

      expect(node.labels).toEqual([]);
    });

    it("a second toggle of the same label while the first is still in flight is ignored, so the two never race", () => {
      const fixture = init();
      flushTree(1, labeledTree());
      const node = fixture.componentInstance.mainNodesFor(fixture.componentInstance.projectSections[0])[0];
      fixture.componentInstance.openLabelAssign(1, 4, new Event('click'));
      httpMock.expectOne('/api/projects/1/issues/labels').flush([{ name: 'bug', color: 'd73a4a' }]);

      fixture.componentInstance.toggleIssueLabel(1, node, 'bug', new Event('change'));
      fixture.componentInstance.toggleIssueLabel(1, node, 'bug', new Event('change'));

      httpMock.expectOne('/api/projects/1/issues/4/labels').flush({
        number: 4,
        title: 'Standalone',
        state: 'OPEN',
        labels: [],
        body: '',
        createdAt: '',
        updatedAt: '',
      });
    });
  });

  describe('active workspace (#937)', () => {
    function sectionIds(fixture: { nativeElement: HTMLElement }): string[] {
      return Array.from(fixture.nativeElement.querySelectorAll('.section-header .project-label')).map(
        (el) => el.getAttribute('title')!,
      );
    }

    it('lists every project with no workspace, and only the workspace\'s projects with one', () => {
      visibleProjectIds.set([2]);
      const fixture = init([PROJECT_A, PROJECT_B]);
      // Only project 2's tree is ever requested (#286's pattern): verify() in
      // afterEach would flag project 1's if it were.
      flushTree(2, tree());
      fixture.detectChanges();

      expect(sectionIds(fixture)).toEqual(['proj-b']);
    });

    it('re-narrows as soon as the workspace changes, without waiting for refresh()', () => {
      const fixture = init([PROJECT_A, PROJECT_B]);
      flushTree(1, tree());
      flushTree(2, tree());
      fixture.detectChanges();
      expect(sectionIds(fixture)).toEqual(['proj-a', 'proj-b']);

      visibleProjectIds.set([1]);
      fixture.detectChanges();
      httpMock.expectOne('/api/projects').flush([PROJECT_A, PROJECT_B]);
      flushTree(1, tree());
      fixture.detectChanges();
      expect(sectionIds(fixture)).toEqual(['proj-a']);

      visibleProjectIds.set(null);
      fixture.detectChanges();
      httpMock.expectOne('/api/projects').flush([PROJECT_A, PROJECT_B]);
      flushTree(1, tree());
      flushTree(2, tree());
      fixture.detectChanges();
      expect(sectionIds(fixture)).toEqual(['proj-a', 'proj-b']);
    });

    it('the focused-window narrowing still applies on top of the workspace', () => {
      visibleProjectIds.set([1, 2]);
      const fixture = TestBed.createComponent(SidenavComponent);
      fixture.componentInstance.focusedProjectId = 2;
      fixture.detectChanges();
      httpMock.expectOne('/api/projects').flush([PROJECT_A, PROJECT_B]);
      httpMock.expectOne('/api/usage').flush(EMPTY_USAGE);
      httpMock.expectOne('/api/agents/installed').flush({ installed: [] });
      flushTree(2, tree());
      fixture.detectChanges();

      expect(sectionIds(fixture)).toEqual(['proj-b']);
    });

    it('a project created while in a workspace does not appear until the workspace is edited', () => {
      visibleProjectIds.set([1]);
      const fixture = init([PROJECT_A]);
      flushTree(1, tree());
      fixture.detectChanges();

      // The engine's projectCreated broadcast for a project outside the workspace is
      // no reason to reload: the reload could not list it.
      emitAppEvent({ type: 'projectCreated', projectId: 2 });
      httpMock.expectNone('/api/projects');
      expect(sectionIds(fixture)).toEqual(['proj-a']);

      visibleProjectIds.set([1, 2]);
      fixture.detectChanges();
      httpMock.expectOne('/api/projects').flush([PROJECT_A, PROJECT_B]);
      flushTree(1, tree());
      flushTree(2, tree());
      fixture.detectChanges();
      expect(sectionIds(fixture)).toEqual(['proj-a', 'proj-b']);
    });

    it('a page for a project outside the workspace still renders, with the list narrowed', () => {
      visibleProjectIds.set([1]);
      const fixture = TestBed.createComponent(SidenavComponent);
      // AppComponent binds the open project off the URL (#309) whatever the workspace.
      fixture.componentInstance.selectedProject = 2;
      fixture.detectChanges();
      httpMock.expectOne('/api/projects').flush([PROJECT_A, PROJECT_B]);
      httpMock.expectOne('/api/usage').flush(EMPTY_USAGE);
      httpMock.expectOne('/api/agents/installed').flush({ installed: [] });
      flushTree(1, tree());
      fixture.detectChanges();

      expect(sectionIds(fixture)).toEqual(['proj-a']);
      expect(fixture.componentInstance.selectedProject).toBe(2);
    });
  });

  describe('per-workspace filters (#938)', () => {
    function filterInput(fixture: { nativeElement: HTMLElement }): HTMLInputElement {
      return fixture.nativeElement.querySelector('.filter-input') as HTMLInputElement;
    }
    function hideShippedBox(fixture: { nativeElement: HTMLElement }): HTMLInputElement {
      return fixture.nativeElement.querySelector('.opened-toggle input') as HTMLInputElement;
    }

    it('shows the active workspace\'s saved filters, saves changes to it, and swaps on switch', fakeAsync(() => {
      const store = TestBed.inject(WorkspaceStore);
      const a = store.create('A', [1]);
      store.updateFilters(a.id, { filterText: 'alpha', hideShipped: false });
      const b = store.create('B', [1]);
      store.updateFilters(b.id, { filterText: 'beta' });

      activeWorkspaceId.set(a.id);
      const fixture = init();
      flushTree(1, tree());
      fixture.detectChanges();
      tick();
      fixture.detectChanges();
      expect(fixture.componentInstance.filterText).toBe('alpha');
      expect(fixture.componentInstance.hideShipped).toBeFalse();
      expect(filterInput(fixture).value).toBe('alpha');
      expect(hideShippedBox(fixture).checked).toBeFalse();

      // Typing saves as you type; toggling saves too.
      filterInput(fixture).value = 'alpha two';
      filterInput(fixture).dispatchEvent(new Event('input'));
      hideShippedBox(fixture).click();
      fixture.detectChanges();
      expect(store.get(a.id)).toEqual(jasmine.objectContaining({ filterText: 'alpha two', hideShipped: true }));
      expect(store.get(b.id)).toEqual(jasmine.objectContaining({ filterText: 'beta', hideShipped: true }));

      // Switching to B shows B's values.
      activeWorkspaceId.set(b.id);
      fixture.detectChanges();
      tick();
      fixture.detectChanges();
      expect(fixture.componentInstance.filterText).toBe('beta');
      expect(fixture.componentInstance.hideShipped).toBeTrue();
      expect(filterInput(fixture).value).toBe('beta');

      // Back to all projects: its own set (#1029), still the defaults here, and changes
      // save to that set rather than either workspace.
      activeWorkspaceId.set(null);
      fixture.detectChanges();
      tick();
      fixture.detectChanges();
      expect(fixture.componentInstance.filterText).toBe('');
      expect(fixture.componentInstance.hideShipped).toBeTrue();
      filterInput(fixture).value = 'loose';
      filterInput(fixture).dispatchEvent(new Event('input'));
      hideShippedBox(fixture).click();
      fixture.detectChanges();
      expect(fixture.componentInstance.filterText).toBe('loose');
      expect(fixture.componentInstance.hideShipped).toBeFalse();
      expect(TestBed.inject(SidenavFilterStore).get()).toEqual(jasmine.objectContaining({ filterText: 'loose', hideShipped: false }));
      expect(store.get(a.id)).toEqual(jasmine.objectContaining({ filterText: 'alpha two', hideShipped: true }));
      expect(store.get(b.id)).toEqual(jasmine.objectContaining({ filterText: 'beta', hideShipped: true }));
    }));

    it('a new workspace starts with an empty filter and hide-shipped on', fakeAsync(() => {
      const store = TestBed.inject(WorkspaceStore);
      const fixture = init();
      flushTree(1, tree());
      fixture.componentInstance.filterText = 'loose';
      fixture.componentInstance.hideShipped = false;

      const fresh = store.create('Fresh', [1]);
      expect(fresh).toEqual(jasmine.objectContaining({ filterText: '', hideShipped: true }));
      activeWorkspaceId.set(fresh.id);
      fixture.detectChanges();
      tick();
      fixture.detectChanges();
      expect(fixture.componentInstance.filterText).toBe('');
      expect(fixture.componentInstance.hideShipped).toBeTrue();
    }));

    it('a ws id naming no stored workspace behaves like no workspace', fakeAsync(() => {
      activeWorkspaceId.set('gone');
      const fixture = init();
      flushTree(1, tree());
      fixture.detectChanges();
      tick();
      fixture.componentInstance.filterText = 'x';
      expect(fixture.componentInstance.filterText).toBe('x');
      expect(TestBed.inject(WorkspaceStore).list()).toEqual([]);
    }));
  });

  describe('filters survive a reload (#1029)', () => {
    it('with no workspace: all five filters are saved to localStorage as they change', fakeAsync(() => {
      const fixture = init();
      flushTree(1, tree());
      const c = fixture.componentInstance;
      c.filterText = 'child';
      c.hideShipped = false;
      c.toggleAuthor('octo');
      c.toggleLabel('bug');
      c.toggleHideLabel('wontfix');
      // A fresh store reads localStorage, as a reload would.
      expect(new SidenavFilterStore().get()).toEqual({
        filterText: 'child',
        hideShipped: false,
        filterAuthors: ['octo'],
        filterLabels: ['bug'],
        hideLabels: ['wontfix'],
      });
    }));

    it('with no workspace: a fresh sidenav starts with the saved filters', fakeAsync(() => {
      localStorage.setItem(
        'locklane.sidenavFilters',
        JSON.stringify({ filterText: 'child', hideShipped: false, filterAuthors: ['octo'], filterLabels: ['bug'], hideLabels: ['wontfix'] }),
      );
      const fixture = init();
      flushTree(1, tree());
      fixture.detectChanges();
      tick();
      const c = fixture.componentInstance;
      expect(c.filterText).toBe('child');
      expect(c.hideShipped).toBeFalse();
      expect(c.filterAuthors).toEqual(['octo']);
      expect(c.filterLabels).toEqual(['bug']);
      expect(c.hideLabels).toEqual(['wontfix']);
    }));

    it('a workspace keeps its own author and label filters, independent of "all projects"', fakeAsync(() => {
      const store = TestBed.inject(WorkspaceStore);
      const ws = store.create('A', [1]);
      store.updateFilters(ws.id, { filterAuthors: ['ws-author'], hideLabels: ['ws-hidden'] });
      TestBed.inject(SidenavFilterStore).update({ filterLabels: ['all-label'] });

      activeWorkspaceId.set(ws.id);
      const fixture = init();
      flushTree(1, tree());
      fixture.detectChanges();
      tick();
      const c = fixture.componentInstance;
      expect(c.filterAuthors).toEqual(['ws-author']);
      expect(c.filterLabels).toEqual([]);
      expect(c.hideLabels).toEqual(['ws-hidden']);

      // Ticking a label in the workspace saves to the workspace only.
      c.toggleLabel('ws-hidden');
      expect(store.get(ws.id)).toEqual(jasmine.objectContaining({ filterLabels: ['ws-hidden'], hideLabels: [] }));
      expect(TestBed.inject(SidenavFilterStore).get().filterLabels).toEqual(['all-label']);

      // Switching to all projects swaps in its own set.
      activeWorkspaceId.set(null);
      fixture.detectChanges();
      tick();
      expect(c.filterAuthors).toEqual([]);
      expect(c.filterLabels).toEqual(['all-label']);
      expect(c.hideLabels).toEqual([]);
    }));
  });
});
