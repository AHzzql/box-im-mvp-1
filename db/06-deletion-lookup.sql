-- 调用 findByChatIdAndType 与 deleteByMessage 时按用户、类型、会话过滤。
-- 保留原 user_id 左前缀；不增加唯一约束，也不改变单条删除/清空会话的语义。
ALTER TABLE im_message_deletion
    DROP INDEX idx_user_id,
    ADD INDEX idx_deletion_chat (user_id, chat_type, chat_id, message_id);
