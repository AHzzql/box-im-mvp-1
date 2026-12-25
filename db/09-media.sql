-- 保留旧消息正文、存储地址和主键。存量文件不可凭历史记录推断上传人，也不自动回收。
ALTER TABLE im_file_info
    ADD COLUMN lifecycle ENUM('LEGACY','ACTIVE','DELETING') NOT NULL DEFAULT 'LEGACY',
    ADD UNIQUE KEY uk_file_path (file_path),
    ADD KEY idx_thumb_path (compressed_path),
    ADD KEY idx_file_expiry (is_permanent,lifecycle,upload_time,id);

-- 内容去重后仍需分别证明各账号真的上传过该文件。不是每个收件人一条记录。
CREATE TABLE im_file_upload (
    file_id BIGINT NOT NULL,
    user_id BIGINT NOT NULL,
    uploaded_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    bound_at DATETIME(3) NULL,
    PRIMARY KEY (file_id,user_id),
    CONSTRAINT fk_upload_file FOREIGN KEY (file_id) REFERENCES im_file_info(id) ON DELETE CASCADE,
    CONSTRAINT fk_upload_user FOREIGN KEY (user_id) REFERENCES im_user(id)
) ENGINE=InnoDB CHARSET=utf8mb4 COMMENT='文件复用与上传者授权';

ALTER TABLE im_private_message
    ADD COLUMN file_id BIGINT NULL,
    ADD KEY idx_private_file (file_id,send_time),
    ADD CONSTRAINT fk_private_file FOREIGN KEY (file_id) REFERENCES im_file_info(id),
    ADD CONSTRAINT ck_private_file_type CHECK (file_id IS NULL OR type IN (1,2));
ALTER TABLE im_group_message
    ADD COLUMN file_id BIGINT NULL,
    ADD KEY idx_group_file (file_id,send_time),
    ADD CONSTRAINT fk_group_file FOREIGN KEY (file_id) REFERENCES im_file_info(id),
    ADD CONSTRAINT ck_group_file_type CHECK (file_id IS NULL OR type IN (1,2));
ALTER TABLE im_user
    ADD COLUMN avatar_file_id BIGINT NULL,
    ADD CONSTRAINT fk_user_avatar FOREIGN KEY (avatar_file_id) REFERENCES im_file_info(id);
ALTER TABLE im_group
    ADD COLUMN avatar_file_id BIGINT NULL,
    ADD CONSTRAINT fk_group_avatar FOREIGN KEY (avatar_file_id) REFERENCES im_file_info(id);

-- 只回填原图和缩略图成对匹配、或普通文件地址完整匹配的记录。无法核实的旧地址保持 NULL。
UPDATE im_user a JOIN im_file_info f ON f.file_path=a.head_image
SET a.avatar_file_id=f.id
WHERE f.file_type=1 AND CAST(f.file_path AS BINARY)=CAST(a.head_image AS BINARY)
  AND CAST(f.compressed_path AS BINARY)=CAST(a.head_image_thumb AS BINARY);
UPDATE im_group a JOIN im_file_info f ON f.file_path=a.head_image
SET a.avatar_file_id=f.id
WHERE f.file_type=1 AND CAST(f.file_path AS BINARY)=CAST(a.head_image AS BINARY)
  AND CAST(f.compressed_path AS BINARY)=CAST(a.head_image_thumb AS BINARY);
UPDATE im_private_message m JOIN im_file_info f
  ON f.file_path=JSON_UNQUOTE(JSON_EXTRACT(IF(JSON_VALID(m.content),m.content,'{}'),
                IF(m.type=1,'$.originUrl','$.url')))
SET m.file_id=f.id
WHERE m.type IN (1,2) AND f.file_type=IF(m.type=1,1,0)
  AND CAST(f.file_path AS BINARY)=CAST(JSON_UNQUOTE(JSON_EXTRACT(IF(JSON_VALID(m.content),m.content,'{}'),
                IF(m.type=1,'$.originUrl','$.url'))) AS BINARY)
  AND (m.type=2 OR CAST(f.compressed_path AS BINARY)=CAST(JSON_UNQUOTE(JSON_EXTRACT(
                IF(JSON_VALID(m.content),m.content,'{}'),'$.thumbUrl')) AS BINARY));
UPDATE im_group_message m JOIN im_file_info f
  ON f.file_path=JSON_UNQUOTE(JSON_EXTRACT(IF(JSON_VALID(m.content),m.content,'{}'),
                IF(m.type=1,'$.originUrl','$.url')))
SET m.file_id=f.id
WHERE m.type IN (1,2) AND f.file_type=IF(m.type=1,1,0)
  AND CAST(f.file_path AS BINARY)=CAST(JSON_UNQUOTE(JSON_EXTRACT(IF(JSON_VALID(m.content),m.content,'{}'),
                IF(m.type=1,'$.originUrl','$.url'))) AS BINARY)
  AND (m.type=2 OR CAST(f.compressed_path AS BINARY)=CAST(JSON_UNQUOTE(JSON_EXTRACT(
                IF(JSON_VALID(m.content),m.content,'{}'),'$.thumbUrl')) AS BINARY));
