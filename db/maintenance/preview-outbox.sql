-- 只读。每页最多 200 行，按主键继续，不显示收件人或正文。
SELECT id,status,updated_at,attempts,
       IF(packed_payload IS NULL, 'JSON', 'PACKED') AS storage,
       COALESCE(JSON_STORAGE_SIZE(payload),OCTET_LENGTH(packed_payload)) AS snapshot_bytes,
       CASE WHEN status IN ('PUBLISHED','OFFLINE') AND payload IS NOT NULL
            THEN JSON_STORAGE_SIZE(payload) - OCTET_LENGTH(COMPRESS(CAST(payload AS BINARY)))
       END AS potential_saved_bytes
FROM im_message_outbox
WHERE id > COALESCE(@after_event,0)
ORDER BY id LIMIT 200;
