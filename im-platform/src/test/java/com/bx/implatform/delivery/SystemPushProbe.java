package com.bx.implatform.delivery;

import com.bx.imclient.IMClient;
import com.bx.imclient.annotation.IMListener;
import com.bx.imclient.listener.MessageListener;
import com.bx.imclient.listener.MessageListenerMulticaster;
import com.bx.imclient.sender.IMSender;
import com.bx.imcommon.contant.IMRedisKey;
import com.bx.imcommon.enums.IMListenerType;
import com.bx.imcommon.enums.IMSendCode;
import com.bx.imcommon.model.IMSendResult;
import com.bx.imcommon.model.IMSystemMessage;
import com.bx.imcommon.mq.ChatRoutes;
import com.bx.imcommon.mq.ChatTransport;
import com.bx.imcommon.mq.RabbitTopology;
import com.bx.imcommon.mq.RabbitTransport;
import com.bx.imcommon.mq.RedisListTransport;
import com.bx.imcommon.mq.RedisMQConfig;
import com.bx.imcommon.mq.SystemReceipts;
import com.bx.implatform.vo.SystemMessageVO;
import org.redisson.spring.starter.RedissonAutoConfiguration;
import org.springframework.boot.WebApplicationType;
import org.springframework.boot.autoconfigure.amqp.RabbitAutoConfiguration;
import org.springframework.boot.autoconfigure.data.redis.RedisAutoConfiguration;
import org.springframework.boot.builder.SpringApplicationBuilder;
import org.springframework.context.annotation.Profile;

import java.util.ArrayList;
import java.util.List;

/** 只启动原发送端，不另启网关、消费线程或业务服务。真实在线结果由检查栈的监听器接收。 */
public final class SystemPushProbe {
    @Profile("system-probe")
    @IMListener(type = IMListenerType.SYSTEM_MESSAGE)
    public static class OfflineResults implements MessageListener<SystemMessageVO> {
        private final List<Long> offline = new ArrayList<>();

        @Override
        public void process(List<IMSendResult<SystemMessageVO>> results) {
            for (var result : results) {
                if (!IMSendCode.NOT_ONLINE.code().equals(result.getCode())) throw new AssertionError("离线结果错误");
                offline.add(result.getReceiver().getId());
            }
        }
    }

    public static void main(String[] args) {
        if (!"boxim-mvp-1-check".equals(System.getenv("CHECK_PROJECT")) || args.length != 5) {
            throw new IllegalStateException("只允许独立检查栈");
        }
        long a = Long.parseLong(args[0]), b = Long.parseLong(args[1]), c = Long.parseLong(args[2]);
        long id = Long.parseLong(args[3]);
        boolean rabbit = Boolean.parseBoolean(args[4]);
        try (var app = new SpringApplicationBuilder(RedissonAutoConfiguration.class,
                RedisAutoConfiguration.class, RabbitAutoConfiguration.class,
                RedisMQConfig.class, ChatRoutes.class, RabbitTopology.class, RedisListTransport.class,
                RabbitTransport.class, ChatTransport.class, SystemReceipts.class, IMClient.class, IMSender.class,
                MessageListenerMulticaster.class, OfflineResults.class)
                .web(WebApplicationType.NONE).profiles("system-probe").run()) {
            ChatRoutes routes = app.getBean(ChatRoutes.class);
            if (routes.usesRabbit(IMRedisKey.IM_MESSAGE_SYSTEM_QUEUE) != rabbit
                    || routes.usesRabbit(IMRedisKey.IM_RESULT_SYSTEM_QUEUE) != rabbit) {
                throw new AssertionError("推送、回调通道与预期不符");
            }
            IMClient client = app.getBean(IMClient.class);
            var event = message(id, true);
            event.setRecvIds(rabbit ? List.of(a, b) : List.of(a, b, c));
            client.sendSystemMessage(event);
            if (!app.getBean(OfflineResults.class).offline.equals(List.of(a))) throw new AssertionError("离线接收方");
            if (rabbit) {
                event.setRecvIds(List.of(b, c));
                client.sendSystemMessage(event);
            }
            event.setRecvIds(List.of(b));
            event.setRecvTerminals(rabbit ? List.of(0, 1) : List.of(1));
            client.sendSystemMessage(event);
            var silent = message(id + 1, false);
            silent.setRecvIds(List.of(b, c));
            client.sendSystemMessage(silent);
            if (rabbit) {
                client.sendSystemMessage(silent);
                event.getData().setContent("冲突正文");
                try {
                    client.sendSystemMessage(event);
                    throw new AssertionError("同一事件不能改写正文");
                } catch (IllegalArgumentException expected) {
                    if (!expected.getMessage().contains("已用于其他内容")) throw expected;
                }
            }
            var legacy = message(id + 2, true);
            legacy.setEventId(null);
            legacy.setRecvIds(List.of(c));
            client.sendSystemMessage(legacy);
            System.out.println("PASS system sender " + id);
        }
    }

    private static IMSystemMessage<SystemMessageVO> message(long id, boolean reply) {
        SystemMessageVO data = new SystemMessageVO();
        data.setId(id);
        data.setContent("系统检查" + id);
        data.setType(21);
        IMSystemMessage<SystemMessageVO> event = new IMSystemMessage<>();
        event.setEventId("probe-" + id);
        event.setRecvTerminals(List.of(0));
        event.setSendResult(reply);
        event.setData(data);
        return event;
    }
}
