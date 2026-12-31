package dev.locklane.engine.github;

import dev.locklane.engine.github.GhIssueCacheIncrementalTest.FakeRepo;
import dev.locklane.engine.persistence.ProjectRepository;
import dev.locklane.engine.persistence.TestSqliteDatabases;
import dev.locklane.engine.security.EncryptionKeyProvider;
import dev.locklane.engine.security.TokenCipher;
import dev.locklane.engine.ws.EventBroadcaster;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.http.HttpStatus;

import java.io.IOException;
import java.nio.file.Path;
import java.time.Duration;
import java.time.Instant;
import java.util.HashSet;
import java.util.List;
import java.util.Set;

import static dev.locklane.engine.github.GhIssueCacheIncrementalTest.issue;
import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;

/**
 * #1035: an issue deleted on GitHub leaves the sidenav on the next refresh, without a
 * restart — and stays, shown as deleted, while a work area or session of it is held.
 */
class DeletedIssueTest {

    @Test
    void anIssueDeletedOnGitHubIsGoneAfterOneFreshTree(@TempDir Path root) throws IOException {
        FakeRepo repo = new FakeRepo();
        repo.issues.add(issue(1, "One", "2026-09-01T00:00:00Z"));
        repo.issues.add(issue(2, "Two", "2026-09-02T00:00:00Z"));
        Fixture fixture = new Fixture(root, repo);
        fixture.resources.refreshAll();
        repo.calls.clear();

        // Deleted, and GitHub now answers 410 for it. It was not the newest-updated
        // issue, so the change probe still answers 304: only the count gives it away.
        repo.issues.remove(0);
        repo.presence.put(1, GhClient.IssuePresence.GONE);
        TreeResponse tree = fixture.controller.tree(fixture.projectId, true).getBody();

        assertThat(tree.nodes()).extracting(TreeNode::number).containsExactly(2);
        assertThat(repo.calls).containsExactly("probe W/\"1\"", "totals", "issues", "pullRequests");
        assertThat(fixture.controller.detail(fixture.projectId, 1).getStatusCode()).isEqualTo(HttpStatus.NOT_FOUND);
    }

    @Test
    void aDeletedInitiativeLeavesItsLivingChildrenStandalone(@TempDir Path root) throws IOException {
        FakeRepo repo = new FakeRepo();
        repo.issues.add(new GhIssue(1, "Parent", "OPEN", List.of("initiative"), "", "2026-08-01T00:00:00Z",
                "2026-09-01T00:00:00Z"));
        repo.issues.add(new GhIssue(2, "Native child", "OPEN", List.of(), "", "2026-08-02T00:00:00Z",
                "2026-09-02T00:00:00Z", 1));
        repo.issues.add(new GhIssue(3, "Body-text child", "OPEN", List.of(), "Part of: #1", "2026-08-03T00:00:00Z",
                "2026-09-03T00:00:00Z"));
        Fixture fixture = new Fixture(root, repo);
        fixture.resources.refreshAll();
        assertThat(fixture.controller.tree(fixture.projectId, false).getBody().nodes())
                .extracting(TreeNode::number).containsExactly(1);

        repo.issues.remove(0); // the children still name it as their parent
        repo.presence.put(1, GhClient.IssuePresence.GONE);
        TreeResponse tree = fixture.controller.tree(fixture.projectId, true).getBody();

        assertThat(tree.nodes()).extracting(TreeNode::number, TreeNode::kind)
                .containsExactly(org.assertj.core.api.Assertions.tuple(3, "TASK"),
                        org.assertj.core.api.Assertions.tuple(2, "TASK"));
        assertThat(tree.nodes()).allMatch(node -> node.children().isEmpty());
    }

    @Test
    void aDeletedIssueWithAWorkAreaIsShownAsDeletedInsteadOfVanishing(@TempDir Path root) throws IOException {
        FakeRepo repo = new FakeRepo();
        repo.issues.add(new GhIssue(1, "Held", "OPEN", List.of("initiative"), "the body", "2026-08-01T00:00:00Z",
                "2026-09-01T00:00:00Z"));
        repo.issues.add(issue(2, "Two", "2026-09-02T00:00:00Z"));
        Fixture fixture = new Fixture(root, repo);
        fixture.held.add(1);
        fixture.resources.refreshAll();

        repo.issues.remove(0);
        repo.presence.put(1, GhClient.IssuePresence.GONE);
        TreeResponse tree = fixture.controller.tree(fixture.projectId, true).getBody();

        assertThat(tree.nodes()).extracting(TreeNode::number, TreeNode::state, TreeNode::title, TreeNode::kind)
                .containsExactlyInAnyOrder(
                        org.assertj.core.api.Assertions.tuple(2, "OPEN", "Two", "TASK"),
                        org.assertj.core.api.Assertions.tuple(1, "DELETED", "Held", "TASK"));
        // Its page still opens, and says so; nothing else treats it as an issue.
        GhIssue page = fixture.controller.detail(fixture.projectId, 1).getBody();
        assertThat(page.state()).isEqualTo("DELETED");
        assertThat(page.title()).isEqualTo("Held");
        assertThat(fixture.cache().issue(1)).isEmpty();
        assertThat(fixture.cache().issues()).extracting(GhIssue::number).containsExactly(2);

        // GitHub is asked about it once, however often the tree is read.
        repo.calls.clear();
        fixture.controller.tree(fixture.projectId, false);
        assertThat(repo.calls).isEmpty();
    }

    @Test
    void aHeldIssueMissedOnlyAfterARestartIsStillShownAsDeleted(@TempDir Path root) throws IOException {
        // The first fetch after a restart never saw #7: there is no last sight of it.
        FakeRepo repo = new FakeRepo();
        repo.issues.add(issue(2, "Two", "2026-09-02T00:00:00Z"));
        repo.presence.put(7, GhClient.IssuePresence.GONE);
        Fixture fixture = new Fixture(root, repo);
        fixture.held.add(7);
        fixture.resources.refreshAll();

        TreeResponse tree = fixture.controller.tree(fixture.projectId, false).getBody();

        assertThat(tree.nodes()).extracting(TreeNode::number, TreeNode::state)
                .containsExactlyInAnyOrder(org.assertj.core.api.Assertions.tuple(2, "OPEN"),
                        org.assertj.core.api.Assertions.tuple(7, "DELETED"));
    }

    @Test
    void aTransferredIssueIsNotTreatedAsDeleted(@TempDir Path root) throws IOException {
        FakeRepo repo = new FakeRepo();
        repo.issues.add(issue(1, "Moved", "2026-09-01T00:00:00Z"));
        repo.issues.add(issue(2, "Two", "2026-09-02T00:00:00Z"));
        Fixture fixture = new Fixture(root, repo);
        fixture.held.add(1);
        fixture.resources.refreshAll();

        repo.issues.remove(0);
        repo.presence.put(1, GhClient.IssuePresence.PRESENT); // GitHub redirects to where it went
        TreeResponse tree = fixture.controller.tree(fixture.projectId, true).getBody();

        assertThat(tree.nodes()).extracting(TreeNode::state).doesNotContain("DELETED");
        assertThat(fixture.controller.detail(fixture.projectId, 1).getStatusCode()).isEqualTo(HttpStatus.NOT_FOUND);
    }

    @Test
    void anIssueGitHubCouldNotBeAskedAboutIsNotReportedAsDeleted(@TempDir Path root) throws IOException {
        FakeRepo repo = new FakeRepo();
        repo.issues.add(issue(2, "Two", "2026-09-02T00:00:00Z"));
        repo.failPresence = true;
        Fixture fixture = new Fixture(root, repo);
        fixture.held.add(7);
        fixture.resources.refreshAll();

        assertThat(fixture.controller.tree(fixture.projectId, false).getBody().nodes())
                .extracting(TreeNode::number).containsExactly(2);

        // ...and is asked about again once GitHub answers.
        repo.failPresence = false;
        repo.presence.put(7, GhClient.IssuePresence.GONE);
        assertThat(fixture.controller.tree(fixture.projectId, false).getBody().nodes())
                .extracting(TreeNode::number).containsExactlyInAnyOrder(2, 7);
    }

    @Test
    void theScheduledPollComparesCountsOncePerDeletionCheckIntervalAndDropsADeletedIssue() {
        FakeRepo repo = new FakeRepo();
        repo.issues.add(issue(1, "One", "2026-09-01T00:00:00Z"));
        repo.issues.add(issue(2, "Two", "2026-09-02T00:00:00Z"));
        ProjectGhResourcesSchedulingTest.MutableClock clock = new ProjectGhResourcesSchedulingTest.MutableClock();
        GhIssueCache cache = new GhIssueCache(repo, clock);
        Duration day = Duration.ofDays(1);
        Duration fiveMinutes = Duration.ofMinutes(5);
        cache.refreshOnSchedule(day, fiveMinutes); // cold: a full fetch, which needs no count
        repo.issues.remove(0);

        repo.calls.clear();
        clock.advance(Duration.ofSeconds(30));
        assertThat(cache.refreshOnSchedule(day, fiveMinutes)).isTrue();
        assertThat(repo.calls).as("the first comparison").containsExactly(
                "probe W/\"1\"", "totals", "issues", "pullRequests");
        assertThat(cache.issues()).extracting(GhIssue::number).containsExactly(2);

        repo.calls.clear();
        clock.advance(Duration.ofMinutes(4));
        cache.refreshOnSchedule(day, fiveMinutes);
        assertThat(repo.calls).as("inside the interval: the probe alone").containsExactly("probe W/\"1\"");

        repo.calls.clear();
        clock.advance(Duration.ofMinutes(1));
        assertThat(cache.refreshOnSchedule(day, fiveMinutes)).isFalse();
        assertThat(repo.calls).as("counts agree: no full fetch").containsExactly("probe W/\"1\"", "totals");
    }

    @Test
    void aCountGitHubKeepsReportingHigherThanItsListingDoesNotRefetchEveryTime() {
        // GitHub counting something it does not list must not cost a full fetch per check.
        FakeRepo repo = new FakeRepo() {
            @Override
            public java.util.Optional<Totals> totals() {
                calls.add("totals");
                return java.util.Optional.of(new Totals(issues.size() + 1, pullRequests.size()));
            }
        };
        repo.issues.add(issue(1, "One", "2026-09-01T00:00:00Z"));
        GhIssueCache cache = new GhIssueCache(repo);
        cache.refresh();
        repo.calls.clear();

        cache.refreshOnRequest();
        assertThat(repo.calls).containsExactly("probe W/\"1\"", "totals", "issues", "pullRequests");

        repo.calls.clear();
        cache.refreshOnRequest();
        assertThat(repo.calls).containsExactly("probe W/\"1\"", "totals");
    }

    private static final class Fixture {
        final ProjectGhResources resources;
        final IssueController controller;
        final long projectId;
        final Set<Integer> held = new HashSet<>();

        Fixture(Path root, FakeRepo repo) throws IOException {
            ProjectRepository projectRepository = TestSqliteDatabases.newProjectRepository(root);
            projectId = projectRepository.createReady("myproj", "url", root.resolve("myproj"), "main", 1L,
                    Instant.now()).id();
            resources = new ProjectGhResources(projectRepository, TestSqliteDatabases.newGhAccountRepository(root),
                    new TokenCipher(new EncryptionKeyProvider(root.toString())), (path, token) -> repo);
            controller = new IssueController(resources, mock(EventBroadcaster.class), id -> held);
        }

        GhIssueCache cache() {
            return resources.forProject(projectId).orElseThrow().cache();
        }
    }
}
