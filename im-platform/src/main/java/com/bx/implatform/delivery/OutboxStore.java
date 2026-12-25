package com.bx.implatform.delivery;

import lombok.RequiredArgsConstructor;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;

import java.util.List;
import java.util.UUID;

@Repository
@RequiredArgsConstructor
public class OutboxStore {
    private final JdbcTemplate jdbc;
    private static final int[] DELAYS = {1, 5, 15, 30, 60};

    public record Attempt(long id, String eventId, String token, boolean group, String payload, int number) {}

    // 只认同会话最早的未完成事件，不依赖序号连续。前序重试或隔离时其他会话仍可投递。
    // claimable 仅标记 READY / RETRY，使两个状态可以沿同一条时间索引取队首。
    @Transactional(isolation = Isolation.READ_COMMITTED)
    public Attempt claim() {
        List<Attempt> rows = jdbc.query("""
                SELECT o.id,o.event_id,o.group_message_id,o.payload,o.attempts
                  FROM im_message_outbox o
                 WHERE o.claimable=1 AND o.next_retry_time <= CURRENT_TIMESTAMP(3)
                   AND NOT EXISTS (
                       SELECT 1 FROM im_message_outbox earlier
                        WHERE earlier.conversation_key=o.conversation_key
                          AND earlier.pending=1 AND earlier.seq_no<o.seq_no)
                 ORDER BY o.next_retry_time,o.id LIMIT 1 FOR UPDATE SKIP LOCKED
                """, (rs, n) -> new Attempt(rs.getLong(1), rs.getString(2), UUID.randomUUID().toString(),
                rs.getObject(3) != null, rs.getString(4), rs.getInt(5) + 1));
        if (rows.isEmpty()) {
            return null;
        }
        Attempt work = rows.get(0);
        jdbc.update("""
                UPDATE im_message_outbox SET status='CLAIMED',attempt_id=?,attempts=attempts+1,
                       lease_until=TIMESTAMPADD(SECOND,60,CURRENT_TIMESTAMP(3)) WHERE id=?
                """, work.token(), work.id());
        return work;
    }

    public void expireLeases() {
        // 先普通读到期候选，不在二级索引范围上加写锁。与完成回写一样按主键更新，
        // 再核对原租约，跳过已完成、已被其他实例回收或重新领取的记录。
        List<Object[]> expired = jdbc.query("""
                SELECT id,attempt_id FROM im_message_outbox
                 WHERE status='CLAIMED' AND lease_until<=CURRENT_TIMESTAMP(3)
                 ORDER BY lease_until,id LIMIT 100
                """, (rs, n) -> new Object[]{DELAYS.length, rs.getLong(1), rs.getString(2)});
        if (expired.isEmpty()) return;
        jdbc.batchUpdate("""
                UPDATE im_message_outbox SET status=IF(attempts>?, 'DEAD','RETRY'),
                       lease_until=NULL,attempt_id=NULL,last_error='LEASE_EXPIRED',next_retry_time=CURRENT_TIMESTAMP(3)
                 WHERE id=? AND status='CLAIMED' AND attempt_id=? AND lease_until<=CURRENT_TIMESTAMP(3)
                """, expired);
    }

    public boolean finish(Attempt work, boolean published) {
        return complete(work, published ? "PUBLISHED" : "OFFLINE", 0, null);
    }

    public boolean retry(Attempt work, Exception failure) {
        boolean dead = work.number() > DELAYS.length;
        return complete(work, dead ? "DEAD" : "RETRY", dead ? 0 : DELAYS[work.number() - 1],
                failure.getClass().getSimpleName());
    }

    private boolean complete(Attempt work, String status, int seconds, String error) {
        // 过期任务的晚到回调不得覆盖新租约或新结果。
        return jdbc.update("""
                UPDATE im_message_outbox SET status=?,attempt_id=NULL,lease_until=NULL,last_error=?,
                       next_retry_time=TIMESTAMPADD(SECOND,?,CURRENT_TIMESTAMP(3))
                 WHERE id=? AND status='CLAIMED' AND attempt_id=? AND lease_until>CURRENT_TIMESTAMP(3)
                """, status, error, seconds, work.id(), work.token()) == 1;
    }
}
