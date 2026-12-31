package dev.locklane.engine.persistence;

import dev.locklane.engine.github.GhClient;
import dev.locklane.engine.github.GhIssue;
import dev.locklane.engine.github.GhPullRequest;
import dev.locklane.engine.github.GhPullRequestDetail;
import dev.locklane.engine.github.ProjectGhResources;
import dev.locklane.engine.pty.SessionRegistry;
import dev.locklane.engine.security.EncryptionKeyProvider;
import dev.locklane.engine.security.TokenCipher;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Instant;
import java.util.List;
import java.util.Optional;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * Covers #320's project-page worktree list and manual remove action: the list's
 * clean/dirty and session-attached columns, and that removal applies the exact same
 * three-part guard as #319's periodic sweep ({@link WorktreeCleanupSweeper}) — refusing
 * with a clear reason for an open issue, a dirty worktree, or an attached session, and
 * otherwise removing. Exercises real git worktrees against a throwaway local
 * repository, the same approach {@code WorktreeCleanupSweeperTest} uses.
 */
class ProjectWorktreesServiceTest {
    // Session ids ("<projectId>-console[-<hex>]"), "<repo>-console-<hex>" worktree directories and the
    // /console and /consoles REST paths below keep their persisted and on-the-wire shape: compatibility
    // surfaces kept under ADR-112 (#766 renamed only the identifiers).

    @Test
    void listsClosedCleanUnattachedRowsForTheirOwnProjectOnly(@TempDir Path tmp) throws Exception {
        Fixture fx = fixture(tmp);
        WorktreeAndId worktree = createWorktree(fx, 42, "Done deal");
        fx.repository.recordAttach(worktree.worktreeId(), worktree.path(), Instant.now(), null);
        ProjectWorktreesService service = service(fx, List.of());

        List<ProjectWorktreesService.WorktreeRow> rows = service.listForProject(fx.projectId);

        assertThat(rows).containsExactly(
                // git reports a worktree by its real path (#1035): macOS's temp dir is a symlink.
                new ProjectWorktreesService.WorktreeRow(worktree.worktreeId(), 42,
                        worktree.path().toRealPath().toString(), true, false));
        // A different project id sees none of this project's rows.
        assertThat(service.listForProject(fx.projectId + 1)).isEmpty();
    }

    @Test
    void listReflectsADirtyWorktree(@TempDir Path tmp) throws Exception {
        Fixture fx = fixture(tmp);
        WorktreeAndId worktree = createWorktree(fx, 43, "Getting there");
        fx.repository.recordAttach(worktree.worktreeId(), worktree.path(), Instant.now(), null);
        Files.writeString(worktree.path().resolve("scratch.txt"), "uncommitted");
        ProjectWorktreesService service = service(fx, List.of());

        List<ProjectWorktreesService.WorktreeRow> rows = service.listForProject(fx.projectId);

        assertThat(rows).hasSize(1);
        assertThat(rows.get(0).clean()).isFalse();
    }

    @Test
    void listReflectsAnAttachedSession(@TempDir Path tmp) throws Exception {
        Fixture fx = fixture(tmp);
        WorktreeAndId worktree = createWorktree(fx, 44, "In progress");
        SessionRegistry sessionRegistry = new SessionRegistry(fx.repository);
        sessionRegistry.attach(worktree.worktreeId(), worktree.path());
        try {
            ProjectWorktreesService service = service(fx, sessionRegistry, List.of());

            List<ProjectWorktreesService.WorktreeRow> rows = service.listForProject(fx.projectId);

            assertThat(rows).hasSize(1);
            assertThat(rows.get(0).sessionAttached()).isTrue();
        } finally {
            sessionRegistry.close(worktree.worktreeId());
        }
    }

    @Test
    void removeSucceedsWhenClosedCleanAndUnattached(@TempDir Path tmp) throws Exception {
        Fixture fx = fixture(tmp);
        GhIssue closed = new GhIssue(45, "Done", "CLOSED", List.of(), "", "", "");
        WorktreeAndId worktree = createWorktree(fx, 45, "Done");
        fx.repository.recordAttach(worktree.worktreeId(), worktree.path(), Instant.now(), null);
        ProjectWorktreesService service = service(fx, List.of(closed));

        ProjectWorktreesService.RemovalResult result = service.remove(fx.projectId, worktree.worktreeId());

        assertThat(result.found()).isTrue();
        assertThat(result.removed()).isTrue();
        assertThat(result.refusalReason()).isNull();
        assertThat(worktree.path()).doesNotExist();
        assertThat(fx.repository.find(worktree.worktreeId())).isEmpty();
    }

    @Test
    void removeRefusesAnOpenIssueWithAClearReason(@TempDir Path tmp) throws Exception {
        Fixture fx = fixture(tmp);
        GhIssue open = new GhIssue(46, "Still open", "OPEN", List.of(), "", "", "");
        WorktreeAndId worktree = createWorktree(fx, 46, "Still open");
        fx.repository.recordAttach(worktree.worktreeId(), worktree.path(), Instant.now(), null);
        ProjectWorktreesService service = service(fx, List.of(open));

        ProjectWorktreesService.RemovalResult result = service.remove(fx.projectId, worktree.worktreeId());

        assertThat(result.found()).isTrue();
        assertThat(result.removed()).isFalse();
        assertThat(result.refusalReason()).contains("still open");
        assertThat(worktree.path()).isDirectory();
    }

    @Test
    void removeRefusesADirtyWorktreeWithAClearReason(@TempDir Path tmp) throws Exception {
        Fixture fx = fixture(tmp);
        GhIssue closed = new GhIssue(47, "Closed but dirty", "CLOSED", List.of(), "", "", "");
        WorktreeAndId worktree = createWorktree(fx, 47, "Closed but dirty");
        fx.repository.recordAttach(worktree.worktreeId(), worktree.path(), Instant.now(), null);
        Files.writeString(worktree.path().resolve("scratch.txt"), "uncommitted work");
        ProjectWorktreesService service = service(fx, List.of(closed));

        ProjectWorktreesService.RemovalResult result = service.remove(fx.projectId, worktree.worktreeId());

        assertThat(result.removed()).isFalse();
        assertThat(result.refusalReason()).contains("uncommitted changes");
        assertThat(worktree.path()).isDirectory();
    }

    @Test
    void removeRefusesAnAttachedSessionWithAClearReason(@TempDir Path tmp) throws Exception {
        Fixture fx = fixture(tmp);
        GhIssue closed = new GhIssue(48, "Closed but attached", "CLOSED", List.of(), "", "", "");
        WorktreeAndId worktree = createWorktree(fx, 48, "Closed but attached");
        SessionRegistry sessionRegistry = new SessionRegistry(fx.repository);
        sessionRegistry.attach(worktree.worktreeId(), worktree.path());
        try {
            ProjectWorktreesService service = service(fx, sessionRegistry, List.of(closed));

            ProjectWorktreesService.RemovalResult result = service.remove(fx.projectId, worktree.worktreeId());

            assertThat(result.removed()).isFalse();
            assertThat(result.refusalReason()).contains("attached");
            assertThat(worktree.path()).isDirectory();
        } finally {
            sessionRegistry.close(worktree.worktreeId());
        }
    }

    @Test
    void removeReportsNotFoundForAWorktreeIdOutsideTheProject(@TempDir Path tmp) throws Exception {
        Fixture fx = fixture(tmp);
        GhIssue closed = new GhIssue(49, "Belongs to a different project", "CLOSED", List.of(), "", "", "");
        WorktreeAndId worktree = createWorktree(fx, 49, "Belongs to a different project");
        fx.repository.recordAttach(worktree.worktreeId(), worktree.path(), Instant.now(), null);
        ProjectWorktreesService service = service(fx, List.of(closed));

        ProjectWorktreesService.RemovalResult wrongProject = service.remove(fx.projectId + 1, worktree.worktreeId());
        ProjectWorktreesService.RemovalResult unknownId = service.remove(fx.projectId, "no-such-worktree");

        assertThat(wrongProject.found()).isFalse();
        assertThat(unknownId.found()).isFalse();
        assertThat(worktree.path()).isDirectory();
    }

    @Test
    void runCleanupNowInvokesTheSameSweepAndTheListReflectsItAfterward(@TempDir Path tmp) throws Exception {
        Fixture fx = fixture(tmp);
        GhIssue closed = new GhIssue(50, "Swept on demand", "CLOSED", List.of(), "", "", "");
        WorktreeAndId worktree = createWorktree(fx, 50, "Swept on demand");
        fx.repository.recordAttach(worktree.worktreeId(), worktree.path(), Instant.now(), null);
        ProjectWorktreesService service = service(fx, List.of(closed));

        List<String> removed = service.runCleanupNow();

        assertThat(removed).containsExactly(worktree.worktreeId());
        assertThat(service.listForProject(fx.projectId)).isEmpty();
    }

    @Test
    void listIncludesACleanDetachedProjectAgentSessionWorktreeWithNoIssueNumber(@TempDir Path tmp) throws Exception {
        Fixture fx = fixture(tmp);
        WorktreeAndId agentSession = createProjectAgentSessionWorktree(fx);
        ProjectWorktreesService service = service(fx, List.of());

        List<ProjectWorktreesService.WorktreeRow> rows = service.listForProject(fx.projectId);

        assertThat(rows).containsExactly(
                new ProjectWorktreesService.WorktreeRow(agentSession.worktreeId(), null,
                        agentSession.path().toRealPath().toString(), true, false));
    }

    @Test
    void removeSucceedsForACleanDetachedProjectAgentSessionWorktree(@TempDir Path tmp) throws Exception {
        Fixture fx = fixture(tmp);
        WorktreeAndId agentSession = createProjectAgentSessionWorktree(fx);
        ProjectWorktreesService service = service(fx, List.of());

        ProjectWorktreesService.RemovalResult result = service.remove(fx.projectId, agentSession.worktreeId());

        assertThat(result.found()).isTrue();
        assertThat(result.removed()).isTrue();
        assertThat(agentSession.path()).doesNotExist();
    }

    @Test
    void removeRefusesAProjectAgentSessionWorktreeWithABranchCheckedOut(@TempDir Path tmp) throws Exception {
        Fixture fx = fixture(tmp);
        WorktreeAndId agentSession = createProjectAgentSessionWorktree(fx);
        // #554/ADR-107: a bare checkout with no commits at all is trivially identical
        // to origin/main and would count as landed -- an actual commit not reachable
        // from origin/main is what keeps this branch genuinely un-landed.
        run(agentSession.path(), "git", "checkout", "-b", "wip/1-do-the-thing");
        run(agentSession.path(), "git", "commit", "--allow-empty", "-m", "unshipped work");
        ProjectWorktreesService service = service(fx, List.of());

        ProjectWorktreesService.RemovalResult result = service.remove(fx.projectId, agentSession.worktreeId());

        assertThat(result.found()).isTrue();
        assertThat(result.removed()).isFalse();
        assertThat(result.refusalReason()).contains("outgrown scratch use");
        assertThat(agentSession.path()).isDirectory();
    }

    @Test
    void removeRefusesAProjectAgentSessionWorktreeWithCommitsNotOnOriginMain(@TempDir Path tmp) throws Exception {
        Fixture fx = fixture(tmp);
        WorktreeAndId agentSession = createProjectAgentSessionWorktree(fx);
        run(agentSession.path(), "git", "commit", "--allow-empty", "-m", "unpushed work on detached HEAD");
        ProjectWorktreesService service = service(fx, List.of());

        ProjectWorktreesService.RemovalResult result = service.remove(fx.projectId, agentSession.worktreeId());

        assertThat(result.found()).isTrue();
        assertThat(result.removed()).isFalse();
        assertThat(result.refusalReason()).contains("not yet reachable from origin/main");
        assertThat(agentSession.path()).isDirectory();
    }

    private record WorktreeAndId(String worktreeId, Path path) {
    }

    private record Fixture(Path projectRoot, long projectId, WorktreeSessionRepository repository,
            ProjectRepository projectRepository) {
    }

    private static Fixture fixture(Path tmp) throws IOException, InterruptedException {
        Path projectRoot = initTestRepo(tmp);
        WorktreeSessionRepository repository = TestSqliteDatabases.newRepository(tmp);
        ProjectRepository projectRepository = TestSqliteDatabases.newProjectRepository(tmp);
        long projectId = projectRepository.createReady("proj", projectRoot.toString(), projectRoot, "main", 1L, Instant.now()).id();
        return new Fixture(projectRoot, projectId, repository, projectRepository);
    }

    private static WorktreeAndId createWorktree(Fixture fx, int issueNumber, String title) throws IOException, InterruptedException {
        GhIssue issue = new GhIssue(issueNumber, title, "OPEN", List.of(), "", "", "");
        IssueWorktreeService worktreeService =
                new IssueWorktreeService(fx.repository, TestSqliteDatabases.newNoopAuthorization());
        ProjectGhResources creationGhResources = new ProjectGhResources(fx.projectRepository, ghAccountRepository(), tokenCipher(),
                (path, token) -> new FixedGhClient(List.of(issue)));
        WorktreeCreationService creationService =
                new WorktreeCreationService(creationGhResources, worktreeService, fx.projectRepository, fx.repository,
                        ghAccountRepository(), tokenCipher());

        WorktreeCreationService.StartedSession started = creationService.startSession(fx.projectId, issueNumber).orElseThrow();
        // #585: the sweep's per-issue discovery is git-native and synthesizes its own
        // id from the project and issue number -- it never reads started.worktreeId()
        // (the persisted, slug-bearing id WorktreeCreationService actually mints).
        String discoveryId = fx.projectId + "-" + issueNumber + "-worktree";
        return new WorktreeAndId(discoveryId, Path.of(started.workingDirectory()));
    }

    /** A project-agent-session-shaped sibling worktree (#339) — detached at origin/main, matching the naming convention {@link WorktreeCleanupSweeper#allProjectAgentSessionWorktrees()} discovers. */
    private static WorktreeAndId createProjectAgentSessionWorktree(Fixture fx) {
        String suffix = "abcd1234";
        Path worktreePath =
                fx.projectRoot().resolveSibling(WorktreeCreationService.repoName(fx.projectRoot()) + "-console-" + suffix);
        WorktreeCreationService.createDetachedWorktree(worktreePath, fx.projectRoot(), GitCredential.NONE);
        return new WorktreeAndId(fx.projectId() + "-console-" + suffix, worktreePath);
    }

    private static ProjectWorktreesService service(Fixture fx, List<GhIssue> issues) {
        return service(fx, new SessionRegistry(fx.repository), issues);
    }

    private static ProjectWorktreesService service(Fixture fx, SessionRegistry sessionRegistry, List<GhIssue> issues) {
        ProjectGhResources ghResources =
                new ProjectGhResources(fx.projectRepository, ghAccountRepository(), tokenCipher(),
                (path, token) -> new FixedGhClient(issues));
        WorktreeCleanupSweeper sweeper = new WorktreeCleanupSweeper(fx.projectRepository, ghResources,
                sessionRegistry, ghAccountRepository(), tokenCipher());
        return new ProjectWorktreesService(sweeper, sessionRegistry);
    }

    private static TokenCipher tokenCipher() {
        try {
            return new TokenCipher(new EncryptionKeyProvider(Files.createTempDirectory("gh-key").toString()));
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        }
    }

    private static GhAccountRepository ghAccountRepository() {
        try {
            return TestSqliteDatabases.newGhAccountRepository(Files.createTempDirectory("gh-accounts"));
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        }
    }

    /** A minimal local repo with an "origin" remote and a main branch — no network. */
    private static Path initTestRepo(Path dir) throws IOException, InterruptedException {
        Files.createDirectories(dir);
        Path bare = dir.resolve("origin.git");
        Path work = dir.resolve("work");
        Files.createDirectories(work);

        run(dir, "git", "init", "--bare", "-b", "main", bare.toString());
        run(dir, "git", "init", "-b", "main", work.toString());
        run(work, "git", "config", "user.email", "test@example.com");
        run(work, "git", "config", "user.name", "Test");
        Files.writeString(work.resolve("README.md"), "test repo");
        run(work, "git", "add", "README.md");
        run(work, "git", "commit", "-m", "initial commit");
        run(work, "git", "remote", "add", "origin", bare.toString());
        run(work, "git", "push", "origin", "main");
        run(work, "git", "branch", "--set-upstream-to=origin/main", "main");
        return work;
    }

    private static void run(Path cwd, String... command) throws IOException, InterruptedException {
        Process process = new ProcessBuilder(command).directory(cwd.toFile()).redirectErrorStream(true).start();
        String output = new String(process.getInputStream().readAllBytes());
        int exit = process.waitFor();
        if (exit != 0) {
            throw new AssertionError("Command failed (" + exit + "): " + String.join(" ", command) + "\n" + output);
        }
    }

    private static final class FixedGhClient implements GhClient {
        private final List<GhIssue> issues;

        FixedGhClient(List<GhIssue> issues) {
            this.issues = issues;
        }

        @Override
        public List<GhIssue> issues() {
            return issues;
        }

        @Override
        public List<GhPullRequest> pullRequests() {
            return List.of();
        }

        @Override
        public Optional<GhPullRequestDetail> pullRequestDetail(int number) {
            return Optional.empty();
        }
    }
}
