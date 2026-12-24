package com.bx.imclient.task;

import com.alibaba.fastjson.JSON;
import com.bx.imcommon.model.IMBatchSendResult;
import com.bx.imcommon.mq.ChatRoutes;
import com.bx.imcommon.mq.RabbitDelivery;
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

    @RabbitListener(id = "chat-result-private", queues = "#{@chatRoutes.resultName('private')}",
            autoStartup = "${boxim.rabbit.private:false}", ackMode = "MANUAL", concurrency = "1")
    @RabbitListener(id = "chat-result-group", queues = "#{@chatRoutes.resultName('group')}",
            autoStartup = "${boxim.rabbit.group:false}", ackMode = "MANUAL", concurrency = "1")
    public void consume(Message message, Channel channel) throws IOException, InterruptedException {
        RabbitDelivery.handle(message, channel, () -> {
            IMBatchSendResult batch = JSON.parseObject(message.getBody(), IMBatchSendResult.class);
            if (message.getMessageProperties().getConsumerQueue().startsWith("im.result.group.")) {
                groupResults.onMessage(List.of(batch));
            } else {
                privateResults.onMessage(List.of(batch));
            }
        });
    }
}
