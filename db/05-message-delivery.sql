-- 只追加两张技术表；不重建原版消息表，不把旧记录重新投递。
CREATE TABLE im_send_request (
    sender_id BIGINT NOT NULL,
    local_id VARCHAR(32) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_bin NOT NULL,
    request_hash BINARY(32) NOT NULL COMMENT '按发送原文、消息类型、目标及群选项计算，过滤敏感词前',
    private_message_id BIGINT,
    group_message_id BIGINT,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    PRIMARY KEY (sender_id, local_id),
    UNIQUE KEY uk_request_private (private_message_id),
    UNIQUE KEY uk_request_group (group_message_id),
    CONSTRAINT fk_request_sender FOREIGN KEY (sender_id) REFERENCES im_user(id),
    CONSTRAINT fk_request_private FOREIGN KEY (private_message_id) REFERENCES im_private_message(id),
    CONSTRAINT fk_request_group FOREIGN KEY (group_message_id) REFERENCES im_group_message(id),
    -- 两列均空仅用于事务内部占位，应用在同一事务绑定且校验影响行数。
    CONSTRAINT ck_request_one_kind CHECK (private_message_id IS NULL OR group_message_id IS NULL)
) ENGINE=InnoDB CHARSET=utf8mb4 COMMENT='跨私聊、群聊共用的发送请求标识';

CREATE TABLE im_message_outbox (
    id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
    event_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    conversation_key VARCHAR(66) CHARACTER SET ascii COLLATE ascii_bin NOT NULL COMMENT 'P:双向会话键 或 G:群号',
    seq_no INT NOT NULL,
    private_message_id BIGINT,
    group_message_id BIGINT,
    payload JSON NOT NULL COMMENT '原推送对象快照，包含接收人和终端策略，不保存动态网关编号',
    status ENUM('READY','CLAIMED','RETRY','PUBLISHED','OFFLINE','DEAD') NOT NULL DEFAULT 'READY',
    pending TINYINT GENERATED ALWAYS AS (status NOT IN ('PUBLISHED','OFFLINE')) STORED,
    attempt_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin,
    attempts INT UNSIGNED NOT NULL DEFAULT 0,
    next_retry_time DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    lease_until DATETIME(3),
    last_error VARCHAR(160),
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    UNIQUE KEY uk_event (event_id),
    UNIQUE KEY uk_outbox_private (private_message_id),
    UNIQUE KEY uk_outbox_group (group_message_id),
    UNIQUE KEY uk_outbox_seq (conversation_key, seq_no),
    KEY idx_outbox_head (conversation_key, pending, seq_no),
    KEY idx_outbox_due (status, next_retry_time, id),
    KEY idx_outbox_lease (status, lease_until, id),
    CONSTRAINT fk_outbox_private FOREIGN KEY (private_message_id) REFERENCES im_private_message(id),
    CONSTRAINT fk_outbox_group FOREIGN KEY (group_message_id) REFERENCES im_group_message(id),
    CONSTRAINT ck_outbox_kind CHECK (
        (private_message_id IS NOT NULL AND group_message_id IS NULL AND conversation_key LIKE 'P:%')
        OR (group_message_id IS NOT NULL AND private_message_id IS NULL AND conversation_key LIKE 'G:%')),
    CONSTRAINT ck_outbox_lease CHECK (
        (status = 'CLAIMED' AND lease_until IS NOT NULL AND attempt_id IS NOT NULL)
        OR (status <> 'CLAIMED' AND lease_until IS NULL AND attempt_id IS NULL))
) ENGINE=InnoDB CHARSET=utf8mb4 COMMENT='消息事务发件箱，发布成功不等于终端送达';
