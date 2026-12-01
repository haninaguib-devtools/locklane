package dev.locklane.engine.ws;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.web.embedded.tomcat.TomcatServletWebServerFactory;
import org.springframework.boot.web.server.WebServerFactoryCustomizer;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.web.socket.config.annotation.EnableWebSocket;
import org.springframework.web.socket.config.annotation.WebSocketConfigurer;
import org.springframework.web.socket.config.annotation.WebSocketHandlerRegistry;

@Configuration
@EnableWebSocket
public class WebSocketConfig implements WebSocketConfigurer {

    /**
     * The largest text message the server accepts (#1025). Left unset, the servlet
     * container's default applies -- 8192 bytes on Tomcat -- and a terminal input
     * frame larger than that (any paste over about 8 KB) made the container close the
     * socket with 1009, so the paste was silently lost and the tab reconnected. The
     * client also splits input into small frames; this is the engine's own half.
     */
    static final int MAX_TEXT_MESSAGE_BYTES = 1024 * 1024;

    private final TerminalWebSocketHandler terminalWebSocketHandler;
    // A Spring-managed bean since #665 (unlike before, when this class built it by
    // hand): its own @Scheduled heartbeat tick only runs if Spring's scheduler
    // actually owns the bean.
    private final EventsWebSocketHandler eventsWebSocketHandler;
    private final String[] allowedOrigins;

    public WebSocketConfig(TerminalWebSocketHandler terminalWebSocketHandler,
            EventsWebSocketHandler eventsWebSocketHandler,
            @Value("${locklane.security.allowed-origins}") String allowedOrigins) {
        this.terminalWebSocketHandler = terminalWebSocketHandler;
        this.eventsWebSocketHandler = eventsWebSocketHandler;
        this.allowedOrigins = allowedOrigins.split(",");
    }

    /**
     * Sets {@link #MAX_TEXT_MESSAGE_BYTES} as the embedded Tomcat's WebSocket text
     * buffer through its servlet-context init parameter, which Tomcat reads when it
     * builds its server container. Done this way rather than with a
     * {@code ServletServerContainerFactoryBean}: that bean demands a live
     * {@code ServerContainer} and fails every context with no real server (the mock
     * web environment most tests use), while a server-factory customizer only runs
     * when an embedded Tomcat is actually started.
     */
    @Bean
    public WebServerFactoryCustomizer<TomcatServletWebServerFactory> webSocketTextBufferSize() {
        return factory -> factory.addContextCustomizers(context -> context.addParameter(
                "org.apache.tomcat.websocket.textBufferSize", Integer.toString(MAX_TEXT_MESSAGE_BYTES)));
    }

    @Override
    public void registerWebSocketHandlers(WebSocketHandlerRegistry registry) {
        // Authentication is required upstream (SecurityConfig, #50) — this is only
        // the origin restriction half of that task.
        registry.addHandler(terminalWebSocketHandler, "/ws/sessions/*")
                .setAllowedOrigins(allowedOrigins);
        // The app-wide notification channel (#128), separate from the per-session
        // terminal sockets above.
        registry.addHandler(eventsWebSocketHandler, "/ws/events")
                .setAllowedOrigins(allowedOrigins);
    }
}
