package com.bx.imcommon.mq;

import com.bx.imcommon.contant.IMRedisKey;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

import java.util.ArrayList;
import java.util.List;

/** 开关同时覆盖一类消息和对应结果；在线状态、强制下线及封禁队列仍走原通道。 */
@Component
public class ChatRoutes {
    public static final String ENABLED = "${boxim.rabbit.private:false} or ${boxim.rabbit.group:false} or ${boxim.rabbit.system:false}";
    public static final String PUSH = "im.push.exchange";
    public static final String RESULT = "im.result.exchange";
    public static final String DEAD = "im.dead.exchange";
    public static final String SLOT_KEY = "im:rabbit:gateway:";

    @Value("${boxim.rabbit.private:false}")
    private boolean privateEnabled;
    @Value("${boxim.rabbit.group:false}")
    private boolean groupEnabled;
    @Value("${boxim.rabbit.system:false}")
    private boolean systemEnabled;
    @Value("${boxim.rabbit.slot:gw01}")
    private String slot;
    @Value("${boxim.rabbit.client:im-platform}")
    private String client;

    public boolean usesRabbit(String prefix) {
        return switch (prefix) {
            case IMRedisKey.IM_MESSAGE_PRIVATE_QUEUE, IMRedisKey.IM_RESULT_PRIVATE_QUEUE -> privateEnabled;
            case IMRedisKey.IM_MESSAGE_GROUP_QUEUE, IMRedisKey.IM_RESULT_GROUP_QUEUE -> groupEnabled;
            case IMRedisKey.IM_MESSAGE_SYSTEM_QUEUE, IMRedisKey.IM_RESULT_SYSTEM_QUEUE -> systemEnabled;
            default -> false;
        };
    }

    public String slot() {
        return slot;
    }

    public List<String> kinds() {
        List<String> kinds = new ArrayList<>(3);
        if (privateEnabled) kinds.add("private");
        if (groupEnabled) kinds.add("group");
        if (systemEnabled) kinds.add("system");
        return kinds;
    }

    public String pushName(String kind) {
        return "im.push." + kind + "." + slot;
    }

    public String resultName(String kind) {
        return "im.result." + kind + "." + client;
    }

    public String[] pushNames() {
        return kinds().stream().map(this::pushName).toArray(String[]::new);
    }

    public String[] resultNames() {
        return kinds().stream().map(this::resultName).toArray(String[]::new);
    }
}
