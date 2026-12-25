-- 仅还原快照，不改变投递状态、不重新发布。范围规则与压缩一致。
UPDATE im_message_outbox
SET payload = CAST(CONVERT(UNCOMPRESS(packed_payload) USING utf8mb4) AS JSON),
    packed_payload = NULL, updated_at = updated_at
WHERE id BETWEEN @outbox_first AND @outbox_last
  AND @outbox_first >= 1 AND @outbox_last BETWEEN @outbox_first AND @outbox_first + 199
  AND status IN ('PUBLISHED','OFFLINE') AND payload IS NULL AND packed_payload IS NOT NULL;
SELECT ROW_COUNT() AS restored;
