-- 只读。以本页最后的 (sender_id,local_id) 作为下页游标；首次无需设置。
-- 从发送请求出发：系统提示、撤回等本来就不需要客户端幂等键。
WITH requests AS (
    SELECT sender_id, local_id, created_at, private_message_id, group_message_id
    FROM im_send_request
    WHERE sender_id > COALESCE(@after_sender, 0)
       OR (sender_id = @after_sender AND local_id > CONVERT(@after_local USING utf8mb4) COLLATE utf8mb4_0900_bin)
    ORDER BY sender_id, local_id LIMIT 200
)
SELECT r.sender_id, r.local_id, r.created_at,
    CASE
        WHEN r.private_message_id IS NULL AND r.group_message_id IS NULL THEN 'UNBOUND'
        WHEN NOT (COALESCE(p.send_id,g.send_id) <=> r.sender_id)
          OR NOT (CAST(COALESCE(p.local_id,g.local_id) AS BINARY) <=> CAST(r.local_id AS BINARY))
            THEN 'MESSAGE_MISMATCH'
        WHEN op.id IS NULL AND og.id IS NULL THEN 'OUTBOX_MISSING'
        WHEN COALESCE(op.seq_no,og.seq_no) <> COALESCE(p.seq_no,g.seq_no)
          OR COALESCE(op.conversation_key,og.conversation_key) <>
             COALESCE(CONCAT('P:',p.conv_key),CONCAT('G:',g.group_id)) THEN 'OUTBOX_MISMATCH'
        ELSE 'OK'
    END AS result
FROM requests r
LEFT JOIN im_private_message p ON p.id = r.private_message_id
LEFT JOIN im_group_message g ON g.id = r.group_message_id
LEFT JOIN im_message_outbox op ON op.private_message_id = r.private_message_id
LEFT JOIN im_message_outbox og ON og.group_message_id = r.group_message_id
ORDER BY r.sender_id,r.local_id;
