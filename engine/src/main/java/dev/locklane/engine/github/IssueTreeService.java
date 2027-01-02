package dev.locklane.engine.github;

import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.stream.Collectors;

/**
 * Derives the initiative/task hierarchy from cached issue data: an issue nests under
 * issue n when GitHub's native parent/sub-issue relationship says so
 * ({@link GhIssue#parent()}, set via {@code gh issue edit --parent}), falling back to
 * the pre-#325 "Part of: #&lt;n&gt;" body-text convention for issues never re-parented
 * natively — but only when n actually carries the "initiative" label — an issue
 * pointing at a non-initiative (or at nothing that exists) is left standalone rather
 * than silently dropped or nested somewhere misleading (#21). Nesting is one level deep
 * only, matching this project's own two-working-levels pipeline rule (AGENTS.md). One
 * instance per project since #81 — not a Spring-managed singleton itself.
 *
 * <p>A deleted issue's node (#1035) is never an initiative and never a child: it carries
 * no parent, and its labels no longer make it one.
 */
public class IssueTreeService {

    private static final Pattern PART_OF = Pattern.compile("Part of:\\s*#(\\d+)");
    private static final String INITIATIVE_LABEL = "initiative";

    /** Newest-created-first, applied to the top-level list and to each initiative's children (#145). */
    private static final Comparator<GhIssue> NEWEST_FIRST = Comparator.comparing(GhIssue::createdAt).reversed();

    private final GhIssueCache cache;

    public IssueTreeService(GhIssueCache cache) {
        this.cache = cache;
    }

    public List<TreeNode> tree() {
        return tree(Set.of());
    }

    /**
     * As {@link #tree()}, plus (#1035) one standalone node in state
     * {@link GhIssueCache#DELETED} for each of {@code heldNumbers} — issues with a work
     * area or an agent still here — that GitHub confirms was deleted, so it is shown as
     * deleted instead of vanishing with its work area. Any other deleted issue is simply
     * no longer listed; an initiative that is gone leaves its living children standalone,
     * as any issue pointing at a parent that is not there already is.
     */
    public List<TreeNode> tree(Set<Integer> heldNumbers) {
        List<GhIssue> issues = new ArrayList<>(cache.issues());
        heldNumbers.stream().sorted().forEach(number -> cache.deletedIssue(number).ifPresent(issues::add));
        Set<Integer> initiativeNumbers = issues.stream()
                .filter(i -> !GhIssueCache.DELETED.equals(i.state()))
                .filter(i -> i.labels().contains(INITIATIVE_LABEL))
                .map(GhIssue::number)
                .collect(Collectors.toSet());

        Map<Integer, List<GhIssue>> childrenByInitiative = new HashMap<>();
        List<GhIssue> topLevel = new ArrayList<>();
        for (GhIssue issue : issues) {
            if (initiativeNumbers.contains(issue.number())) {
                topLevel.add(issue);
                continue;
            }
            Optional<Integer> parent = GhIssueCache.DELETED.equals(issue.state())
                    ? Optional.empty()
                    : parentOf(issue).filter(initiativeNumbers::contains);
            if (parent.isPresent()) {
                childrenByInitiative.computeIfAbsent(parent.get(), k -> new ArrayList<>()).add(issue);
            } else {
                topLevel.add(issue);
            }
        }
        topLevel.sort(NEWEST_FIRST);

        List<TreeNode> nodes = new ArrayList<>();
        for (GhIssue issue : topLevel) {
            if (!initiativeNumbers.contains(issue.number())) {
                nodes.add(new TreeNode(
                        issue.number(), issue.title(), "TASK", issue.state(), hasActiveBranch(issue), issue.labels(), issue.author(),
                        List.of()));
                continue;
            }
            List<GhIssue> children = childrenByInitiative.getOrDefault(issue.number(), new ArrayList<>());
            children.sort(NEWEST_FIRST);
            List<TreeNode> childNodes = children.stream()
                    .map(child -> new TreeNode(
                            child.number(), child.title(), "TASK", child.state(), hasActiveBranch(child), child.labels(), child.author(),
                            List.of()))
                    .toList();
            nodes.add(new TreeNode(
                    issue.number(), issue.title(), "INITIATIVE", issue.state(), hasActiveBranch(issue), issue.labels(), issue.author(),
                    childNodes));
        }
        return nodes;
    }

    /** Same signal as {@link IssueDetailService#detail(int)}'s {@code branch} field (#110). */
    private boolean hasActiveBranch(GhIssue issue) {
        return cache.pullRequestForIssue(issue.number()).isPresent();
    }

    private static Optional<Integer> parentOf(GhIssue issue) {
        if (issue.parent() != null) {
            return Optional.of(issue.parent());
        }
        Matcher m = PART_OF.matcher(issue.body());
        return m.find() ? Optional.of(Integer.parseInt(m.group(1))) : Optional.empty();
    }
}
