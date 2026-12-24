package com.bx.imcommon.mq;

import lombok.RequiredArgsConstructor;
import org.springframework.context.annotation.Primary;
import org.springframework.stereotype.Component;

@Component
@Primary
@RequiredArgsConstructor
public class ChatTransport implements MessageTransport {
    private final ChatRoutes routes;
    private final RedisListTransport redis;
    private final RabbitTransport rabbit;

    @Override
    public void publish(String prefix, String target, Object payload, String eventId) {
        MessageTransport selected = routes.usesRabbit(prefix) ? rabbit : redis;
        selected.publish(prefix, target, payload, eventId);
    }
}
