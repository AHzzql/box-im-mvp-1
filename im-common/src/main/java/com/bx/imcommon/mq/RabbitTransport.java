package com.bx.imcommon.mq;

import com.alibaba.fastjson.JSON;
import com.bx.imcommon.contant.IMRedisKey;
import com.bx.imcommon.model.IMRecvInfo;
import com.bx.imcommon.model.IMUserInfo;
import lombok.RequiredArgsConstructor;
import org.springframework.amqp.core.Message;
import org.springframework.amqp.core.MessageDeliveryMode;
import org.springframework.amqp.core.MessageProperties;
import org.springframework.amqp.rabbit.connection.CorrelationData;
import org.springframework.amqp.rabbit.core.RabbitTemplate;
import org.springframework.stereotype.Component;

import java.util.UUID;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;

@Component
@RequiredArgsConstructor
public class RabbitTransport implements MessageTransport {
    private final RabbitTemplate rabbit;
    private final RedisMQTemplate redis;
    private final SystemReceipts systemReceipts;

    @Override
    public void publish(String prefix, String target, Object payload, String eventId) {
        String kind = switch (prefix) {
            case IMRedisKey.IM_MESSAGE_PRIVATE_QUEUE, IMRedisKey.IM_RESULT_PRIVATE_QUEUE -> "private.";
            case IMRedisKey.IM_MESSAGE_GROUP_QUEUE, IMRedisKey.IM_RESULT_GROUP_QUEUE -> "group.";
            case IMRedisKey.IM_MESSAGE_SYSTEM_QUEUE, IMRedisKey.IM_RESULT_SYSTEM_QUEUE -> "system.";
            default -> throw new IllegalArgumentException("未配置消息通道: " + prefix);
        };
        String id = eventId == null ? UUID.randomUUID().toString() : eventId;
        String exchange;
        String route;
        if (payload instanceof IMRecvInfo push) {
            // 连接仍按原版临时 serverId 分组，实际队列使用可跨进程重启的逻辑槽。
            Object slot = redis.opsForValue().get(ChatRoutes.SLOT_KEY + target);
            if (slot == null) {
                throw new IllegalStateException("网关尚未注册逻辑槽: " + target);
            }
            exchange = ChatRoutes.PUSH;
            route = "im.push." + kind + slot;
            if (IMRedisKey.IM_MESSAGE_SYSTEM_QUEUE.equals(prefix)) {
                // 重试可能重新分组，不能用首个接收者或旧网关槽标识整个系统事件。
                id = systemReceipts.bind(id, push);
            } else {
                IMUserInfo first = push.getReceivers().get(0);
                id += ":" + route + ":" + first.getId() + ":" + first.getTerminal();
            }
        } else {
            exchange = ChatRoutes.RESULT;
            route = "im.result." + kind + target;
        }
        MessageProperties props = new MessageProperties();
        props.setMessageId(id);
        props.setDeliveryMode(MessageDeliveryMode.PERSISTENT);
        props.setContentType(MessageProperties.CONTENT_TYPE_JSON);
        // 每次尝试有独立的确认标识，不能复用业务事件标识来关联晚到的回调。
        CorrelationData attempt = new CorrelationData(UUID.randomUUID().toString());
        rabbit.send(exchange, route, new Message(JSON.toJSONBytes(payload), props), attempt);
        try {
            CorrelationData.Confirm confirm = attempt.getFuture().get(8, TimeUnit.SECONDS);
            if (!confirm.isAck() || attempt.getReturned() != null) {
                throw new IllegalStateException("队列拒绝或无法路由: " + route);
            }
        } catch (InterruptedException ex) {
            Thread.currentThread().interrupt();
            throw new IllegalStateException("等待发布确认被中断", ex);
        } catch (ExecutionException | TimeoutException ex) {
            throw new IllegalStateException("未取得发布确认: " + route, ex);
        }
    }
}
