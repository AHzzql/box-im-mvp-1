-- 已读位置冷查：原来的 (send_id,recv_id,id) 仍服务于方向范围更新。
ALTER TABLE im_private_message
    ADD INDEX idx_private_read (send_id,recv_id,status,id),
    ALGORITHM=INPLACE, LOCK=NONE;

-- 群内回执是可选的，按回执标志定位，再按消息主键分批前进。
ALTER TABLE im_group_message
    ADD INDEX idx_group_receipt (group_id,receipt,id),
    ALGORITHM=INPLACE, LOCK=NONE;
