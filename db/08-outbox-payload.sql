-- 仅增加可选的无损冷存能力，不改变原有行，不自动压缩。
-- 所有非终态（含 DEAD）仍必须保有可直接投递的原始快照。
ALTER TABLE im_message_outbox
    MODIFY COLUMN payload JSON NULL COMMENT '原推送快照；仅完成并压缩后为空',
    ADD COLUMN packed_payload LONGBLOB NULL COMMENT '终态快照的 COMPRESS(utf8mb4 JSON) 可逆副本',
    ADD CONSTRAINT ck_outbox_payload CHECK (
        (payload IS NOT NULL AND packed_payload IS NULL)
        OR (payload IS NULL AND packed_payload IS NOT NULL
            AND status IN ('PUBLISHED','OFFLINE')
            AND COALESCE(JSON_VALID(CONVERT(UNCOMPRESS(packed_payload) USING utf8mb4)),0) = 1)
    );
