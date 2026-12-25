-- READY 和 RETRY 共用一段有序索引，按到期时间、主键领取。
-- pending 仍单独用于判断会话前序，不把 DEAD 当作已完成。
ALTER TABLE im_message_outbox
    ADD COLUMN claimable TINYINT GENERATED ALWAYS AS (status IN ('READY','RETRY')) VIRTUAL,
    DROP INDEX idx_outbox_due,
    ADD INDEX idx_outbox_due (claimable, next_retry_time, id);
