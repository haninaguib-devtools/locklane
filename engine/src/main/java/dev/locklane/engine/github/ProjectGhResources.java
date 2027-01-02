package dev.locklane.engine.github;

import com.fasterxml.jackson.databind.ObjectMapper;
import dev.locklane.engine.persistence.GhAccountRepository;
import dev.locklane.engine.persistence.ProjectRecord;
import dev.locklane.engine.persistence.ProjectRepository;
import dev.locklane.engine.persistence.ProjectStatus;
import dev.locklane.engine.security.TokenCipher;
import dev.locklane.engine.ws.EventBroadcaster;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;

import java.nio.file.Path;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.Executor;
import java.util.concurrent.locks.ReentrantLock;
import java.util.function.BiFunction;

/**
 * Builds and caches one {@link ProjectGhContext} per project (#81) — each with its
 * own {@link CliGhClient} scoped to that project's own workarea and (if stored) its
 * own decrypted token, replacing the single shared {@code GhClient} bean every
 * project used to fetch through. Refreshed on the same schedule {@link GhIssueCache}
 * used to refresh itself before it stopped being a singleton bean.
 */
@Service
public class ProjectGhResources {

    private static final Logger log = LoggerFactory.getLogger(ProjectGhResources.class);
    private static final long REFRESH_INTERVAL_MS = 30_000;
    private static final Duration REFRESH_INTERVAL = Duration.ofMillis(REFRESH_INTERVAL_MS);
    /** How often to poll while no browser is connected (#991), unless configured otherwise. */
    static final Duration DEFAULT_IDLE_INTERVAL = Duration.ofMinutes(5);
    /** How often a project's cache is re-fetched in full (#995), unless configured otherwise. */
    static final Duration DEFAULT_FULL_FETCH_INTERVAL = Duration.ofDays(1);
    /** How often the poll compares the repo's counts with a project's cache (#1035), unless configured otherwise. */
    static final Duration DEFAULT_DELETION_CHECK_INTERVAL = Duration.ofMinutes(5);

    private final ProjectRepository projectRepository;
    private final GhAccountRepository ghAccountRepository;
    private final TokenCipher tokenCipher;
    private final EventBroadcaster eventBroadcaster;
    private final BiFunction<Path, String, GhClient> clientFactory;
    private final Map<Long, ProjectGhContext> contexts = new ConcurrentHashMap<>();
    private volatile CredentialRenewer credentialRenewer = CredentialRenewer.NONE;
    private final Clock clock;
    private final Duration idleInterval;
    private final Duration fullFetchInterval;
    private final Duration deletionCheckInterval;
    private final Executor connectRefreshExecutor;
    // #991: one refreshAll at a time -- the scheduled tick and a connect-triggered one.
    private final ReentrantLock refreshing = new ReentrantLock();
    // When the most recent refreshAll started; null until the first.
    private volatile Instant lastRefreshStartedAt;

    @Autowired
    public ProjectGhResources(ProjectRepository projectRepository, GhAccountRepository ghAccountRepository,
            TokenCipher tokenCipher, EventBroadcaster eventBroadcaster,
            @Value("${locklane.github.issue-poll.idle-interval-ms:300000}") long idleIntervalMs,
            @Value("${locklane.github.issue-poll.full-refresh-interval-ms:86400000}") long fullFetchIntervalMs,
            @Value("${locklane.github.issue-poll.deletion-check-interval-ms:300000}") long deletionCheckIntervalMs) {
        this(projectRepository, ghAccountRepository, tokenCipher, eventBroadcaster, CliGhClient::new,
                Clock.systemUTC(), Duration.ofMillis(idleIntervalMs), Duration.ofMillis(fullFetchIntervalMs),
                Duration.ofMillis(deletionCheckIntervalMs), ProjectGhResources::refreshOnItsOwnThread);
        // Only here, the production path: the test constructors' broadcasters have no
        // clients, and a test drives clientConnected() itself.
        eventBroadcaster.onClientConnected(this::clientConnected);
    }

    /**
     * Test-only: swaps in a fake client instead of shelling out to a real gh
     * process, and a broadcaster with no registered sessions since these tests
     * don't care about the events channel. Public so tests outside this package
     * (e.g. persistence's {@code WorktreeCreationServiceTest}) can build one
     * directly rather than needing a real {@code gh} on PATH.
     */
    public ProjectGhResources(ProjectRepository projectRepository, GhAccountRepository ghAccountRepository,
            TokenCipher tokenCipher, BiFunction<Path, String, GhClient> clientFactory) {
        this(projectRepository, ghAccountRepository, tokenCipher, new EventBroadcaster(new ObjectMapper()),
                clientFactory);
    }

    public ProjectGhResources(ProjectRepository projectRepository, GhAccountRepository ghAccountRepository,
            TokenCipher tokenCipher, EventBroadcaster eventBroadcaster, BiFunction<Path, String, GhClient> clientFactory) {
        this(projectRepository, ghAccountRepository, tokenCipher, eventBroadcaster, clientFactory, Clock.systemUTC(),
                DEFAULT_IDLE_INTERVAL, DEFAULT_FULL_FETCH_INTERVAL, ProjectGhResources::refreshOnItsOwnThread);
    }

    /**
     * Test-only (#991, #995): a controllable clock, idle and full-fetch intervals, and an
     * executor a test can run inline.
     */
    ProjectGhResources(ProjectRepository projectRepository, GhAccountRepository ghAccountRepository,
            TokenCipher tokenCipher, EventBroadcaster eventBroadcaster, BiFunction<Path, String, GhClient> clientFactory,
            Clock clock, Duration idleInterval, Duration fullFetchInterval, Executor connectRefreshExecutor) {
        this(projectRepository, ghAccountRepository, tokenCipher, eventBroadcaster, clientFactory, clock, idleInterval,
                fullFetchInterval, DEFAULT_DELETION_CHECK_INTERVAL, connectRefreshExecutor);
    }

    /** Test-only (#1035): as above, with the deletion-check interval too. */
    ProjectGhResources(ProjectRepository projectRepository, GhAccountRepository ghAccountRepository,
            TokenCipher tokenCipher, EventBroadcaster eventBroadcaster, BiFunction<Path, String, GhClient> clientFactory,
            Clock clock, Duration idleInterval, Duration fullFetchInterval, Duration deletionCheckInterval,
            Executor connectRefreshExecutor) {
        this.projectRepository = projectRepository;
        this.ghAccountRepository = ghAccountRepository;
        this.tokenCipher = tokenCipher;
        this.eventBroadcaster = eventBroadcaster;
        this.clientFactory = clientFactory;
        this.clock = clock;
        this.idleInterval = idleInterval;
        this.fullFetchInterval = fullFetchInterval;
        this.deletionCheckInterval = deletionCheckInterval;
        this.connectRefreshExecutor = connectRefreshExecutor;
    }

    /** Off the WebSocket handshake thread, which must not wait on gh. */
    private static void refreshOnItsOwnThread(Runnable refresh) {
        Thread.ofVirtual().name("gh-refresh-on-connect").start(refresh);
    }

    /**
     * Empty for an unknown project id — never resolves any other project's context.
     * A project that is not {@link ProjectStatus#READY} gets a context that answers
     * with no issues and no PRs, never cached and never refreshed: a
     * {@link ProjectStatus#FAILED} project's clone did not complete (#569), and a
     * {@link ProjectStatus#CLONING} project's clone has not created its workarea yet
     * (#671) — either way the directory does not exist, and running {@code gh} there
     * could only fail with a misleading "is gh installed" warning that hid the real
     * state. Not caching it means the first lookup after the project turns ready (or a
     * successful retry) sees a real context.
     */
    public Optional<ProjectGhContext> forProject(long projectId) {
        ProjectGhContext existing = contexts.get(projectId);
        if (existing != null) {
            return Optional.of(existing);
        }
        return projectRepository.findById(projectId)
                .map(project -> project.status() != ProjectStatus.READY
                        ? buildWithoutCheckout(project)
                        : contexts.computeIfAbsent(projectId, id -> build(project)));
    }

    /** Forces the next lookup to rebuild the client/cache — e.g. after the stored token changes (#81). */
    public void evict(long projectId) {
        contexts.remove(projectId);
    }

    /**
     * Registers who to ask when a project's fetch fails with {@code Bad credentials}
     * (#656). {@link GhTokenRenewalService} registers itself at construction; with
     * nothing registered a 401 is reported exactly as before, and nothing retries.
     * Kept as a hook rather than a constructor dependency because the renewer needs
     * {@link #evict} — a constructor dependency both ways would be a bean cycle.
     */
    public void onBadCredentials(CredentialRenewer renewer) {
        this.credentialRenewer = renewer == null ? CredentialRenewer.NONE : renewer;
    }

    /**
     * Polls every {@link ProjectStatus#READY} project in the repository (#763) --
     * not merely every context that happens to be cached: a token renewal evicts every
     * project of the renewed account, and an idle sidenav never sends the request that
     * would rebuild one, since it is waiting for the very event this poll produces. A
     * missing context is built through {@link #forProject} first, exactly as a request
     * would build it. A project that is still cloning or failed to clone is skipped: it
     * has no checkout to run {@code gh} in, and {@link #forProject} would hand back an
     * empty, uncached context for it anyway.
     *
     * <p>Runs once immediately when the engine starts (#786) -- {@code initialDelay =
     * 0} below, rather than waiting out the first {@link #REFRESH_INTERVAL_MS} the way
     * every later tick does -- so a person signing back in right after an install or
     * update finds every ready project's cache already warm instead of paying the
     * cold-fetch delay. That first run happens on the scheduler's own thread pool
     * (sized in {@code application.yml} precisely so a slow tick here cannot starve
     * the other scheduled jobs, #763), so it never delays engine startup itself, and a
     * project whose fetch is slow or fails still leaves every other project to warm
     * normally -- the same per-project isolation this method already gave the
     * periodic poll, applying unchanged to its first run.
     *
     * <p>Diffs each project's cache against its previous state and publishes
     * `issuesChanged` (#129) where it moved, and `githubRefreshStatus` (#619) where
     * the fetch's outcome moved -- started failing, stopped failing, or failing with
     * different text -- so the sidenav learns that GitHub is unreachable without
     * anyone clicking anything. One project's failure never skips the others: each is
     * refreshed inside its own {@code try}.
     *
     * <p>A fetch that fails with {@code Bad credentials} asks the registered
     * {@link CredentialRenewer} for one renewal (#656); if it got one, the project's
     * context is rebuilt with the renewed token and fetched once more in the same
     * tick, so a renewed account recovers here rather than a poll later. A retry that
     * still answers 401 tells the renewer, which marks the account as needing
     * reconnection so nothing retries it again.
     *
     * <p>Once per deletion-check interval (#1035, {@code
     * locklane.github.issue-poll.deletion-check-interval-ms}, 5 min by default) a
     * project's refresh also compares the repo's issue and PR counts with its cache, and
     * fetches everything again when they disagree -- how an issue deleted on GitHub
     * leaves the sidenav without waiting for the daily full fetch.
     *
     * <p>Only runs when {@link #refreshDue} says so (#991): every tick while a browser is
     * connected to the events channel, and once per idle interval while none is.
     */
    @Scheduled(fixedDelay = REFRESH_INTERVAL_MS, initialDelay = 0)
    void scheduledRefresh() {
        if (refreshDue()) {
            refreshing.lock();
            try {
                refreshAll();
            } finally {
                refreshing.unlock();
            }
        }
    }

    /**
     * The scheduling decision (#991): nobody watching means nobody sees the result, so
     * with no events-channel client connected the poll drops from every
     * {@link #REFRESH_INTERVAL_MS} to once per idle interval ({@code
     * locklane.github.issue-poll.idle-interval-ms}, 5 min by default) -- still often
     * enough to keep the cache usable for the worktree sweeper and push notifications
     * that read it. The first tick after startup is always due (#786).
     */
    boolean refreshDue() {
        Instant last = lastRefreshStartedAt;
        if (last == null || eventBroadcaster.connectedClientCount() > 0) {
            return true;
        }
        return !Duration.between(last, clock.instant()).minus(idleInterval).isNegative();
    }

    /**
     * A client just connected (#991): if the last poll is older than one active tick --
     * i.e. the poll has been idling -- refresh right away, so the first thing it sees
     * is current, rather than waiting up to a whole idle interval. Skipped while a
     * refresh is already running, which is about to be current anyway.
     */
    void clientConnected() {
        Instant last = lastRefreshStartedAt;
        if (last != null && Duration.between(last, clock.instant()).compareTo(REFRESH_INTERVAL) < 0) {
            return;
        }
        connectRefreshExecutor.execute(() -> {
            if (!refreshing.tryLock()) {
                return;
            }
            try {
                refreshAll();
            } catch (RuntimeException e) {
                log.error("Issue/PR refresh on client connect failed", e);
            } finally {
                refreshing.unlock();
            }
        });
    }

    void refreshAll() {
        lastRefreshStartedAt = clock.instant();
        for (ProjectRecord project : projectRepository.findAll()) {
            if (project.status() != ProjectStatus.READY) {
                continue;
            }
            long projectId = project.id();
            try {
                Optional<ProjectGhContext> found = forProject(projectId);
                if (found.isEmpty()) {
                    continue; // deleted since the listing above
                }
                ProjectGhContext context = found.get();
                GhRefreshStatus before = context.cache().status();
                boolean changed = context.cache().refreshOnSchedule(fullFetchInterval, deletionCheckInterval);
                GhRefreshStatus after = context.cache().status();
                if (isBadCredentials(after) && credentialRenewer.renewForProject(projectId)) {
                    Optional<ProjectGhContext> rebuilt = forProject(projectId);
                    if (rebuilt.isPresent()) {
                        changed = rebuilt.get().cache().refreshOnSchedule(fullFetchInterval, deletionCheckInterval);
                        after = rebuilt.get().cache().status();
                        if (isBadCredentials(after)) {
                            credentialRenewer.renewalDidNotHelp(projectId);
                        }
                    }
                }
                broadcastStatusIfMoved(eventBroadcaster, projectId, before, after);
                if (changed) {
                    eventBroadcaster.broadcast("issuesChanged", Map.of("projectId", projectId));
                }
            } catch (RuntimeException e) {
                log.error("Scheduled issue/PR refresh failed for project {}", projectId, e);
            }
        }
    }

    /** The failure text {@code CliGhClient} folds a rejected token's stderr into (#619): {@code gh exited 1: HTTP 401: Bad credentials ...}. */
    private static boolean isBadCredentials(GhRefreshStatus status) {
        return status.failing() && status.failure() != null && status.failure().contains("Bad credentials");
    }

    /**
     * What {@link #refreshAll} asks when a project's token is refused (#656). The
     * implementation is {@link GhTokenRenewalService}; the interface keeps this class
     * free of any dependency on it.
     */
    public interface CredentialRenewer {
        /** Does nothing and never authorizes a retry — the state before any renewer registers. */
        CredentialRenewer NONE = new CredentialRenewer() {
            @Override
            public boolean renewForProject(long projectId) {
                return false;
            }

            @Override
            public void renewalDidNotHelp(long projectId) {
            }
        };

        /** Renews the account behind {@code projectId} now; {@code true} when a fresh token is stored and the project evicted, so a retry is worth making. */
        boolean renewForProject(long projectId);

        /** The retry {@link #renewForProject} authorized was refused too: the account is done until a human reconnects it. */
        void renewalDidNotHelp(long projectId);
    }

    /**
     * Broadcasts {@code githubRefreshStatus} (#619) when the fetch outcome for a
     * project differs from what it was before the refresh. Shared with
     * {@link IssueController}'s forced refresh so both paths report the same way.
     * The payload mirrors {@link GhRefreshStatus}; {@code failure} and
     * {@code lastSuccessAt} are absent rather than null when unset, since
     * {@link Map#of} rejects null values.
     */
    static void broadcastStatusIfMoved(EventBroadcaster broadcaster, long projectId,
            GhRefreshStatus before, GhRefreshStatus after) {
        if (before.sameOutcomeAs(after)) {
            return;
        }
        Map<String, Object> fields = new LinkedHashMap<>();
        fields.put("projectId", projectId);
        fields.put("failing", after.failing());
        if (after.failure() != null) {
            fields.put("failure", after.failure());
        }
        if (after.lastSuccessAt() != null) {
            fields.put("lastSuccessAt", after.lastSuccessAt().toString());
        }
        broadcaster.broadcast("githubRefreshStatus", fields);
    }

    /** A context for a project with no checkout to run {@code gh} in (#569, #671): empty issues, empty PRs. */
    private static ProjectGhContext buildWithoutCheckout(ProjectRecord project) {
        log.debug("Project {} is {} and has no checkout; serving an empty issue tree instead of running gh",
                project.id(), project.status());
        GhClient client = new NoCheckoutGhClient();
        GhIssueCache cache = new GhIssueCache(client);
        IssueDetailService detailService =
                new IssueDetailService(cache, client, project.workareaPath().toString(), project.defaultBranch());
        IssueTreeService treeService = new IssueTreeService(cache);
        return new ProjectGhContext(client, cache, detailService, treeService);
    }

    /** Stands in for {@link CliGhClient} when there is no directory to run {@code gh} in (#569). */
    private static final class NoCheckoutGhClient implements GhClient {
        @Override
        public List<GhIssue> issues() {
            return List.of();
        }

        @Override
        public List<GhPullRequest> pullRequests() {
            return List.of();
        }

        @Override
        public Optional<GhPullRequestDetail> pullRequestDetail(int number) {
            return Optional.empty();
        }

        @Override
        public List<GhLabel> labels() {
            return List.of();
        }

        @Override
        public void updateIssueLabels(int number, List<String> add, List<String> remove) {
            // No checkout to run gh in (#569); nothing to update.
        }
    }

    private ProjectGhContext build(ProjectRecord project) {
        String token = projectRepository.findGithubAccountId(project.id())
                .flatMap(ghAccountRepository::findEncryptedToken)
                .map(tokenCipher::decrypt)
                .orElse(null);
        GhClient client = clientFactory.apply(project.workareaPath(), token);
        GhIssueCache cache = new GhIssueCache(client);
        IssueDetailService detailService =
                new IssueDetailService(cache, client, project.workareaPath().toString(), project.defaultBranch());
        IssueTreeService treeService = new IssueTreeService(cache);
        return new ProjectGhContext(client, cache, detailService, treeService);
    }
}
