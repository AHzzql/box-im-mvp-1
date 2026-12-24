package com.bx.imcommon.mq;

/** 沿用原版队列前缀及分区参数，业务端无需感知具体中间件。 */
public interface MessageTransport {
    void publish(String prefix, String target, Object payload, String eventId);
}
