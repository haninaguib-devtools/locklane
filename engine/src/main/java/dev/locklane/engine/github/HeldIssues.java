package dev.locklane.engine.github;

import java.util.Set;

/**
 * The issue numbers of one project that something here is still held for (#1035) — a
 * work area on disk, or a running agent or shell. An issue deleted on GitHub is shown as
 * deleted while it is one of these, rather than dropped with the rest. An interface so
 * this package asks without knowing how work areas and sessions are stored.
 */
@FunctionalInterface
public interface HeldIssues {

    /** Nothing is ever held: a deleted issue is simply no longer listed. */
    HeldIssues NONE = projectId -> Set.of();

    Set<Integer> numbers(long projectId);
}
