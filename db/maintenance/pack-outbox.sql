-- 仅手动执行，先预览。显式给定起止主键（含两端、最多 200 个编号）和终态时间上界。
-- 原位保留消息、事件、顺序、投递时间和幂等关系。先验证压缩后重新解析的 JSON 可以逐字节还原。
UPDATE im_message_outbox
SET packed_payload = COMPRESS(CAST(payload AS BINARY)),
    payload = NULL, updated_at = updated_at
WHERE id BETWEEN @outbox_first AND @outbox_last
  AND @outbox_first >= 1 AND @outbox_last BETWEEN @outbox_first AND @outbox_first + 199
  AND updated_at < CAST(@outbox_before AS DATETIME(3))
  AND CAST(@outbox_before AS DATETIME(3)) <= CURRENT_TIMESTAMP(3)
  AND status IN ('PUBLISHED','OFFLINE') AND payload IS NOT NULL AND packed_payload IS NULL
  AND JSON_STORAGE_SIZE(payload) >= OCTET_LENGTH(COMPRESS(CAST(payload AS BINARY))) + 64
  AND CAST(payload AS BINARY) =
      CAST(CAST(CONVERT(UNCOMPRESS(COMPRESS(CAST(payload AS BINARY))) USING utf8mb4) AS JSON) AS BINARY);
SELECT ROW_COUNT() AS packed;
