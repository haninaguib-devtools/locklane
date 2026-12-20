import { fakeAsync, TestBed, tick } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { Location } from '@angular/common';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter, Router } from '@angular/router';
import { provideServiceWorker } from '@angular/service-worker';
import { AppComponent } from './app.component';
import { AuthService } from './services/auth.service';
import { EventsService } from './services/events.service';
import { SidenavComponent } from './components/sidenav/sidenav.component';
import { ProjectSummaryComponent } from './components/project-summary/project-summary.component';
import { Project } from './models/issue.model';
import { UsageSnapshot } from './models/usage.model';
import { OpenProjectAgentSession } from './services/project-agent-session.service';
import { routes } from './app.routes';

// Session ids ("<projectId>-console[-<hex>]"), "<repo>-console-<hex>" worktree directories, the
// /console and /consoles REST paths and the 'console' route segment below keep their persisted and
// on-the-wire shape: compatibility surfaces kept under ADR-112 (#766 renamed only the identifiers).

describe('AppComponent', () => {

  const GITHUB_OK = { failing: false, failure: null, lastSuccessAt: null };
  let httpMock: HttpTestingController;

  const PROJECT: Project = {
    id: 1,
    name: 'proj',
    gitUrl: 'url',
    workareaPath: '/tmp/proj',
    defaultBranch: 'main',
    accentColor: null,
    template: null,
    status: 'READY',
    createdAt: '',
  };

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [AppComponent],
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideRouter(routes),
        // The update banner (#273) injects SwUpdate, which -- unlike most Angular
        // services -- isn't providedIn: 'root'; it only exists once
        // provideServiceWorker registers it, the same way app.config.ts does for the
        // real app. Disabled here since there is no real service worker in tests.
        provideServiceWorker('ngsw-worker.js', { enabled: false }),
      ],
    }).compileComponents();
    httpMock = TestBed.inject(HttpTestingController);
  });

  // The usage widget (#137) keeps polling /api/usage on its own timer for as long as
  // it's mounted -- fakeAsync's tick() calls elsewhere in these tests can fast-forward
  // that timer, so a poll this test never asked about may still be outstanding. Drain
  // it here rather than asserting on it in every unrelated test. The sidenav's own
  // "+" picker (#886) fetches installed agents on its own `ngOnInit` the same way --
  // DefaultAgentStore's own once-per-load guard means this and the agent session
  // page's own fetch of the same thing never double up, but a test that never reaches
  // that page still owes the sidenav's fetch a response.
  afterEach(() => {
    httpMock.match('/api/usage').forEach((request) => request.flush(EMPTY_USAGE));
    httpMock.match('/api/agents/installed').forEach((request) => request.flush({ installed: [] }));
    httpMock.verify();
  });

  /**
   * Logs the injected AuthService in synchronously, via a flushed fake response.
   * `role` (#240) drives {@link AuthService.isAdmin} -- omitted, the login response
   * carries no role at all, exactly like every pre-#240 test in this file.
   */
  function logIn(role?: string): void {
    TestBed.inject(AuthService).login('someone', 'password').subscribe();
    httpMock.expectOne('/api/auth/login').flush(role ? { role } : null);
  }

  /**
   * Navigates straight to the project's own summary route -- '/' no longer
   * redirects there (#197; #43's guard is gone), so tests that just want a
   * project selected with no issue reach that state directly, the same way
   * every other direct-URL-load test in this file already does.
   */
  function navigateToProjectSummary(): void {
    TestBed.inject(Router).navigateByUrl('/projects/1/issues');
    tick();
  }

  /**
   * The header's app-agent-session-indicator fetches these per project on every init
   * (#32, #290) -- one call per id in `projectIds`, defaulting to just the
   * fixture PROJECT most tests use. The sidenav also fetches the same agent sessions
   * list, to drive its own open-agent-session dot (#108), so there are two requests
   * for that endpoint once the sidenav is present.
   */
  function flushAgentSessionIndicator(projectIds: number[] = [1]): void {
    for (const projectId of projectIds) {
      httpMock.match(`/api/projects/${projectId}/consoles`).forEach((request) => request.flush([]));
      httpMock.expectOne(`/api/projects/${projectId}/issues`).flush([]);
      // #449: the widget also reads each project's open project-agent-session
      // sessions directly, to source a project agent session's row from the same
      // place the tab strip gets its text.
      httpMock.match(`/api/projects/${projectId}/console/sessions`).forEach((request) => request.flush([]));
    }
  }

  const EMPTY_USAGE: UsageSnapshot = {
    providers: [],
    updatedAt: new Date().toISOString(),
  };

  /** The sidenav's usage widget (#137) fetches once on its own `ngOnInit`, whenever the sidenav mounts. */
  function flushUsageWidget(): void {
    httpMock.expectOne('/api/usage').flush(EMPTY_USAGE);
  }

  /**
   * The sidenav fetches its own project list and each project's tree (#44). Both
   * callers of this helper load an issue directly from the initial route, so
   * MainContentComponent is already mounted in the same change-detection pass and
   * fires its own project-list fetch (#96) alongside the sidenav's -- two requests
   * for the same URL, not one. It also fires the installed-agents fetch on its own
   * `ngOnInit` (#698), same as the project summary's, via `.match()` since a caller
   * further down its own test may already have consumed that one-shot fetch from an
   * earlier mount in the same test.
   */
  function flushSidenav(): void {
    // sidenav + main-content's own project-list fetch + the header's
    // app-agent-session-indicator (#290), all mounted in the same pass.
    const lists = httpMock.match('/api/projects');
    expect(lists.length).toBe(3);
    lists.forEach((request) => request.flush([PROJECT]));
    httpMock.expectOne('/api/projects/1/issues/tree').flush({ nodes: [], github: GITHUB_OK });
    flushUsageWidget();
    httpMock
      .match('/api/agents/installed')
      .forEach((request) => request.flush({ installed: [{ id: 'claude', label: 'Claude' }] }));
  }

  /**
   * The same two fetches, when more than one component is asking for them in the
   * same change-detection pass: with no issue selected the project summary (#85)
   * repeats the sidenav's project-list and tree calls to derive its own counts, so
   * `expectOne` would see two of each.
   */
  function flushSidenavAndSummary(): void {
    // sidenav + project-summary/overview's own project-list fetch + the header's
    // app-agent-session-indicator (#290), all mounted in the same pass.
    const lists = httpMock.match('/api/projects');
    expect(lists.length).toBe(3);
    lists.forEach((request) => request.flush([PROJECT]));
    const trees = httpMock.match('/api/projects/1/issues/tree');
    expect(trees.length).toBe(2);
    trees.forEach((request) => request.flush({ nodes: [], github: GITHUB_OK }));
    flushUsageWidget();
    // The project summary's "Open agent" button (#221, #695) fetches the installed
    // agents once, on its own `ngOnInit`, whenever the summary (not the overview page,
    // #197) is what mounted.
    httpMock
      .match('/api/agents/installed')
      .forEach((request) => request.flush({ installed: [{ id: 'claude', label: 'Claude' }] }));
  }

  /**
   * The project summary's own agent session button (#221) fetches the project's open
   * agent sessions once it learns the project is READY -- only once flushSidenavAndSummary
   * has resolved that project-list fetch. The header's own agent session indicator now
   * reads the same endpoint for its project-agent-session rows (#449), so this flushes
   * every pending request to it with the same data, whichever of the two (or
   * both) are outstanding at call time. The summary's past-sessions column (#752)
   * fetches alongside it, gated behind the same READY check, so this flushes that
   * too.
   */
  function flushProjectAgentSessions(sessions: OpenProjectAgentSession[] = []): void {
    httpMock.match('/api/projects/1/console/sessions').forEach((request) => request.flush(sessions));
    httpMock.match('/api/projects/1/console/resume-sessions').forEach((request) => request.flush([]));
  }

  /**
   * The project summary's own shells button (#745) fetches this project's open
   * shells as soon as it learns the project is READY -- inside the same
   * `/api/projects` subscribe callback {@link flushSidenavAndSummary} resolves, so
   * (unlike the worktree list's own fetch of the same endpoint, gated behind
   * {@link flushProjectWorktrees} needing a further render pass) this request is
   * already pending by the time {@link flushProjectAgentSessions} is.
   */
  function flushProjectShells(): void {
    httpMock.match('/api/shells').forEach((request) => request.flush([]));
  }

  /**
   * The project summary's worktree list (#320) fetches this project's worktrees
   * once it learns the project is READY -- the same gate as
   * {@link flushProjectAgentSessions}, so every caller of that flushes this
   * immediately afterward too.
   */
  function flushProjectWorktrees(): void {
    httpMock.expectOne('/api/projects/1/worktrees').flush([]);
    httpMock.match('/api/shells').forEach((request) => request.flush([]));
  }

  function flushIssue(number: number): void {
    httpMock.expectOne(`/api/projects/1/issues/${number}`).flush({
      number,
      title: 'T',
      state: 'OPEN',
      labels: [],
      body: '',
      createdAt: '',
      updatedAt: '',
    });
    httpMock.expectOne(`/api/projects/1/issues/${number}/detail`).flush({
      number,
      recordPath: null,
      checks: { passing: 0, failing: 0, pending: 0, runs: [] },
      branch: null,
      prNumber: null,
      prState: null,
      prDraft: false,
      flowSteps: [],
    });
    // MainContentComponent's own project-list fetch, to derive the overview tab's
    // GitHub links (#96). Usually a fresh request here, but when the issue was
    // already selected on the initial route, MainContentComponent mounted in the
    // same change-detection pass as the sidenav and flushSidenav() already
    // flushed it alongside the sidenav's own -- so 0 or 1, never asserted at 1.
    httpMock.match('/api/projects').forEach((request) => request.flush([PROJECT]));
    httpMock.expectOne(`/api/projects/1/issues/${number}/resume-sessions`).flush([]);
    httpMock.expectOne(`/api/projects/1/issues/${number}/worktrees`).flush([]);
    // MainContentComponent's own shell tabs (#876) fetch alongside the worktrees.
    httpMock.expectOne('/api/shells').flush([]);
  }

  it('should create the app', () => {
    const fixture = TestBed.createComponent(AppComponent);
    expect(fixture.componentInstance).toBeTruthy();
  });

  it('shows only the login screen when not authenticated', fakeAsync(() => {
    // Not logged in -- AppComponent's login/shell split is independent of
    // routing, so nothing here ever calls the backend.
    TestBed.inject(Router).navigateByUrl('/');
    tick();

    const fixture = TestBed.createComponent(AppComponent);
    fixture.detectChanges();

    const compiled = fixture.nativeElement as HTMLElement;
    expect(compiled.querySelector('app-login')).toBeTruthy();
    expect(compiled.querySelector('.shell')).toBeFalsy();
  }));

  it('renders the overview page at "/" instead of redirecting into the first project (#197)', fakeAsync(() => {
    logIn();
    TestBed.inject(Router).navigateByUrl('/');
    tick();

    const fixture = TestBed.createComponent(AppComponent);
    fixture.detectChanges();
    // The sidenav and app-overview each fetch the project list and its tree
    // independently (#44, #197) -- the same shape flushSidenavAndSummary()
    // already handles for the sidenav/project-summary pair. The header's
    // app-agent-session-indicator now mounts unconditionally too (#290), independent
    // of whether a project is selected, which '/' never has.
    flushSidenavAndSummary();
    flushAgentSessionIndicator();
    fixture.detectChanges();

    expect(TestBed.inject(Router).url).toBe('/');
    const compiled = fixture.nativeElement as HTMLElement;
    expect(compiled.querySelector('app-overview')).toBeTruthy();
    expect(compiled.querySelector('app-project-summary')).toBeFalsy();
    // No project open in this window (#309) -- the header stays plain.
    expect(compiled.querySelector('.brand')?.textContent?.trim()).toBe('LockLane');
  }));

  it('shows the zero-project empty state at "/" when logged in with no projects (#197, #227)', fakeAsync(() => {
    logIn();
    TestBed.inject(Router).navigateByUrl('/');
    tick();

    const fixture = TestBed.createComponent(AppComponent);
    fixture.detectChanges();
    // sidenav + app-overview + the header's app-agent-session-indicator (#290), all
    // mounted in the same pass; zero projects means the indicator has nothing
    // further to fetch.
    const lists = httpMock.match('/api/projects');
    expect(lists.length).toBe(3);
    lists.forEach((request) => request.flush([]));
    flushUsageWidget();
    fixture.detectChanges();

    const compiled = fixture.nativeElement as HTMLElement;
    expect(compiled.textContent).toContain('No projects yet');
  }));

  it('the zero-state CTA opens the same add-project popup as the header, and creating refreshes both the sidenav and the overview (#227)', fakeAsync(() => {
    logIn();
    TestBed.inject(Router).navigateByUrl('/');
    tick();

    const fixture = TestBed.createComponent(AppComponent);
    fixture.detectChanges();
    // sidenav + app-overview + the header's app-agent-session-indicator (#290), all
    // mounted in the same pass.
    let lists = httpMock.match('/api/projects');
    expect(lists.length).toBe(3);
    lists.forEach((request) => request.flush([]));
    flushUsageWidget();
    fixture.detectChanges();

    const compiled = fixture.nativeElement as HTMLElement;
    expect(compiled.querySelector('app-add-project-popup')).toBeFalsy();
    compiled.querySelector<HTMLButtonElement>('.zero-cta')!.click();
    fixture.detectChanges();
    expect(compiled.querySelector('app-add-project-popup')).toBeTruthy();
    // The popup asks for the host's gh accounts (#532) and project templates (#536) on mount.
    httpMock.expectOne('/api/github/accounts').flush({ accounts: [] });
    httpMock.expectOne('/api/templates').flush({ templates: [] });

    fixture.componentInstance.onProjectCreated(PROJECT);
    fixture.detectChanges();

    expect(compiled.querySelector('app-add-project-popup')).toBeFalsy();
    // onProjectCreated() only refreshes the sidenav and the overview (#227) --
    // the indicator's own project list, fetched once at mount, is not among them.
    lists = httpMock.match('/api/projects');
    expect(lists.length).toBe(2);
    lists.forEach((request) => request.flush([PROJECT]));
    // The sidenav's own refresh() now requests fresh=true (#545); the overview's
    // does not -- two requests to the same path, distinguished only by that param.
    const trees = httpMock.match((r) => r.url === '/api/projects/1/issues/tree');
    expect(trees.length).toBe(2);
    trees.forEach((request) => request.flush({ nodes: [], github: GITHUB_OK }));
    httpMock.match('/api/projects/1/consoles').forEach((request) => request.flush([]));
  }));

  it('shows the project summary until an issue is selected (#85)', fakeAsync(() => {
    logIn();
    navigateToProjectSummary();

    const fixture = TestBed.createComponent(AppComponent);
    fixture.detectChanges();
    flushSidenavAndSummary();
    flushProjectAgentSessions();
    flushAgentSessionIndicator();
    fixture.detectChanges();
    flushProjectWorktrees();

    const compiled = fixture.nativeElement as HTMLElement;
    expect(compiled.querySelector('app-project-summary')).toBeTruthy();
    expect(compiled.querySelector('.empty-state')).toBeFalsy();
    expect(compiled.textContent).toContain('proj');
  }));

  it('shows the project name in the header once a project is open in this window (#309)', fakeAsync(() => {
    logIn();
    navigateToProjectSummary();

    const fixture = TestBed.createComponent(AppComponent);
    fixture.detectChanges();
    flushSidenavAndSummary();
    flushProjectAgentSessions();
    flushAgentSessionIndicator();
    fixture.detectChanges();
    flushProjectWorktrees();

    const compiled = fixture.nativeElement as HTMLElement;
    // The brand link stays plain "LockLane" now -- the project name is its
    // own centered element instead of fused into it (#586).
    expect(compiled.querySelector('.brand')?.textContent?.trim()).toBe('LockLane');
    expect(compiled.querySelector('.project-name')?.textContent?.trim()).toBe('proj');
  }));

  it('picking an accent color from the project summary tints the topbar immediately, the first time in the session (#428, #555)', fakeAsync(() => {
    logIn();
    navigateToProjectSummary();

    const fixture = TestBed.createComponent(AppComponent);
    fixture.detectChanges();
    flushSidenavAndSummary();
    flushProjectAgentSessions();
    flushAgentSessionIndicator();
    fixture.detectChanges();
    flushProjectWorktrees();

    const compiled = fixture.nativeElement as HTMLElement;
    expect(compiled.querySelector<HTMLElement>('.topbar')!.style.backgroundColor).toBe('');

    const accentInput = compiled.querySelector<HTMLInputElement>('.accent-color-input')!;
    accentInput.value = '#5c8a4e';
    accentInput.dispatchEvent(new Event('input'));
    httpMock.expectOne('/api/projects/1/accent-color').flush(null);
    fixture.detectChanges();

    // CurrentProjectService was already constructed by the header's own
    // `projectName` read, well before this click -- this must still be an
    // explicit re-fetch, not a no-op left over from that earlier construction
    // (the bug this test guards against).
    httpMock.expectOne('/api/projects').flush([{ ...PROJECT, accentColor: '#5c8a4e' }]);
    // The agent session indicator re-derives from CurrentProjectService's own
    // `projects$` (agent-session-indicator.component.ts), so this refresh also
    // re-fires its agent sessions/issues fetch -- a real, expected ripple, not
    // specific to this bug fix.
    flushAgentSessionIndicator();
    fixture.detectChanges();

    // sage (#5c8a4e) blended toward white at the same ~13% ratio.
    expect(compiled.querySelector<HTMLElement>('.topbar')!.style.backgroundColor).toBe('rgb(234, 240, 232)');
    // The project's own pages never pick up this tint (#555) -- it lives on
    // the header alone.
    expect(compiled.querySelector<HTMLElement>('.project-pages')!.style.background).toBe('');
  }));

  it('leaves the topbar at its default background when the project has no accent color (#428, #555)', fakeAsync(() => {
    const fixture = openedApp();

    const el = (fixture.nativeElement as HTMLElement).querySelector<HTMLElement>('.topbar')!;
    expect(el.style.backgroundColor).toBe('');
  }));

  it('tints the topbar with a background derived from the accent color once one is set (#428, #555)', fakeAsync(() => {
    const TINTED_PROJECT: Project = { ...PROJECT, accentColor: '#c15f3c' };
    logIn();
    navigateToProjectSummary();

    const fixture = TestBed.createComponent(AppComponent);
    fixture.detectChanges();
    const lists = httpMock.match('/api/projects');
    expect(lists.length).toBe(3);
    lists.forEach((request) => request.flush([TINTED_PROJECT]));
    const trees = httpMock.match('/api/projects/1/issues/tree');
    expect(trees.length).toBe(2);
    trees.forEach((request) => request.flush({ nodes: [], github: GITHUB_OK }));
    flushUsageWidget();
    httpMock
      .match('/api/agents/installed')
      .forEach((request) => request.flush({ installed: [{ id: 'claude', label: 'Claude' }] }));
    flushProjectAgentSessions();
    flushAgentSessionIndicator();
    fixture.detectChanges();
    flushProjectWorktrees();

    const compiled = fixture.nativeElement as HTMLElement;
    // terracotta (#c15f3c) blended toward white at the same ~13% ratio
    // AccentThemeStore's own presets use for their `accentSoft` companion.
    expect(compiled.querySelector<HTMLElement>('.topbar')!.style.backgroundColor).toBe('rgb(247, 234, 230)');
    expect(compiled.querySelector<HTMLElement>('.project-pages')!.style.background).toBe('');
  }));

  it('extends the topbar tint to the issue page, leaving .project-pages at its plain default background (#555)', fakeAsync(() => {
    const TINTED_PROJECT: Project = { ...PROJECT, accentColor: '#c15f3c' };
    logIn();
    TestBed.inject(Router).navigateByUrl('/projects/1/issues/42');
    tick();

    const fixture = TestBed.createComponent(AppComponent);
    fixture.detectChanges();

    const lists = httpMock.match('/api/projects');
    expect(lists.length).toBe(3);
    lists.forEach((request) => request.flush([TINTED_PROJECT]));
    httpMock.expectOne('/api/projects/1/issues/tree').flush({ nodes: [], github: GITHUB_OK });
    flushUsageWidget();
    // MainContentComponent's own ngOnInit fetch (#698).
    httpMock.expectOne('/api/agents/installed').flush({ installed: [{ id: 'claude', label: 'Claude' }] });
    flushAgentSessionIndicator();
    flushIssue(42);
    fixture.detectChanges();

    const compiled = fixture.nativeElement as HTMLElement;
    // Same terracotta blend the project summary page shows for the same accent color.
    expect(compiled.querySelector<HTMLElement>('.topbar')!.style.backgroundColor).toBe('rgb(247, 234, 230)');
    expect(compiled.querySelector<HTMLElement>('.project-pages')!.style.background).toBe('');
  }));

  it('tints the topbar on the project agent session page too, now that the full-page carve-out is gone (#555)', fakeAsync(() => {
    const TINTED_PROJECT: Project = { ...PROJECT, accentColor: '#c15f3c' };
    logIn();
    TestBed.inject(Router).navigateByUrl('/projects/1/console');
    tick();

    const fixture = TestBed.createComponent(AppComponent);
    fixture.detectChanges();

    // sidenav + the header's app-agent-session-indicator + the agent session page's own project
    // read (#537), which decides whether the project is READY before asking for an agent session.
    const lists = httpMock.match('/api/projects');
    expect(lists.length).toBe(3);
    lists.forEach((request) => request.flush([TINTED_PROJECT]));
    httpMock.expectOne('/api/projects/1/issues/tree').flush({ nodes: [], github: GITHUB_OK });
    flushUsageWidget();
    // ProjectAgentSessionComponent's own ngOnInit fetch (#698).
    httpMock.expectOne('/api/agents/installed').flush({ installed: [{ id: 'claude', label: 'Claude' }] });
    flushAgentSessionIndicator();
    // The sessions list above is empty, so the page reads its shells before auto-starting (#876).
    httpMock.expectOne('/api/shells').flush([]);
    fixture.detectChanges();
    httpMock.expectOne('/api/projects/1/console').flush({ sessionId: '1-console-a1b2c3d4', workingDirectory: '/tmp/proj' });
    // The start notifies, and the page re-reads its shells on it (#876).
    httpMock.expectOne('/api/shells').flush([]);
    flushAgentSessionIndicator();
    fixture.detectChanges();

    const compiled = fixture.nativeElement as HTMLElement;
    expect(compiled.querySelector<HTMLElement>('.topbar')!.style.backgroundColor).toBe('rgb(247, 234, 230)');
    expect(compiled.querySelector<HTMLElement>('.project-pages')!.style.background).toBe('');
  }));

  it('deleting a project from its summary page refreshes the sidenav in place (#249)', fakeAsync(() => {
    logIn();
    navigateToProjectSummary();

    const fixture = TestBed.createComponent(AppComponent);
    fixture.detectChanges();
    flushSidenavAndSummary();
    flushProjectAgentSessions();
    flushAgentSessionIndicator();
    fixture.detectChanges();
    flushProjectWorktrees();

    const summary = fixture.debugElement.query(By.directive(ProjectSummaryComponent));
    summary.componentInstance.projectDeleted.emit();

    // The sidenav's own refresh() (already exercised by the project-creation
    // wiring) re-fetches the project list and every project's tree.
    const lists = httpMock.match('/api/projects');
    expect(lists.length).toBe(1);
    lists.forEach((request) => request.flush([]));
  }));

  it('selecting a project navigates to /projects/:projectId/issues and shows its summary (#85)', fakeAsync(() => {
    logIn();
    TestBed.inject(Router).navigateByUrl('/projects/1/issues/7');
    tick();

    const fixture = TestBed.createComponent(AppComponent);
    fixture.detectChanges();
    flushSidenav();
    flushAgentSessionIndicator();
    flushIssue(7);

    fixture.componentInstance.selectProject(1);
    tick();
    fixture.detectChanges();

    expect(TestBed.inject(Router).url).toBe('/projects/1/issues');
    httpMock.expectOne('/api/projects').flush([PROJECT]);
    // The installed-agents list was already fetched once, by MainContentComponent's
    // own `ngOnInit` on the initial route (#698, via flushSidenav() above) --
    // ProjectSummaryComponent's own refreshInstalled() call here is a no-op.
    flushProjectAgentSessions();
    httpMock.expectOne('/api/projects/1/issues/tree').flush({ nodes: [], github: GITHUB_OK });
    fixture.detectChanges();
    flushProjectWorktrees();

    const compiled = fixture.nativeElement as HTMLElement;
    expect(compiled.querySelector('app-project-summary')).toBeTruthy();
    expect(compiled.querySelector('app-main-content')).toBeFalsy();
  }));

  it('tells the sidenav which project is selected only while no issue is (#85)', fakeAsync(() => {
    logIn();
    navigateToProjectSummary();

    const fixture = TestBed.createComponent(AppComponent);
    fixture.detectChanges();
    flushSidenavAndSummary();
    flushProjectAgentSessions();
    flushProjectShells();
    flushAgentSessionIndicator();

    const sidenav = fixture.debugElement.query(By.directive(SidenavComponent));
    expect(sidenav.componentInstance.selectedProject).toBe(1);

    // What a sidenav row's routerLink (#170) does on a left-click.
    TestBed.inject(Router).navigateByUrl('/projects/1/issues/42');
    tick();
    fixture.detectChanges();
    flushIssue(42);

    expect(sidenav.componentInstance.selectedProject).toBeNull();
  }));

  it('selecting an issue navigates to /projects/:projectId/issues/:id and shows the main content area', fakeAsync(() => {
    logIn();
    navigateToProjectSummary();

    const fixture = TestBed.createComponent(AppComponent);
    fixture.detectChanges();
    flushSidenavAndSummary();
    flushProjectAgentSessions();
    flushProjectShells();
    flushAgentSessionIndicator();

    // What a sidenav row's routerLink (#170) does on a left-click.
    TestBed.inject(Router).navigateByUrl('/projects/1/issues/42');
    tick();
    fixture.detectChanges();

    expect(TestBed.inject(Router).url).toBe('/projects/1/issues/42');
    flushIssue(42);
    const compiled = fixture.nativeElement as HTMLElement;
    expect(compiled.querySelector('app-main-content')).toBeTruthy();
    expect(compiled.querySelector('app-project-summary')).toBeFalsy();
  }));

  it('loading /projects/:projectId/console directly shows the project agent session (#140)', fakeAsync(() => {
    logIn();
    TestBed.inject(Router).navigateByUrl('/projects/1/console');
    tick();

    const fixture = TestBed.createComponent(AppComponent);
    fixture.detectChanges();

    expect(fixture.componentInstance.onProjectAgentSession()).toBeTrue();
    // sidenav + the header's app-agent-session-indicator (#290) + ProjectAgentSessionComponent's
    // own project read (#537): it looks the project up before asking for an agent session.
    const lists = httpMock.match('/api/projects');
    expect(lists.length).toBe(3);
    lists.forEach((request) => request.flush([PROJECT]));
    httpMock.expectOne('/api/projects/1/issues/tree').flush({ nodes: [], github: GITHUB_OK });
    flushUsageWidget();
    // ProjectAgentSessionComponent's own ngOnInit fetch (#698), ahead of the auto-start below.
    httpMock.expectOne('/api/agents/installed').flush({ installed: [{ id: 'claude', label: 'Claude' }] });
    flushAgentSessionIndicator();
    // The sessions list above is empty, so the page reads its shells before auto-starting (#876).
    httpMock.expectOne('/api/shells').flush([]);
    fixture.detectChanges();
    // #256: no open agent session auto-starts one with the default agent -- which the
    // header's agent session indicator and the sidenav both learn about in turn.
    httpMock.expectOne('/api/projects/1/console').flush({ sessionId: '1-console-a1b2c3d4', workingDirectory: '/tmp/proj' });
    // The start notifies, and the page re-reads its shells on it (#876).
    httpMock.expectOne('/api/shells').flush([]);
    flushAgentSessionIndicator();
    fixture.detectChanges();

    const compiled = fixture.nativeElement as HTMLElement;
    expect(compiled.querySelector('app-project-agent-session')).toBeTruthy();
    expect(compiled.querySelector('app-main-content')).toBeFalsy();
    expect(compiled.querySelector('app-project-summary')).toBeFalsy();
  }));

  it('a focus=1 query param hides "+ add project" and restricts the sidenav to just that one project (#286)', fakeAsync(() => {
    const PROJECT2: Project = { ...PROJECT, id: 2, name: 'proj-2' };
    logIn();
    TestBed.inject(Router).navigateByUrl('/projects/1/console?focus=1');
    tick();

    const fixture = TestBed.createComponent(AppComponent);
    fixture.detectChanges();

    // sidenav (restricted to project 1 by focus mode) + the header's
    // app-agent-session-indicator, now narrowed to project 1 too (#309) since the
    // route carries a projectId -- a focus window is always a single-project
    // window, so it only ever fans agent sessions+issues calls out to project 1. Plus the
    // agent session page's own project read (#537).
    const lists = httpMock.match('/api/projects');
    expect(lists.length).toBe(3);
    lists.forEach((request) => request.flush([PROJECT, PROJECT2]));
    httpMock.expectOne('/api/projects/1/issues/tree').flush({ nodes: [], github: GITHUB_OK });
    flushUsageWidget();
    // ProjectAgentSessionComponent's own ngOnInit fetch (#698).
    httpMock.expectOne('/api/agents/installed').flush({ installed: [{ id: 'claude', label: 'Claude' }] });
    flushAgentSessionIndicator();
    // The sessions list above is empty, so the page reads its shells before auto-starting (#876).
    httpMock.expectOne('/api/shells').flush([]);
    fixture.detectChanges();
    httpMock
      .expectOne('/api/projects/1/console')
      .flush({ sessionId: '1-console-a1b2c3d4', workingDirectory: '/tmp/proj' });
    // The start notifies, and the page re-reads its shells on it (#876).
    httpMock.expectOne('/api/shells').flush([]);
    flushAgentSessionIndicator();
    fixture.detectChanges();

    httpMock.expectNone('/api/projects/2/issues/tree');
    const compiled = fixture.nativeElement as HTMLElement;
    expect(compiled.querySelector('.add-project')).toBeFalsy();
    expect(compiled.textContent).not.toContain('proj-2');
    const sidenav = fixture.debugElement.query(By.directive(SidenavComponent));
    expect(sidenav.componentInstance.focusedProjectId).toBe(1);
  }));

  it('the project summary\'s agent session button (#221) jumps into an already-open agent session, and the sidenav still shows the project selected', fakeAsync(() => {
    logIn();
    navigateToProjectSummary();

    const fixture = TestBed.createComponent(AppComponent);
    fixture.detectChanges();
    flushSidenavAndSummary();
    flushProjectAgentSessions([
      {
        sessionId: 'proj-1-console-abc',
        workingDirectory: '/tmp/proj',
        createdAt: '2026-08-27T09:00:00Z',
        lastAttachedAt: '2026-08-27T09:00:00Z',
      },
    ]);
    flushAgentSessionIndicator();
    fixture.detectChanges();
    flushProjectWorktrees();

    const button = (fixture.nativeElement as HTMLElement).querySelector<HTMLButtonElement>('.agent-session-button')!;
    expect(button.textContent?.trim()).toBe('Open agents');
    button.click();
    tick();
    fixture.detectChanges();
    // The agent session page reads the project first (#537: it waits for READY and decides
    // whether a seeded agent session is owed), then re-fetches the same already-open session
    // (#256: an empty list here would auto-start a redundant one).
    httpMock.expectOne('/api/projects').flush([PROJECT]);
    httpMock.expectOne('/api/projects/1/console/sessions').flush([
      {
        sessionId: 'proj-1-console-abc',
        workingDirectory: '/tmp/proj',
        createdAt: '2026-08-27T09:00:00Z',
        lastAttachedAt: '2026-08-27T09:00:00Z',
      },
    ]);
    // The sessions list above is non-empty, so the page only reads its shells (#876).
    httpMock.expectOne('/api/shells').flush([]);
    fixture.detectChanges();

    expect(TestBed.inject(Router).url).toBe('/projects/1/console?session=proj-1-console-abc');
    const compiled = fixture.nativeElement as HTMLElement;
    expect(compiled.querySelector('app-project-agent-session')).toBeTruthy();
    const sidenav = fixture.debugElement.query(By.directive(SidenavComponent));
    expect(sidenav.componentInstance.selectedProject).toBe(1);
  }));

  it('loading /projects/:projectId/issues/:id directly selects that project and issue', fakeAsync(() => {
    logIn();
    TestBed.inject(Router).navigateByUrl('/projects/1/issues/7');
    tick();

    const fixture = TestBed.createComponent(AppComponent);
    fixture.detectChanges();

    expect(fixture.componentInstance.selectedProjectId()).toBe(1);
    expect(fixture.componentInstance.selectedIssue()).toBe(7);
    flushSidenav();
    flushAgentSessionIndicator();
    flushIssue(7);
    const compiled = fixture.nativeElement as HTMLElement;
    expect(compiled.querySelector('app-main-content')).toBeTruthy();
  }));

  it('passes the selected issue to the sidenav for highlighting', fakeAsync(() => {
    logIn();
    navigateToProjectSummary();

    const fixture = TestBed.createComponent(AppComponent);
    fixture.detectChanges();
    flushSidenavAndSummary();
    flushProjectAgentSessions();
    flushProjectShells();
    flushAgentSessionIndicator();

    // What a sidenav row's routerLink (#170) does on a left-click.
    TestBed.inject(Router).navigateByUrl('/projects/1/issues/42');
    tick();
    fixture.detectChanges();
    flushIssue(42);

    const sidenav = fixture.debugElement.query(By.directive(SidenavComponent));
    expect(sidenav.componentInstance.selected).toEqual({ projectId: 1, issueNumber: 42 });
  }));

  it('returns to the login screen after logging out', fakeAsync(() => {
    logIn();
    navigateToProjectSummary();

    const fixture = TestBed.createComponent(AppComponent);
    fixture.detectChanges();
    flushSidenavAndSummary();
    flushProjectAgentSessions();
    flushProjectShells();
    flushAgentSessionIndicator();

    fixture.componentInstance.logout();
    httpMock.expectOne('/api/auth/logout').flush(null);
    fixture.detectChanges();

    const compiled = fixture.nativeElement as HTMLElement;
    expect(compiled.querySelector('app-login')).toBeTruthy();
    expect(compiled.querySelector('.shell')).toBeFalsy();
  }));

  /**
   * The account menu (#90). `logIn()` signs in as 'someone', so that is the name
   * the menu header shows and 's' the avatar's initial.
   */
  function openedApp(role?: string): ReturnType<typeof TestBed.createComponent<AppComponent>> {
    logIn(role);
    navigateToProjectSummary();
    const fixture = TestBed.createComponent(AppComponent);
    fixture.detectChanges();
    flushSidenavAndSummary();
    flushProjectAgentSessions();
    flushAgentSessionIndicator();
    fixture.detectChanges();
    flushProjectWorktrees();
    return fixture;
  }

  /** Reaches past EventsService's public API (#129) -- there is no other way to fake an incoming socket message. */
  function emitAppEvent(event: unknown): void {
    (TestBed.inject(EventsService) as unknown as { eventsSubject: { next: (e: unknown) => void } }).eventsSubject.next(
      event,
    );
  }

  it('shows the avatar button instead of a flat logout button', fakeAsync(() => {
    const fixture = openedApp();

    const compiled = fixture.nativeElement as HTMLElement;
    expect(compiled.querySelector('.logout')).toBeFalsy();
    expect(compiled.querySelector('.avatar')?.textContent?.trim()).toBe('s');
    expect(compiled.querySelector('.account-menu')).toBeFalsy();
  }));

  it('opens the add-project popup from the header button, next to the account menu (#227)', fakeAsync(() => {
    const fixture = openedApp();
    const compiled = fixture.nativeElement as HTMLElement;

    expect(compiled.querySelector('app-add-project-popup')).toBeFalsy();
    compiled.querySelector<HTMLButtonElement>('.add-project')!.click();
    fixture.detectChanges();

    expect(compiled.querySelector('app-add-project-popup')).toBeTruthy();
    // The popup asks for the host's gh accounts (#532) and project templates (#536) on mount.
    httpMock.expectOne('/api/github/accounts').flush({ accounts: [] });
    httpMock.expectOne('/api/templates').flush({ templates: [] });
  }));

  it('creating a project from the header popup closes it and refreshes the sidenav (#227)', fakeAsync(() => {
    const fixture = openedApp();
    fixture.componentInstance.openAddProject();
    fixture.detectChanges();
    // The popup asks for the host's gh accounts (#532) and project templates (#536) on mount.
    httpMock.expectOne('/api/github/accounts').flush({ accounts: [] });
    httpMock.expectOne('/api/templates').flush({ templates: [] });

    fixture.componentInstance.onProjectCreated(PROJECT);
    fixture.detectChanges();

    expect(fixture.componentInstance.showAddProject).toBeFalse();
    httpMock.expectOne('/api/projects').flush([PROJECT]);
    httpMock.expectOne('/api/projects/1/issues/tree?fresh=true').flush({ nodes: [], github: GITHUB_OK });
    httpMock.match('/api/projects/1/consoles').forEach((request) => request.flush([]));
  }));

  it('importing a project keeps the dialog open until the sidebar reveal completes (#717)', fakeAsync(() => {
    // A project the initial list does not carry, so the reveal must wait for its reload.
    const CLONING = { ...PROJECT, id: 9, name: 'compose-manager', status: 'CLONING' } as Project;
    const READY = { ...CLONING, status: 'READY' } as Project;
    const fixture = openedApp();
    fixture.componentInstance.openAddProject();
    fixture.detectChanges();
    // The popup asks for the host's gh accounts (#532) and project templates (#536) on mount.
    httpMock.expectOne('/api/github/accounts').flush({ accounts: [] });
    httpMock.expectOne('/api/templates').flush({ templates: [] });

    fixture.componentInstance.onProjectImported(CLONING);
    fixture.detectChanges();

    // Still open: the reveal reload is in flight.
    expect(fixture.componentInstance.showAddProject).toBeTrue();
    httpMock.expectOne('/api/projects').flush([CLONING]);
    httpMock.expectOne('/api/projects/9/issues/tree?fresh=true').flush({ nodes: [], github: GITHUB_OK });
    httpMock.match('/api/projects/9/consoles').forEach((request) => request.flush([]));
    fixture.detectChanges();

    // Row revealed -> the dialog closes.
    expect(fixture.componentInstance.showAddProject).toBeFalse();

    // Settle to READY off the projectStatus event (#721), so no tick or highlight timer survives.
    emitAppEvent({ type: 'projectStatus', projectId: READY.id, status: 'READY', defaultBranch: READY.defaultBranch });
    // The newly READY row fetches its real tree once (#729).
    httpMock.expectOne('/api/projects/9/issues/tree').flush({ nodes: [], github: GITHUB_OK });
    httpMock.match('/api/projects/9/consoles').forEach((request) => request.flush([]));
    fixture.detectChanges();
    tick(3000);
    httpMock.expectNone('/api/projects');
  }));

  it('toggles the account menu from the avatar, showing the username, a separator, Settings, About and Sign out', fakeAsync(() => {
    const fixture = openedApp();
    const compiled = fixture.nativeElement as HTMLElement;

    compiled.querySelector<HTMLButtonElement>('.avatar')!.click();
    fixture.detectChanges();

    expect(compiled.querySelector('.account-identity')?.textContent?.trim()).toBe('someone');
    expect(compiled.querySelector('.account-separator')).toBeTruthy();
    const items = Array.from(compiled.querySelectorAll('.account-item')).map((el) =>
      el.textContent?.trim(),
    );
    expect(items).toEqual(['Settings', 'GitHub accounts', 'About', 'Sign out']);

    compiled.querySelector<HTMLButtonElement>('.avatar')!.click();
    fixture.detectChanges();
    expect(compiled.querySelector('.account-menu')).toBeFalsy();
  }));

  it('opens the About dialog from the account menu and closes the menu (#575)', fakeAsync(() => {
    const fixture = openedApp();
    const compiled = fixture.nativeElement as HTMLElement;

    compiled.querySelector<HTMLButtonElement>('.avatar')!.click();
    fixture.detectChanges();
    const about = Array.from(compiled.querySelectorAll<HTMLButtonElement>('.account-item')).find(
      (el) => el.textContent?.trim() === 'About',
    );
    about!.click();
    fixture.detectChanges();

    expect(compiled.querySelector('app-about-dialog')).toBeTruthy();
    expect(compiled.querySelector('.account-menu')).toBeFalsy();
    expect(compiled.querySelector('app-about-dialog .name')?.textContent?.trim()).toBe('LockLane');
  }));

  it('shows "Manage users" in the account menu only for an admin account (#240)', fakeAsync(() => {
    const fixture = openedApp('ADMIN');
    const compiled = fixture.nativeElement as HTMLElement;

    compiled.querySelector<HTMLButtonElement>('.avatar')!.click();
    fixture.detectChanges();

    const items = Array.from(compiled.querySelectorAll('.account-item')).map((el) =>
      el.textContent?.trim(),
    );
    expect(items).toEqual(['Settings', 'GitHub accounts', 'Manage users', 'About', 'Sign out']);
  }));

  it('opens the admin-users panel from the menu and closes it again (#240)', fakeAsync(() => {
    const fixture = openedApp('ADMIN');
    const compiled = fixture.nativeElement as HTMLElement;

    compiled.querySelector<HTMLButtonElement>('.avatar')!.click();
    fixture.detectChanges();
    compiled.querySelectorAll<HTMLButtonElement>('.account-item')[2].click();
    fixture.detectChanges();

    expect(compiled.querySelector('app-admin-users')).toBeTruthy();
    // Opening the panel closes the menu behind it, same as Settings.
    expect(compiled.querySelector('.account-menu')).toBeFalsy();

    httpMock.expectOne('/api/admin/users').flush([]);
    fixture.detectChanges();

    fixture.componentInstance.closeAdminUsers();
    fixture.detectChanges();
    expect(compiled.querySelector('app-admin-users')).toBeFalsy();
  }));

  it('opens the GitHub accounts panel from the menu and closes it again (#550)', fakeAsync(() => {
    const fixture = openedApp();
    const compiled = fixture.nativeElement as HTMLElement;

    compiled.querySelector<HTMLButtonElement>('.avatar')!.click();
    fixture.detectChanges();
    compiled.querySelectorAll<HTMLButtonElement>('.account-item')[1].click();
    fixture.detectChanges();

    expect(compiled.querySelector('app-github-accounts')).toBeTruthy();
    // Opening the panel closes the menu behind it, same as Settings.
    expect(compiled.querySelector('.account-menu')).toBeFalsy();

    httpMock.expectOne('/api/github/accounts').flush({ accounts: [] });
    fixture.detectChanges();

    fixture.componentInstance.closeGithubAccounts();
    fixture.detectChanges();
    expect(compiled.querySelector('app-github-accounts')).toBeFalsy();
  }));

  it('dismisses the account menu on an outside click', fakeAsync(() => {
    const fixture = openedApp();
    const compiled = fixture.nativeElement as HTMLElement;

    compiled.querySelector<HTMLButtonElement>('.avatar')!.click();
    fixture.detectChanges();
    expect(compiled.querySelector('.account-menu')).toBeTruthy();

    document.body.click();
    fixture.detectChanges();
    expect(compiled.querySelector('.account-menu')).toBeFalsy();
  }));

  it('opens the settings dialog from the menu and closes it again', fakeAsync(() => {
    const fixture = openedApp();
    const compiled = fixture.nativeElement as HTMLElement;

    compiled.querySelector<HTMLButtonElement>('.avatar')!.click();
    fixture.detectChanges();
    compiled.querySelectorAll<HTMLButtonElement>('.account-item')[0].click();
    fixture.detectChanges();

    expect(compiled.querySelector('app-settings-dialog')).toBeTruthy();
    // Opening the dialog closes the menu behind it.
    expect(compiled.querySelector('.account-menu')).toBeFalsy();

    // The installed-agents list was already fetched once, by the project summary
    // that openedApp() mounted first (#695) -- refreshInstalled() here is a no-op.
    // The installed-IDEs list (#782) is fetched by the dialog itself, first time here.
    httpMock.expectOne('/api/account/2fa/status').flush({ enabled: false });
    httpMock.expectOne('/api/ides/installed').flush({ installed: [] });
    fixture.detectChanges();

    compiled.querySelector<HTMLButtonElement>('app-settings-dialog .close')!.click();
    fixture.detectChanges();
    expect(compiled.querySelector('app-settings-dialog')).toBeFalsy();
  }));

  it('signs out from the menu through the existing logout call', fakeAsync(() => {
    const fixture = openedApp();
    const compiled = fixture.nativeElement as HTMLElement;

    compiled.querySelector<HTMLButtonElement>('.avatar')!.click();
    fixture.detectChanges();
    Array.from(compiled.querySelectorAll<HTMLButtonElement>('.account-item'))
      .find((el) => el.textContent?.trim() === 'Sign out')!
      .click();

    httpMock.expectOne('/api/auth/logout').flush(null);
    fixture.detectChanges();

    expect(compiled.querySelector('app-login')).toBeTruthy();
  }));

  describe('history navigation keyboard shortcuts (#775)', () => {
    /** Reaches past isMacPlatform()'s own `protected` boundary -- the only way a test controls which platform's chords apply. */
    function stubMacPlatform(instance: AppComponent, isMac: boolean): jasmine.Spy<() => boolean> {
      return spyOn(instance as unknown as { isMacPlatform(): boolean }, 'isMacPlatform').and.returnValue(isMac);
    }

    /** Dispatches a bubbling, cancelable keydown at `target` (the page body by default) and reports whether the app's handler acted on it. */
    function historyKeydown(init: KeyboardEventInit, target: EventTarget = document.body): boolean {
      const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
      target.dispatchEvent(event);
      return event.defaultPrevented;
    }

    function spiedLocation(): { back: jasmine.Spy; forward: jasmine.Spy } {
      const location = TestBed.inject(Location);
      return {
        back: spyOn(location, 'back'),
        forward: spyOn(location, 'forward'),
      };
    }

    it('navigates back and forward with Alt+Left / Alt+Right on non-mac', fakeAsync(() => {
      const fixture = openedApp();
      stubMacPlatform(fixture.componentInstance, false);
      const location = spiedLocation();

      expect(historyKeydown({ key: 'ArrowLeft', altKey: true })).toBeTrue();
      expect(location.back).toHaveBeenCalledTimes(1);

      expect(historyKeydown({ key: 'ArrowRight', altKey: true })).toBeTrue();
      expect(location.forward).toHaveBeenCalledTimes(1);
    }));

    it('navigates back and forward with Cmd+[ / Cmd+] and Cmd+Left / Cmd+Right on mac', fakeAsync(() => {
      const fixture = openedApp();
      stubMacPlatform(fixture.componentInstance, true);
      const location = spiedLocation();

      expect(historyKeydown({ key: '[', metaKey: true })).toBeTrue();
      expect(historyKeydown({ key: 'ArrowLeft', metaKey: true })).toBeTrue();
      expect(location.back).toHaveBeenCalledTimes(2);

      expect(historyKeydown({ key: ']', metaKey: true })).toBeTrue();
      expect(historyKeydown({ key: 'ArrowRight', metaKey: true })).toBeTrue();
      expect(location.forward).toHaveBeenCalledTimes(2);
    }));

    it("ignores the other platform's chord", fakeAsync(() => {
      const fixture = openedApp();
      const location = spiedLocation();

      const macPlatform = stubMacPlatform(fixture.componentInstance, false);
      expect(historyKeydown({ key: 'ArrowLeft', metaKey: true })).toBeFalse();

      macPlatform.and.returnValue(true);
      expect(historyKeydown({ key: 'ArrowLeft', altKey: true })).toBeFalse();

      expect(location.back).not.toHaveBeenCalled();
    }));

    it('ignores a chord with an extra Shift or Ctrl modifier', fakeAsync(() => {
      const fixture = openedApp();
      stubMacPlatform(fixture.componentInstance, false);
      const location = spiedLocation();

      expect(historyKeydown({ key: 'ArrowLeft', altKey: true, shiftKey: true })).toBeFalse();
      expect(historyKeydown({ key: 'ArrowLeft', altKey: true, ctrlKey: true })).toBeFalse();

      expect(location.back).not.toHaveBeenCalled();
    }));

    it('leaves Alt+Left alone with an agent session terminal focused on non-mac, but still navigates from the page body', fakeAsync(() => {
      const fixture = openedApp();
      stubMacPlatform(fixture.componentInstance, false);
      const location = spiedLocation();

      const terminalHost = document.createElement('div');
      terminalHost.className = 'xterm';
      document.body.appendChild(terminalHost);
      try {
        expect(historyKeydown({ key: 'ArrowLeft', altKey: true }, terminalHost)).toBeFalse();
        expect(location.back).not.toHaveBeenCalled();
      } finally {
        document.body.removeChild(terminalHost);
      }

      expect(historyKeydown({ key: 'ArrowLeft', altKey: true })).toBeTrue();
      expect(location.back).toHaveBeenCalledTimes(1);
    }));

    it('still navigates with Cmd+[ while an agent session terminal is focused on mac', fakeAsync(() => {
      const fixture = openedApp();
      stubMacPlatform(fixture.componentInstance, true);
      const location = spiedLocation();

      const terminalHost = document.createElement('div');
      terminalHost.className = 'xterm';
      document.body.appendChild(terminalHost);
      try {
        expect(historyKeydown({ key: '[', metaKey: true }, terminalHost)).toBeTrue();
        expect(location.back).toHaveBeenCalledTimes(1);
      } finally {
        document.body.removeChild(terminalHost);
      }
    }));

    it('leaves the chord alone with an input, textarea, or contenteditable focused, on either platform', fakeAsync(() => {
      const fixture = openedApp();
      const location = spiedLocation();

      const input = document.createElement('input');
      const textarea = document.createElement('textarea');
      const editable = document.createElement('div');
      editable.setAttribute('contenteditable', 'true');
      document.body.append(input, textarea, editable);
      try {
        const macPlatform = stubMacPlatform(fixture.componentInstance, false);
        expect(historyKeydown({ key: 'ArrowLeft', altKey: true }, input)).toBeFalse();
        expect(historyKeydown({ key: 'ArrowLeft', altKey: true }, textarea)).toBeFalse();
        expect(historyKeydown({ key: 'ArrowLeft', altKey: true }, editable)).toBeFalse();

        macPlatform.and.returnValue(true);
        expect(historyKeydown({ key: '[', metaKey: true }, input)).toBeFalse();

        expect(location.back).not.toHaveBeenCalled();
      } finally {
        document.body.removeChild(input);
        document.body.removeChild(textarea);
        document.body.removeChild(editable);
      }
    }));
  });

  describe('remembers the active workspace across restarts (#1029)', () => {
    const LAST = 'locklane.lastWorkspace';
    const WORKSPACES = 'locklane.workspaces';

    beforeEach(() => {
      localStorage.removeItem(LAST);
      localStorage.setItem(
        WORKSPACES,
        JSON.stringify([
          { id: 'ws-a', name: 'A', projectIds: [1] },
          { id: 'ws-b', name: 'B', projectIds: [1] },
        ]),
      );
    });
    afterEach(() => {
      localStorage.removeItem(LAST);
      localStorage.removeItem(WORKSPACES);
    });

    // Not logged in: the workspace tracking is independent of the shell, so these
    // never reach the backend.
    function launchAt(url: string): Router {
      const router = TestBed.inject(Router);
      TestBed.createComponent(AppComponent);
      router.navigateByUrl(url);
      tick();
      return router;
    }

    it('a launch on a URL with no ws restores the last active workspace', fakeAsync(() => {
      localStorage.setItem(LAST, 'ws-b');
      expect(launchAt('/').url).toBe('/?ws=ws-b');
    }));

    it('keeps the page the launch URL named while restoring', fakeAsync(() => {
      localStorage.setItem(LAST, 'ws-a');
      expect(launchAt('/projects/1/issues/7').url).toBe('/projects/1/issues/7?ws=ws-a');
    }));

    it('stays on all projects when that was last', fakeAsync(() => {
      expect(launchAt('/').url).toBe('/');
      expect(localStorage.getItem(LAST)).toBeNull();
    }));

    it('falls back to all projects when the remembered workspace no longer exists', fakeAsync(() => {
      localStorage.setItem(LAST, 'gone');
      expect(launchAt('/').url).toBe('/');
      expect(localStorage.getItem(LAST)).toBeNull();
    }));

    it('a URL naming a workspace wins over the remembered one, and becomes the remembered one', fakeAsync(() => {
      localStorage.setItem(LAST, 'ws-b');
      expect(launchAt('/?ws=ws-a').url).toBe('/?ws=ws-a');
      expect(localStorage.getItem(LAST)).toBe('ws-a');
    }));

    it('a focused window is neither switched into the remembered workspace nor recorded', fakeAsync(() => {
      localStorage.setItem(LAST, 'ws-b');
      const router = launchAt('/projects/1/console?focus=1');
      expect(router.url).toBe('/projects/1/console?focus=1');
      expect(localStorage.getItem(LAST)).toBe('ws-b');
    }));

    it('records each later switch, including back to all projects, and restores only once', fakeAsync(() => {
      const router = launchAt('/');
      router.navigateByUrl('/?ws=ws-a');
      tick();
      expect(localStorage.getItem(LAST)).toBe('ws-a');

      router.navigateByUrl('/');
      tick();
      expect(router.url).toBe('/');
      expect(localStorage.getItem(LAST)).toBeNull();
    }));
  });
});
