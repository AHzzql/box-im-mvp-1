package com.bx.imcommon.mq;

import cn.hutool.crypto.digest.DigestUtil;
import com.alibaba.fastjson.JSON;
import com.alibaba.fastjson.serializer.SerializerFeature;
import com.bx.imcommon.model.IMRecvInfo;
import com.bx.imcommon.model.IMUserInfo;
import lombok.RequiredArgsConstructor;
import org.springframework.data.redis.connection.StringRedisConnection;
import org.springframework.data.redis.core.RedisCallback;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.stereotype.Component;

import java.time.Duration;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;

/** 系统通知没有聊天消息表。仅在重投窗口内按事件、用户和终端记住已完成的副作用。 */
@Component
@RequiredArgsConstructor
public class SystemReceipts {
    private static final String PREFIX = "im:rabbit:system:";
    private static final Duration WINDOW = Duration.ofDays(1);
    private final StringRedisTemplate redis;

    public String bind(String token, IMRecvInfo push) {
        String service = push.getServiceName();
        if (service == null || !service.matches("[a-zA-Z0-9._-]{1,64}") || !token.matches("[a-zA-Z0-9._-]{1,80}")) {
            throw new IllegalArgumentException("无效的系统消息来源或事件标识");
        }
        // 同一事件可以分批发送给不同收件人；不能改变内容或回调要求。
        String id = service + ":" + token;
        String digest = DigestUtil.sha256Hex(JSON.toJSONBytes(Arrays.asList(push.getData(), push.getSendResult()),
                SerializerFeature.MapSortField));
        String key = PREFIX + "request:" + id;
        if (!Boolean.TRUE.equals(redis.opsForValue().setIfAbsent(key, digest, WINDOW))
                && !digest.equals(redis.opsForValue().get(key))) {
            throw new IllegalArgumentException("系统消息事件标识已用于其他内容");
        }
        return id + ":" + digest;
    }

    public record Batch(List<IMUserInfo> pending, List<IMUserInfo> completed) {}

    public Batch select(String eventId, String stage, List<IMUserInfo> users) {
        Batch batch = new Batch(new ArrayList<>(), new ArrayList<>());
        List<String> keys = users.stream().map(u -> key(eventId, stage, u)).toList();
        List<String> markers = redis.opsForValue().multiGet(keys);
        if (markers == null || markers.size() != users.size()) throw new IllegalStateException("无法核对系统消息投递记录");
        for (int i = 0; i < users.size(); i++) {
            (markers.get(i) == null ? batch.pending() : batch.completed()).add(users.get(i));
        }
        return batch;
    }

    // 不能在通道写入或监听器执行前占位，否则进程中断后可能跳过未完成的工作。
    public void complete(String eventId, String stage, List<IMUserInfo> users) {
        if (users.isEmpty()) return;
        redis.executePipelined((RedisCallback<Object>) connection -> {
            StringRedisConnection pipe = (StringRedisConnection) connection;
            for (IMUserInfo user : users) {
                pipe.setEx(key(eventId, stage, user), WINDOW.toSeconds(), "1");
            }
            return null;
        });
    }

    private String key(String eventId, String stage, IMUserInfo user) {
        return PREFIX + "{" + eventId + "}:" + stage + ":" + user.getId() + ":" + user.getTerminal();
    }
}
