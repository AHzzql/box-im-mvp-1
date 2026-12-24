-- 原版 reloadSendingMessage 的查回条件是会话加 localIds，而不是 seq_no。
-- 非唯一索引：只缩小候选范围，不改变消息标识、重发语义或原服务端校验。
ALTER TABLE im_private_message ADD INDEX idx_private_local (conv_key, local_id);
ALTER TABLE im_group_message ADD INDEX idx_group_local (group_id, local_id);
