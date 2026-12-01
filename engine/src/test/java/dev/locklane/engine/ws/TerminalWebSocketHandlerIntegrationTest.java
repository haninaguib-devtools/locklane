package dev.locklane.engine.ws;

import dev.locklane.engine.persistence.ProjectRepository;
import dev.locklane.engine.persistence.UserRepository;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.web.socket.TextMessage;
import org.springframework.web.socket.WebSocketSession;
import org.springframework.web.socket.handler.TextWebSocketHandler;

import java.nio.file.Path;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.function.Supplier;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * Covers #7's done-when end to end, over a real network connection (not in-process):
 * a client attaches, exchanges terminal I/O, disconnects without killing the
 * session, and a new connection sees output produced while it was gone. Since #50,
 * the endpoint requires an authenticated session, so every connection here logs in
 * first via {@link AuthenticatedWebSocketClients} rather than connecting anonymously.
 * Each test gives its user a real project of its own and prefixes its worktree id
 * with that project's id, so #242's project-owner-derived authorization (covered by
 * {@code WebSocketSessionOwnershipIntegrationTest}, not here) is satisfied by actual
 * ownership. Before #394 these logged in as an admin instead and leaned on the role
 * exemption ADR-105 withdrew; that is no longer available, and the point of this
 * class is terminal I/O, not authorization.
 */
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
class TerminalWebSocketHandlerIntegrationTest {

    @LocalServerPort
    int port;

    @Autowired
    private UserRepository userRepository;

    @Autowired
    private PasswordEncoder passwordEncoder;

    @Autowired
    private ProjectRepository projectRepository;

    @Test
    void aClientCanAttachAndExchangeLiveTerminalIoOverTheNetwork(@TempDir Path workDir) throws Exception {
        String cookie = AuthenticatedWebSocketClients.loginAs(port, userRepository, passwordEncoder,
                "ws-handler-a", "password-a");
        String worktreeId = ownedWorktreeId("ws-handler-a", "ws-worktree-a");
        RecordingHandler client = new RecordingHandler();
        WebSocketSession session = AuthenticatedWebSocketClients.connect(client, cookie, uri(worktreeId, workDir));

        session.sendMessage(new TextMessage("0echo hello-over-the-wire\n"));
        waitUntil(() -> client.combined().contains("hello-over-the-wire"), Duration.ofSeconds(5));

        session.close();
    }

    @Test
    void aPasteLargerThanTheContainersDefaultTextLimitReachesTheSession(@TempDir Path workDir) throws Exception {
        String cookie = AuthenticatedWebSocketClients.loginAs(port, userRepository, passwordEncoder,
                "ws-handler-big-paste", "password-big-paste");
        String worktreeId = ownedWorktreeId("ws-handler-big-paste", "ws-worktree-big-paste");
        RecordingHandler client = new RecordingHandler();
        WebSocketSession session = AuthenticatedWebSocketClients.connect(client, cookie, uri(worktreeId, workDir));

        // ~24 KB in one frame, shaped like the stack trace that exposed #1025: short
        // tab-indented lines (each under the tty's canonical line limit), fed to a
        // heredoc so the shell consumes them quietly. Only the arithmetic below
        // proves the shell read past the end of the paste: its echoed source shows
        // "$((40+2))", never "42".
        StringBuilder paste = new StringBuilder("0cat > /dev/null <<'EOF'\n");
        for (int line = 0; line < 300; line++) {
            paste.append("\tat org.springframework.aop.framework.ReflectiveMethodInvocation.method").append(line).append("(Frame.java:").append(line)
                    .append(")\n");
        }
        paste.append("EOF\necho big-paste-$((40+2))\n");
        assertThat(paste.length()).isGreaterThan(3 * 8192);

        session.sendMessage(new TextMessage(paste.toString()));
        waitUntil(() -> client.combined().contains("big-paste-42"), Duration.ofSeconds(10));
        assertThat(session.isOpen()).isTrue();

        session.close();
    }

    @Test
    void closingAConnectionDoesNotKillTheSessionAndAReattachSeesWhatWasMissed(@TempDir Path workDir) throws Exception {
        String cookie = AuthenticatedWebSocketClients.loginAs(port, userRepository, passwordEncoder,
                "ws-handler-b", "password-b");
        String worktreeId = ownedWorktreeId("ws-handler-b", "ws-worktree-b");

        RecordingHandler first = new RecordingHandler();
        WebSocketSession firstSession = AuthenticatedWebSocketClients.connect(first, cookie, uri(worktreeId, workDir));
        firstSession.sendMessage(new TextMessage("0echo produced-before-disconnect\n"));
        waitUntil(() -> first.combined().contains("produced-before-disconnect"), Duration.ofSeconds(5));

        firstSession.close(); // the client disconnecting — the session must survive this
        waitUntil(() -> !firstSession.isOpen(), Duration.ofSeconds(5));

        // No ?dir this time: the worktree is already known (in-memory, and in
        // SQLite via #6), so the reattach must resolve its working directory itself.
        RecordingHandler second = new RecordingHandler();
        WebSocketSession secondSession =
                AuthenticatedWebSocketClients.connect(second, cookie, uriWithoutDir(worktreeId));

        waitUntil(() -> second.combined().contains("produced-before-disconnect"), Duration.ofSeconds(5));

        secondSession.sendMessage(new TextMessage("0echo produced-after-reattach\n"));
        waitUntil(() -> second.combined().contains("produced-after-reattach"), Duration.ofSeconds(5));

        secondSession.close();
    }

    @Test
    void aNewSessionsPtyStartsAtTheRequestedSize(@TempDir Path workDir) throws Exception {
        String cookie = AuthenticatedWebSocketClients.loginAs(port, userRepository, passwordEncoder,
                "ws-handler-initial-size", "password-initial-size");
        String worktreeId = ownedWorktreeId("ws-handler-initial-size", "ws-worktree-initial-size");
        RecordingHandler client = new RecordingHandler();
        WebSocketSession session =
                AuthenticatedWebSocketClients.connect(client, cookie, uriWithSize(worktreeId, workDir, 150, 45));

        session.sendMessage(new TextMessage("0stty size\n"));
        waitUntil(() -> client.combined().contains("45 150"), Duration.ofSeconds(5));

        session.close();
    }

    @Test
    void aClientCanResizeTheSessionsPtyAfterAttaching(@TempDir Path workDir) throws Exception {
        String cookie = AuthenticatedWebSocketClients.loginAs(port, userRepository, passwordEncoder,
                "ws-handler-resize", "password-resize");
        String worktreeId = ownedWorktreeId("ws-handler-resize", "ws-worktree-resize");
        RecordingHandler client = new RecordingHandler();
        WebSocketSession session = AuthenticatedWebSocketClients.connect(client, cookie, uri(worktreeId, workDir));

        session.sendMessage(new TextMessage("1120x40"));
        session.sendMessage(new TextMessage("0stty size\n"));
        waitUntil(() -> client.combined().contains("40 120"), Duration.ofSeconds(5));

        session.close();
    }

    @Test
    void aMalformedResizeMessageIsIgnoredRatherThanBreakingTheConnection(@TempDir Path workDir) throws Exception {
        String cookie = AuthenticatedWebSocketClients.loginAs(port, userRepository, passwordEncoder,
                "ws-handler-bad-resize", "password-bad-resize");
        String worktreeId = ownedWorktreeId("ws-handler-bad-resize", "ws-worktree-bad-resize");
        RecordingHandler client = new RecordingHandler();
        WebSocketSession session = AuthenticatedWebSocketClients.connect(client, cookie, uri(worktreeId, workDir));

        session.sendMessage(new TextMessage("1not-a-size"));
        session.sendMessage(new TextMessage("0echo still-alive-after-bad-resize\n"));
        waitUntil(() -> client.combined().contains("still-alive-after-bad-resize"), Duration.ofSeconds(5));

        session.close();
    }

    /**
     * A worktree id under a project the given user really owns — the prefix
     * {@code WorktreeSessionAuthorization} reads to decide the attach (#394).
     */
    private String ownedWorktreeId(String username, String suffix) {
        return AuthenticatedWebSocketClients.projectOwnedBy(userRepository, projectRepository, username).id()
                + "-" + suffix;
    }

    private String uri(String worktreeId, Path workDir) {
        return "ws://localhost:%d/ws/sessions/%s?dir=%s".formatted(port, worktreeId, workDir);
    }

    private String uriWithSize(String worktreeId, Path workDir, int cols, int rows) {
        return "ws://localhost:%d/ws/sessions/%s?dir=%s&cols=%d&rows=%d".formatted(port, worktreeId, workDir, cols,
                rows);
    }

    private String uriWithoutDir(String worktreeId) {
        return "ws://localhost:%d/ws/sessions/%s".formatted(port, worktreeId);
    }

    private static void waitUntil(Supplier<Boolean> condition, Duration timeout) throws InterruptedException {
        Instant deadline = Instant.now().plus(timeout);
        while (Instant.now().isBefore(deadline)) {
            if (Boolean.TRUE.equals(condition.get())) {
                return;
            }
            Thread.sleep(50);
        }
        throw new AssertionError("condition not met within " + timeout);
    }

    private static class RecordingHandler extends TextWebSocketHandler {
        private final List<String> messages = new CopyOnWriteArrayList<>();

        @Override
        protected void handleTextMessage(WebSocketSession session, TextMessage message) {
            messages.add(message.getPayload());
        }

        String combined() {
            return String.join("", messages);
        }
    }
}
