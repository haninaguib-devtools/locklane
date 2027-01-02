package dev.locklane.engine.persistence;

import dev.locklane.engine.github.HeldIssues;
import org.springframework.stereotype.Service;

import java.util.Set;
import java.util.TreeSet;

/**
 * {@link HeldIssues} from what this package knows (#1035): an issue is held while a
 * session of it is recorded ({@link IssueWorktreeService}) or git still has its work
 * area registered ({@link WorktreeCleanupSweeper#issueWorktreesOf}) — the second
 * because closing an agent deletes its session row while the work area stays (#585).
 */
@Service
public class HeldIssueNumbers implements HeldIssues {

    private final ProjectRepository projectRepository;
    private final IssueWorktreeService issueWorktreeService;
    private final WorktreeCleanupSweeper sweeper;

    public HeldIssueNumbers(ProjectRepository projectRepository, IssueWorktreeService issueWorktreeService,
            WorktreeCleanupSweeper sweeper) {
        this.projectRepository = projectRepository;
        this.issueWorktreeService = issueWorktreeService;
        this.sweeper = sweeper;
    }

    @Override
    public Set<Integer> numbers(long projectId) {
        Set<Integer> numbers = new TreeSet<>(issueWorktreeService.issueNumbersWithSessions(projectId));
        projectRepository.findById(projectId)
                .filter(project -> project.status() == ProjectStatus.READY)
                .ifPresent(project -> sweeper.issueWorktreesOf(project)
                        .forEach(worktree -> numbers.add(worktree.issueNumber())));
        return numbers;
    }
}
