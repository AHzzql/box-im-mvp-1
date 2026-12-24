package com.bx.imserver.task;

import com.alibaba.fastjson.JSON;
import com.bx.imcommon.enums.IMCmdType;
import com.bx.imcommon.model.IMRecvInfo;
import com.bx.imcommon.mq.ChatRoutes;
import com.bx.imcommon.mq.RabbitDelivery;
import com.bx.imcommon.mq.RedisMQTemplate;
import com.bx.imserver.netty.IMServerGroup;
import com.bx.imserver.netty.processor.GroupMessageProcessor;
import com.bx.imserver.netty.processor.PrivateMessageProcessor;
import com.bx.imserver.netty.processor.SystemMessageProcessor;
import com.rabbitmq.client.Channel;
import lombok.RequiredArgsConstructor;
import org.springframework.amqp.core.Message;
import org.springframework.amqp.rabbit.annotation.RabbitListener;
import org.springframework.amqp.rabbit.listener.RabbitListenerEndpointRegistry;
import org.springframework.boot.autoconfigure.condition.ConditionalOnExpression;
import org.springframework.boot.context.event.ApplicationReadyEvent;
import org.springframework.context.event.EventListener;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

import java.io.IOException;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;

@Component
@RequiredArgsConstructor
@ConditionalOnExpression(ChatRoutes.ENABLED)
public class RabbitPushConsumer {
    private final PrivateMessageProcessor privateMessages;
    private final GroupMessageProcessor groupMessages;
    private final SystemMessageProcessor systemMessages;
    private final RabbitListenerEndpointRegistry listeners;
    private final RedisMQTemplate redis;
    private final ChatRoutes routes;
    private final IMServerGroup gateway;

    @EventListener(ApplicationReadyEvent.class)
    @Scheduled(initialDelay = 15000, fixedDelay = 15000)
    public void register() {
        if (IMServerGroup.serverId > 0 && gateway.isReady()) {
            redis.opsForValue().set(ChatRoutes.SLOT_KEY + IMServerGroup.serverId, routes.slot(), 2, TimeUnit.MINUTES);
            for (String kind : routes.kinds()) {
                var listener = listeners.getListenerContainer("chat-push-" + kind);
                if (listener != null && !listener.isRunning()) listener.start();
            }
        }
    }

    @RabbitListener(id = "chat-push-private", queues = "#{@chatRoutes.pushName('private')}", autoStartup = "false",
            ackMode = "MANUAL", concurrency = "1")
    @RabbitListener(id = "chat-push-group", queues = "#{@chatRoutes.pushName('group')}", autoStartup = "false",
            ackMode = "MANUAL", concurrency = "1")
    @RabbitListener(id = "chat-push-system", queues = "#{@chatRoutes.pushName('system')}", autoStartup = "false",
            ackMode = "MANUAL", concurrency = "1")
    public void push(Message message, Channel channel) throws IOException, InterruptedException {
        RabbitDelivery.handle(message, channel, () -> {
            IMRecvInfo batch = JSON.parseObject(message.getBody(), IMRecvInfo.class);
            String id = message.getMessageProperties().getMessageId();
            if (id == null || !gateway.isReady()) throw new IllegalStateException("网关未就绪或缺少投递标识");
            String queue = message.getMessageProperties().getConsumerQueue();
            CompletableFuture<Void> done;
            if (routes.pushName("private").equals(queue) && IMCmdType.PRIVATE_MESSAGE.code().equals(batch.getCmd())) {
                done = privateMessages.processConfirmed(batch, id);
            } else if (routes.pushName("group").equals(queue) && IMCmdType.GROUP_MESSAGE.code().equals(batch.getCmd())) {
                done = groupMessages.processConfirmed(batch, id);
            } else if (routes.pushName("system").equals(queue) && IMCmdType.SYSTEM_MESSAGE.code().equals(batch.getCmd())) {
                done = systemMessages.processConfirmed(batch, id);
            } else {
                throw new IllegalArgumentException("队列与消息类型不匹配");
            }
            done.get(30, TimeUnit.SECONDS);
        });
    }
}
