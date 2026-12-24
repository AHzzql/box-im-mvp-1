package com.bx.imcommon.mq;

import com.rabbitmq.client.Channel;
import lombok.extern.slf4j.Slf4j;
import org.springframework.amqp.core.Message;

import java.io.IOException;

/** 每次仅确认当前投递。消费异常有界退避，达到上限才转入隔离队列。 */
@Slf4j
public final class RabbitDelivery {
    private RabbitDelivery() {}

    @FunctionalInterface
    public interface Handler {
        void run() throws Exception;
    }

    public static void handle(Message message, Channel channel, Handler handler) throws IOException, InterruptedException {
        long tag = message.getMessageProperties().getDeliveryTag();
        try {
            handler.run();
        } catch (InterruptedException ex) {
            Thread.currentThread().interrupt();
            throw ex;
        } catch (Exception ex) {
            Object count = message.getMessageProperties().getHeaders().get("x-delivery-count");
            int failures = count instanceof Number value ? value.intValue() : 0;
            log.error("消息处理失败，标识:{}，已重投:{}", message.getMessageProperties().getMessageId(), failures, ex);
            if (failures < 5) {
                // 仅占用当前消费者线程，不占用网络事件循环或数据库事务。
                Thread.sleep(250L << failures);
            }
            channel.basicReject(tag, failures < 5);
            return;
        }
        channel.basicAck(tag, false);
    }
}
