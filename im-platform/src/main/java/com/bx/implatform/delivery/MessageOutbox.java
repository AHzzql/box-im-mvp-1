package com.bx.implatform.delivery;

import com.bx.imcommon.model.IMGroupMessage;
import com.bx.imcommon.model.IMPrivateMessage;
import com.bx.implatform.entity.GroupMessage;
import com.bx.implatform.entity.PrivateMessage;
import com.bx.implatform.vo.GroupMessageVO;
import com.bx.implatform.vo.PrivateMessageVO;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import lombok.RequiredArgsConstructor;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

import java.util.List;
import java.util.UUID;

@Component
@RequiredArgsConstructor
@Transactional(propagation = Propagation.MANDATORY)
public class MessageOutbox {
    private final JdbcTemplate jdbc;
    private final OutboxRelay relay;
    private final ObjectMapper json;

    public void enqueue(PrivateMessage message, IMPrivateMessage<PrivateMessageVO> push) {
        enqueue(message, List.of(push));
    }

    public void enqueue(PrivateMessage message, List<IMPrivateMessage<PrivateMessageVO>> pushes) {
        insert("P:" + message.getConvKey(), message.getSeqNo(), message.getId(), null, pushes);
    }

    public void enqueue(GroupMessage message, IMGroupMessage<GroupMessageVO> push) {
        insert("G:" + message.getGroupId(), message.getSeqNo(), null, message.getId(), push);
    }

    private void insert(String conversation, Long seqNo, Long privateId, Long groupId, Object payload) {
        try {
            jdbc.update("""
                    INSERT INTO im_message_outbox(event_id,conversation_key,seq_no,private_message_id,group_message_id,payload)
                    VALUES (?,?,?,?,?,?)
                    """, UUID.randomUUID().toString(), conversation, seqNo, privateId, groupId, json.writeValueAsString(payload));
        } catch (JsonProcessingException ex) {
            throw new IllegalStateException("无法保存推送快照", ex);
        }
        CommitActions.afterCommit(relay::wake);
    }
}
