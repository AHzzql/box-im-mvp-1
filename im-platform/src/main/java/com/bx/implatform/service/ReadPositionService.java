package com.bx.implatform.service;

import com.bx.implatform.contant.RedisKey;
import com.bx.implatform.entity.GroupMember;
import com.bx.implatform.enums.MessageStatus;
import lombok.RequiredArgsConstructor;
import org.springframework.data.redis.core.RedisCallback;
import org.springframework.data.redis.core.RedisTemplate;
import org.springframework.jdbc.core.RowCallbackHandler;
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate;
import org.springframework.stereotype.Service;

import java.util.*;

import static java.nio.charset.StandardCharsets.UTF_8;

@Service
@RequiredArgsConstructor
public class ReadPositionService {

    private final GroupMemberService groupMemberService;
    private final RedisTemplate<String, Object> redisTemplate;
    private final NamedParameterJdbcTemplate jdbc;

    public record Positions(Map<Long, Long> friends, Map<Long, Long> groups) {}

    public Positions find(Long userId, List<Long> friendIds, List<Long> groupIds) {
        List<Long> friends = friendIds.stream().distinct().toList();
        List<Long> groups = groupIds.isEmpty() ? List.of() : groupMemberService.lambdaQuery()
                .select(GroupMember::getGroupId).eq(GroupMember::getUserId, userId)
                .eq(GroupMember::getQuit, false).in(GroupMember::getGroupId, groupIds)
                .list().stream().map(GroupMember::getGroupId).distinct().toList();
        Positions result = new Positions(new HashMap<>(), new HashMap<>());
        if (friends.isEmpty() && groups.isEmpty()) return result;

        // 和 maxReadedId 的“对方读到哪里”方向相反。每个群只读本人字段，不取全群回执。
        byte[] field = userId.toString().getBytes(UTF_8);
        List<Object> values = redisTemplate.executePipelined((RedisCallback<Object>) connection -> {
            for (Long friendId : friends) {
                String key = RedisKey.IM_PRIVATE_READED_POSITION + ":" + friendId + ":" + userId;
                connection.stringCommands().get(key.getBytes(UTF_8));
            }
            for (Long groupId : groups) {
                String key = RedisKey.IM_GROUP_READED_POSITION + ":" + groupId;
                connection.hashCommands().hGet(key.getBytes(UTF_8), field);
            }
            return null;
        });
        Iterator<Object> positions = values.iterator();
        List<Long> missing = new ArrayList<>();
        for (Long friendId : friends) {
            Object value = positions.next();
            if (value == null) missing.add(friendId);
            else result.friends().put(friendId, Long.valueOf(value.toString()));
        }
        for (Long groupId : groups) {
            Object value = positions.next();
            if (value != null) result.groups().put(groupId, Long.valueOf(value.toString()));
        }
        // 沿用私聊缓存过期时的消息状态回查，整批只查一次，不回写可能过时的快照。
        if (!missing.isEmpty()) {
            jdbc.query("""
                    SELECT send_id, MAX(id) FROM im_private_message
                    WHERE send_id IN (:senders) AND recv_id=:reader AND status=:read
                    GROUP BY send_id
                    """, Map.of("senders", missing, "reader", userId, "read", MessageStatus.READED.code()),
                    (RowCallbackHandler) rs -> result.friends().put(rs.getLong(1), rs.getLong(2)));
        }
        return result;
    }
}
