package com.bx.imcommon.mq;

import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Component;

@Component
@RequiredArgsConstructor
public class RedisListTransport implements MessageTransport {
    private final RedisMQTemplate redis;

    @Override
    public void publish(String prefix, String target, Object payload, String eventId) {
        redis.opsForList().rightPush(String.join(":", prefix, target), payload);
    }
}
