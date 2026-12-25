package com.bx.implatform.service.impl;

import com.bx.implatform.mapper.GroupMessageMapper;
import org.springframework.jdbc.core.JdbcTemplate;

import java.sql.Timestamp;
import java.util.Collections;
import java.util.Date;
import java.util.List;

/** 复用 TransactionProbe 的新群及回滚事务，不改写 Redis 或其他会话。 */
public final class OfflineMessageHeadsProbe {
    private OfflineMessageHeadsProbe() {}

    public static void verify(JdbcTemplate db, GroupMessageMapper mapper, long group, long upper) {
        Timestamp sent = db.queryForObject("SELECT send_time FROM im_group_message WHERE id=?", Timestamp.class, upper);
        db.update("""
                INSERT INTO im_group_message(group_id,seq_no,send_id,content,type)
                SELECT group_id,seq_no+1,send_id,'下一轮消息',0 FROM im_group_message WHERE id=?
                """, upper);
        long next = db.queryForObject("SELECT LAST_INSERT_ID()", Long.class);
        if (next <= upper) throw new AssertionError("检查数据顺序错误");
        var ids = List.of(group);
        List<Object> newer = List.of(next);
        List<Object> miss = Collections.singletonList(null);
        if (!OfflineMessageHeads.resolve(mapper, "group_id", ids, newer, 0, upper, sent).equals(List.of(upper))
                || !OfflineMessageHeads.resolve(mapper, "group_id", ids, miss, 0, upper, sent).equals(List.of(upper))
                || !OfflineMessageHeads.resolve(mapper, "group_id", ids, miss, upper, next, sent).equals(List.of(next))
                || !OfflineMessageHeads.resolve(mapper, "group_id", ids, newer, 0, upper, new Date(sent.getTime()+1)).isEmpty()) {
            throw new AssertionError("离线补偿超出本轮主键或时间边界");
        }
        System.out.println("PASS 缓存领先、缺失、下一轮增量、时间下界等值与过期过滤");
    }
}
