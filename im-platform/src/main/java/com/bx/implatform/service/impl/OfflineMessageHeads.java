package com.bx.implatform.service.impl;

import com.baomidou.mybatisplus.core.mapper.BaseMapper;
import com.baomidou.mybatisplus.core.toolkit.Wrappers;

import java.util.ArrayList;
import java.util.Date;
import java.util.List;

/** 只用于离线消息达到上限时的末条补偿，不改变主查询、客户端游标或历史分页。 */
final class OfflineMessageHeads {
    private static final int BATCH_SIZE = 256;

    private OfflineMessageHeads() {}

    // conversations 与 Redis multiGet 的键一一对应；主查询按 id 降序，首条就是本轮上界。
    static <T, K> List<Long> resolve(BaseMapper<T> mapper, String column, List<K> conversations,
                                     List<Object> cached, long minId, long upperId, Date minDate) {
        List<Long> ids = new ArrayList<>();
        List<K> missing = new ArrayList<>();
        for (int i = 0; i < conversations.size(); i++) {
            Object value = cached.get(i);
            Long id = value == null ? null : Long.valueOf(value.toString());
            if (id == null || id > upperId) {
                // 主查询完成后才写入的消息留给实时通道或下一轮，不能借补偿抬高游标。
                missing.add(conversations.get(i));
            } else if (id > minId) {
                ids.add(id);
            }
        }
        // 只查未命中的会话；按批取主键，不逐会话加载正文，也不把历史快照写回最新值缓存。
        for (int start = 0; start < missing.size(); start += BATCH_SIZE) {
            List<K> batch = missing.subList(start, Math.min(start + BATCH_SIZE, missing.size()));
            var query = Wrappers.<T>query().select("MAX(id)").in(column, batch)
                    .gt("id", minId).le("id", upperId).ge("send_time", minDate).groupBy(column);
            for (Object id : mapper.selectObjs(query)) {
                ids.add(((Number) id).longValue());
            }
        }
        return ids;
    }
}
