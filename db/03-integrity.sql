-- 仅供 feature/mvp-1 新库初始化，在原版 im-platform.sql 之后执行一次。
-- 不关闭外键检查，不迁移旧版本号或猜测原有入群时间的毫秒值。
ALTER TABLE im_friend
    ADD INDEX idx_friend_version (user_id, version),
    ADD CONSTRAINT fk_friend_user FOREIGN KEY (user_id) REFERENCES im_user (id) ON DELETE RESTRICT,
    ADD CONSTRAINT fk_friend_target FOREIGN KEY (friend_id) REFERENCES im_user (id) ON DELETE RESTRICT;

ALTER TABLE im_group
    ADD CONSTRAINT fk_group_owner FOREIGN KEY (owner_id) REFERENCES im_user (id) ON DELETE RESTRICT;

ALTER TABLE im_group_member
    MODIFY COLUMN created_time DATETIME(3) DEFAULT CURRENT_TIMESTAMP(3) COMMENT '创建时间',
    ADD UNIQUE KEY uk_group_user (group_id, user_id),
    ADD INDEX idx_group_version (group_id, version),
    ADD INDEX idx_user_version (user_id, version),
    ADD CONSTRAINT fk_member_group FOREIGN KEY (group_id) REFERENCES im_group (id) ON DELETE RESTRICT,
    ADD CONSTRAINT fk_member_user FOREIGN KEY (user_id) REFERENCES im_user (id) ON DELETE RESTRICT;

-- 沿用原版索引名、列顺序与 Redis 会话发号；升级唯一性，不要求序号无间断。
-- 好友解除是逻辑删除，历史消息仍指向原方向的好友关系。
ALTER TABLE im_private_message
    DROP INDEX idx_conv_key_seq_no,
    ADD UNIQUE KEY idx_conv_key_seq_no (conv_key, seq_no),
    ADD CONSTRAINT fk_private_friend FOREIGN KEY (send_id, recv_id)
        REFERENCES im_friend (user_id, friend_id) ON DELETE RESTRICT;

-- 原版封禁及解封通知的发送者为系统号 0，不是群成员。真实用户发送仍由群消息服务检查成员资格。
ALTER TABLE im_group_message
    DROP INDEX idx_group_id_seq_no,
    ADD UNIQUE KEY idx_group_id_seq_no (group_id, seq_no),
    ADD CONSTRAINT fk_message_group FOREIGN KEY (group_id) REFERENCES im_group (id) ON DELETE RESTRICT;
