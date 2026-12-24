package com.bx.imclient.task;

import com.alibaba.fastjson.JSON;
import com.bx.imcommon.model.IMBatchSendResult;
import com.bx.imcommon.mq.ChatRoutes;
import com.bx.imcommon.mq.RabbitDelivery;
import com.bx.imcommon.mq.SystemReceipts;
import com.rabbitmq.client.Channel;
import lombok.RequiredArgsConstructor;
import org.springframework.amqp.core.Message;
import org.springframework.amqp.rabbit.annotation.RabbitListener;
import org.springframework.boot.autoconfigure.condition.ConditionalOnExpression;
import org.springframework.stereotype.Component;

import java.io.IOException;
import java.util.List;

@Component
@RequiredArgsConstructor
@ConditionalOnExpression(ChatRoutes.ENABLED)
public class RabbitResultConsumer {
    private final PrivateMessageResultResultTask privateResults;
    private final GroupMessageResultResultTask groupResults;
    private final SystemMessageResultResultTask systemResults;
    private final SystemReceipts receipts;
    private final ChatRoutes routes;

    @RabbitListener(id = "chat-result-private", queues = "#{@chatRoutes.resultName('private')}",
            autoStartup = "${boxim.rabbit.private:false}", ackMode = "MANUAL", concurrency = "1")
    @RabbitListener(id = "chat-result-group", queues = "#{@chatRoutes.resultName('group')}",
            autoStartup = "${boxim.rabbit.group:false}", ackMode = "MANUAL", concurrency = "1")
    @RabbitListener(id = "chat-result-system", queues = "#{@chatRoutes.resultName('system')}",
            autoStartup = "${boxim.rabbit.system:false}", ackMode = "MANUAL", concurrency = "1")
    public void consume(Message message, Channel channel) throws IOException, InterruptedException {
        RabbitDelivery.handle(message, channel, () -> {
            IMBatchSendResult batch = JSON.parseObject(message.getBody(), IMBatchSendResult.class);
            String queue = message.getMessageProperties().getConsumerQueue();
            if (routes.resultName("group").equals(queue)) {
                groupResults.onMessage(List.of(batch));
            } else if (routes.resultName("private").equals(queue)) {
                privateResults.onMessage(List.of(batch));
            } else if (routes.resultName("system").equals(queue)) {
                String id = message.getMessageProperties().getMessageId();
                if (id == null || id.isBlank()) throw new IllegalArgumentException("缺少系统消息回调标识");
                var pending = receipts.select(id, "callback", batch.getReceivers()).pending();
                if (!pending.isEmpty()) {
                    batch.setReceivers(pending);
                    systemResults.onMessage(List.of(batch));
                    receipts.complete(id, "callback", pending);
                }
            } else {
                throw new IllegalArgumentException("未知的回调队列: " + queue);
            }
        });
    }
}
