package com.bx.implatform.delivery;

import cn.hutool.crypto.digest.DigestUtil;
import com.bx.implatform.dto.GroupMessageDTO;
import com.bx.implatform.dto.PrivateMessageDTO;
import com.bx.implatform.exception.GlobalException;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.DeserializationFeature;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.SerializationFeature;
import lombok.RequiredArgsConstructor;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;

import java.util.Arrays;
import java.util.List;

/** 两个发送入口使用同一键空间。先占位再发号，重放不消耗会话序号。 */
@Component
@RequiredArgsConstructor
@Transactional(propagation = Propagation.MANDATORY)
public class SendRequests {
    private final JdbcTemplate jdbc;
    private static final ObjectMapper JSON = new ObjectMapper()
            .enable(SerializationFeature.ORDER_MAP_ENTRIES_BY_KEYS)
            .enable(DeserializationFeature.USE_BIG_DECIMAL_FOR_FLOATS)
            .enable(DeserializationFeature.FAIL_ON_TRAILING_TOKENS);

    public Reservation claim(Long sender, PrivateMessageDTO dto) {
        return claim(sender, dto.getLocalId(), false, dto.getRecvId(), dto.getType(), dto.getContent(), false, List.of());
    }

    public Reservation claim(Long sender, GroupMessageDTO dto) {
        return claim(sender, dto.getLocalId(), true, dto.getGroupId(), dto.getType(), dto.getContent(),
                Boolean.TRUE.equals(dto.getReceipt()), dto.getAtUserIds() == null ? List.of() : dto.getAtUserIds());
    }

    private Reservation claim(Long sender, String localId, boolean group, Long target, int type, String content,
                              boolean receipt, List<Long> mentions) {
        byte[] hash;
        try {
            // 只包含原始业务字段；附件对象键顺序、客户端本地状态和登录终端不影响重试。
            Object body = type == 0 ? content : JSON.readValue(content, Object.class);
            hash = DigestUtil.sha256(JSON.writeValueAsBytes(Arrays.asList(group, target, type, body, receipt, mentions)));
        } catch (JsonProcessingException ex) {
            throw new GlobalException("消息格式异常");
        }
        // 同键竞争在唯一索引上等待。胜者回滚则本事务插入；提交则当前读取得已绑定的结果。
        jdbc.update("""
                INSERT INTO im_send_request(sender_id,local_id,request_hash) VALUES (?,?,?)
                ON DUPLICATE KEY UPDATE sender_id=sender_id
                """, sender, localId, hash);
        Reservation result = jdbc.queryForObject("""
                SELECT request_hash,private_message_id,group_message_id FROM im_send_request
                 WHERE sender_id=? AND local_id=? FOR UPDATE
                """, (rs, n) -> {
            if (!Arrays.equals(hash, rs.getBytes(1)) || rs.getObject(group ? 2 : 3) != null) {
                throw new GlobalException(409, "本地消息id已被其他发送请求使用");
            }
            return new Reservation(sender, localId, group, rs.getObject(group ? 3 : 2, Long.class));
        }, sender, localId);
        TransactionSynchronizationManager.registerSynchronization(result);
        return result;
    }

    public class Reservation implements TransactionSynchronization {
        private final Long sender;
        private final String localId;
        private final boolean group;
        private Long messageId;

        private Reservation(Long sender, String localId, boolean group, Long messageId) {
            this.sender = sender;
            this.localId = localId;
            this.group = group;
            this.messageId = messageId;
        }

        public Long messageId() {
            return messageId;
        }

        public void bind(Long id) {
            int rows = jdbc.update("""
                    UPDATE im_send_request SET private_message_id=?,group_message_id=?
                     WHERE sender_id=? AND local_id=? AND private_message_id IS NULL AND group_message_id IS NULL
                    """, group ? null : id, group ? id : null, sender, localId);
            if (rows != 1) {
                throw new IllegalStateException("发送请求绑定失败");
            }
            messageId = id;
        }

        @Override
        public void beforeCommit(boolean readOnly) {
            if (messageId == null) {
                throw new IllegalStateException("不允许提交未绑定消息的发送请求");
            }
        }
    }
}
