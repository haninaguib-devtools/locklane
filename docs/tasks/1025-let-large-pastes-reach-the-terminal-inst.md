# 1025 — Let large pastes reach the terminal instead of being silently dropped
Issue: #1025

## Asked
Pasting text larger than about 8 KB into a console tab (agent or shell) is silently lost: nothing reaches the PTY and no error is shown or logged. The cause is the engine's WebSocket text-message limit. `WebSocketConfig` never sets a buffer size, so the embedded Tomcat default of 8192 bytes applies; the client sends a whole paste as one `INPUT` frame over `/ws/sessions/*`, and a frame larger than the limit makes Tomcat close the socket (status 1009, message too big). The client then reconnects quietly, so the paste just disappears. A real 24 KB Java stack trace (217 lines, tab-indented) reproduces it. Fix both sides: the engine accepts much larger text messages on the terminal socket (for example 1 MB), and the client splits any input larger than a safe chunk size into several `INPUT` frames sent in order, so no single paste — however large — can exceed the engine's limit. Splitting must not break a UTF-16 surrogate pair across frames.

## Done when
- The engine configures the WebSocket container's max text message buffer size well above 8192 bytes (e.g. 1 MB), with a test proving a terminal `INPUT` frame of at least 24 KB is accepted and its body reaches the session intact (not closed with 1009).
- `TerminalSession.send` in `client/src/app/services/terminal-session.ts` splits input above a fixed chunk size into consecutive `INPUT` frames whose concatenation equals the original input, never splitting a surrogate pair; small input still goes out as a single frame. Covered by `terminal-session.spec.ts`.
- `./mvnw -B test` and the client tests pass (CI green).

## Explicitly not
- The events socket (`/ws/events`) and the code-server proxy socket keep their current behaviour unless the container-wide setting changes them harmlessly.
- File/image paste uploads (#436) are untouched.

## Decisions made along the way
- Engine: a `WebServerFactoryCustomizer<TomcatServletWebServerFactory>` in `WebSocketConfig` sets Tomcat's `org.apache.tomcat.websocket.textBufferSize` servlet-context init parameter to 1 MB. It is container-wide, so `/ws/events` gets the same higher ceiling; that socket only receives tiny client messages, so nothing changes for it in practice.
- Dead end: a `ServletServerContainerFactoryBean` was tried first. It needs a live `ServerContainer`, so it broke application-context startup in every mock-web-environment test (`Attribute 'jakarta.websocket.server.ServerContainer' not found in ServletContext`); the factory customizer only runs when a real embedded Tomcat starts.
- Client: `MAX_INPUT_CHUNK` = 2048 UTF-16 code units, at most 6144 UTF-8 bytes per frame, so a new client stays under even the old 8 KB default of an engine that has not been upgraded yet. A chunk boundary that would land after a high surrogate moves back by one.
- `send` stops at the first frame that cannot go out (socket not open), rather than sending a later chunk after a missing earlier one.
- The engine test sends over 24 KB in one frame as short heredoc lines (each under the tty's canonical line limit) and waits for `big-paste-42`, which only the shell's real output can contain. Verified it fails (no output in 10 s) with the buffer setting removed and passes with it.

## Deviations / notes
- none

## Agents
- work: claude-code / claude-opus-5-5
