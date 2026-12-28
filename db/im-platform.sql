-- 校园即时通信系统，适用于 MySQL 8.0 的空数据库 im_platform。
-- 按外键依赖顺序建表，最后导入敏感词库。
SET NAMES utf8mb4;

CREATE TABLE `im_file_info` (
  `id` bigint NOT NULL AUTO_INCREMENT COMMENT 'id',
  `file_name` varchar(255) NOT NULL COMMENT '文件名',
  `file_path` varchar(255) NOT NULL COMMENT '文件地址',
  `file_size` int NOT NULL COMMENT '文件大小',
  `file_type` tinyint NOT NULL COMMENT '0:普通文件 1:图片 2:视频',
  `compressed_path` varchar(255) DEFAULT NULL COMMENT '压缩文件路径',
  `cover_path` varchar(255) DEFAULT NULL COMMENT '封面文件路径，仅视频文件有效',
  `upload_time` datetime DEFAULT CURRENT_TIMESTAMP COMMENT '上传时间',
  `is_permanent` tinyint(1) DEFAULT '0' COMMENT '是否永久文件',
  `md5` varchar(64) NOT NULL COMMENT '文件md5',
  `lifecycle` enum('LEGACY','ACTIVE','DELETING') NOT NULL DEFAULT 'LEGACY',
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_file_path` (`file_path`),
  KEY `idx_md5` (`md5`),
  KEY `idx_thumb_path` (`compressed_path`),
  KEY `idx_file_expiry` (`is_permanent`,`lifecycle`,`upload_time`,`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci COMMENT='文件';

CREATE TABLE `im_user` (
  `id` bigint NOT NULL AUTO_INCREMENT COMMENT 'id',
  `user_name` varchar(255) NOT NULL COMMENT '用户名',
  `nick_name` varchar(255) NOT NULL COMMENT '用户昵称',
  `head_image` varchar(255) DEFAULT '' COMMENT '用户头像',
  `head_image_thumb` varchar(255) DEFAULT '' COMMENT '用户头像缩略图',
  `password` varchar(255) NOT NULL COMMENT '密码',
  `sex` tinyint DEFAULT '0' COMMENT '性别 0:男 1:女',
  `is_banned` tinyint(1) DEFAULT '0' COMMENT '是否被封禁 0:否 1:是',
  `reason` varchar(255) DEFAULT '' COMMENT '被封禁原因',
  `type` smallint DEFAULT '1' COMMENT '用户类型 1:普通用户 2:审核账户',
  `signature` varchar(1024) DEFAULT '' COMMENT '个性签名',
  `last_login_time` datetime DEFAULT NULL COMMENT '最后登录时间',
  `created_time` datetime DEFAULT CURRENT_TIMESTAMP COMMENT '创建时间',
  `avatar_file_id` bigint DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `idx_user_name` (`user_name`),
  KEY `idx_nick_name` (`nick_name`),
  KEY `fk_user_avatar` (`avatar_file_id`),
  CONSTRAINT `fk_user_avatar` FOREIGN KEY (`avatar_file_id`) REFERENCES `im_file_info` (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci COMMENT='用户';

CREATE TABLE `im_file_upload` (
  `file_id` bigint NOT NULL,
  `user_id` bigint NOT NULL,
  `uploaded_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `bound_at` datetime(3) DEFAULT NULL,
  PRIMARY KEY (`file_id`,`user_id`),
  KEY `fk_upload_user` (`user_id`),
  CONSTRAINT `fk_upload_file` FOREIGN KEY (`file_id`) REFERENCES `im_file_info` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_upload_user` FOREIGN KEY (`user_id`) REFERENCES `im_user` (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci COMMENT='文件复用与上传者授权';

CREATE TABLE `im_friend` (
  `id` bigint NOT NULL AUTO_INCREMENT COMMENT 'id',
  `user_id` bigint NOT NULL COMMENT '用户id',
  `friend_id` bigint NOT NULL COMMENT '好友id',
  `friend_nick_name` varchar(255) NOT NULL COMMENT '好友昵称',
  `friend_head_image` varchar(255) DEFAULT '' COMMENT '好友头像',
  `is_dnd` tinyint DEFAULT '0' COMMENT '免打扰标识(do not disturb)  0:关闭   1:开启',
  `is_top` tinyint(1) DEFAULT '0' COMMENT '是否置顶会话',
  `deleted` tinyint DEFAULT '0' COMMENT '删除标识  0：正常   1：已删除',
  `created_time` datetime DEFAULT CURRENT_TIMESTAMP COMMENT '创建时间',
  `version` bigint DEFAULT '0' COMMENT '版本号',
  PRIMARY KEY (`id`),
  UNIQUE KEY `idx_user_friend_id` (`user_id`,`friend_id`),
  KEY `idx_friend_id` (`friend_id`),
  KEY `idx_friend_version` (`user_id`,`version`),
  CONSTRAINT `fk_friend_target` FOREIGN KEY (`friend_id`) REFERENCES `im_user` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_friend_user` FOREIGN KEY (`user_id`) REFERENCES `im_user` (`id`) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci COMMENT='好友';

CREATE TABLE `im_group` (
  `id` bigint NOT NULL AUTO_INCREMENT COMMENT 'id',
  `name` varchar(255) NOT NULL COMMENT '群名字',
  `owner_id` bigint NOT NULL COMMENT '群主id',
  `head_image` varchar(255) DEFAULT '' COMMENT '群头像',
  `head_image_thumb` varchar(255) DEFAULT '' COMMENT '群头像缩略图',
  `notice` varchar(1024) DEFAULT '' COMMENT '群公告',
  `is_banned` tinyint(1) DEFAULT '0' COMMENT '是否被封禁 0:否 1:是',
  `reason` varchar(255) DEFAULT '' COMMENT '被封禁原因',
  `dissolve` tinyint(1) DEFAULT '0' COMMENT '是否已解散',
  `created_time` datetime DEFAULT CURRENT_TIMESTAMP COMMENT '创建时间',
  `avatar_file_id` bigint DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `fk_group_owner` (`owner_id`),
  KEY `fk_group_avatar` (`avatar_file_id`),
  CONSTRAINT `fk_group_avatar` FOREIGN KEY (`avatar_file_id`) REFERENCES `im_file_info` (`id`),
  CONSTRAINT `fk_group_owner` FOREIGN KEY (`owner_id`) REFERENCES `im_user` (`id`) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci COMMENT='群';

CREATE TABLE `im_group_member` (
  `id` bigint NOT NULL AUTO_INCREMENT COMMENT 'id',
  `group_id` bigint NOT NULL COMMENT '群id',
  `user_id` bigint NOT NULL COMMENT '用户id',
  `user_nick_name` varchar(255) DEFAULT '' COMMENT '用户昵称',
  `remark_nick_name` varchar(255) DEFAULT '' COMMENT '显示昵称备注',
  `head_image` varchar(255) DEFAULT '' COMMENT '用户头像',
  `remark_group_name` varchar(255) DEFAULT '' COMMENT '显示群名备注',
  `is_dnd` tinyint(1) DEFAULT NULL COMMENT '免打扰标识(do not disturb)  0:关闭   1:开启',
  `is_top` tinyint(1) DEFAULT '0' COMMENT '是否置顶会话',
  `quit` tinyint(1) DEFAULT '0' COMMENT '是否已退出',
  `quit_time` datetime DEFAULT NULL COMMENT '退出时间',
  `created_time` datetime(3) DEFAULT CURRENT_TIMESTAMP(3) COMMENT '创建时间',
  `version` bigint DEFAULT '0' COMMENT '版本号',
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_group_user` (`group_id`,`user_id`),
  KEY `idx_group_id` (`group_id`),
  KEY `idx_user_id` (`user_id`),
  KEY `idx_group_version` (`group_id`,`version`),
  KEY `idx_user_version` (`user_id`,`version`),
  CONSTRAINT `fk_member_group` FOREIGN KEY (`group_id`) REFERENCES `im_group` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_member_user` FOREIGN KEY (`user_id`) REFERENCES `im_user` (`id`) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci COMMENT='群成员';

CREATE TABLE `im_private_message` (
  `id` bigint NOT NULL AUTO_INCREMENT COMMENT 'id',
  `local_id` varchar(32) DEFAULT NULL COMMENT '业务id,由前端生成',
  `seq_no` int NOT NULL COMMENT '序列号,单个会话消息的序号连续递增',
  `send_id` bigint NOT NULL COMMENT '发送用户id',
  `recv_id` bigint NOT NULL COMMENT '接收用户id',
  `conv_key` varchar(64) NOT NULL COMMENT '会话key，格式:userId1_userId2',
  `content` text CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci COMMENT '发送内容',
  `type` tinyint NOT NULL COMMENT '消息类型 0:文字 1:图片 2:文件 3:语音 4:视频 21:提示',
  `status` tinyint NOT NULL COMMENT '状态 0:未读 1:已发送 2:撤回 3:已读',
  `send_time` datetime(3) DEFAULT CURRENT_TIMESTAMP(3) COMMENT '发送时间',
  `file_id` bigint DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `idx_conv_key_seq_no` (`conv_key`,`seq_no`),
  KEY `idx_send_recv_id` (`send_id`,`recv_id`,`id`),
  KEY `idx_recv_id` (`recv_id`),
  KEY `idx_private_local` (`conv_key`,`local_id`),
  KEY `idx_private_file` (`file_id`,`send_time`),
  KEY `idx_private_read` (`send_id`,`recv_id`,`status`,`id`),
  CONSTRAINT `fk_private_file` FOREIGN KEY (`file_id`) REFERENCES `im_file_info` (`id`),
  CONSTRAINT `fk_private_friend` FOREIGN KEY (`send_id`, `recv_id`) REFERENCES `im_friend` (`user_id`, `friend_id`) ON DELETE RESTRICT,
  CONSTRAINT `ck_private_file_type` CHECK (`file_id` IS NULL OR `type` IN (1, 2))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci COMMENT='私聊消息';

CREATE TABLE `im_group_message` (
  `id` bigint NOT NULL AUTO_INCREMENT COMMENT 'id',
  `local_id` varchar(32) DEFAULT NULL COMMENT '业务id,由前端生成',
  `group_id` bigint NOT NULL COMMENT '群id',
  `seq_no` int NOT NULL COMMENT '序列号,单个会话消息的序号连续递增',
  `send_id` bigint NOT NULL COMMENT '发送用户id',
  `send_nick_name` varchar(255) DEFAULT '' COMMENT '发送用户昵称',
  `content` text CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci COMMENT '发送内容',
  `at_user_ids` varchar(1024) DEFAULT NULL COMMENT '被@的用户id列表，逗号分隔',
  `receipt` tinyint(1) DEFAULT '0' COMMENT '是否回执消息',
  `receipt_ok` tinyint(1) DEFAULT '0' COMMENT '回执消息是否完成',
  `type` tinyint NOT NULL COMMENT '消息类型 0:文字 1:图片 2:文件 3:语音 4:视频 21:提示',
  `status` tinyint DEFAULT '0' COMMENT '状态 0:未发出  2:撤回 ',
  `send_time` datetime(3) DEFAULT CURRENT_TIMESTAMP(3) COMMENT '发送时间',
  `file_id` bigint DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `idx_group_id_seq_no` (`group_id`,`seq_no`),
  KEY `idx_send_time` (`send_time`),
  KEY `idx_group_local` (`group_id`,`local_id`),
  KEY `idx_group_file` (`file_id`,`send_time`),
  KEY `idx_group_receipt` (`group_id`,`receipt`,`id`),
  CONSTRAINT `fk_group_file` FOREIGN KEY (`file_id`) REFERENCES `im_file_info` (`id`),
  CONSTRAINT `fk_message_group` FOREIGN KEY (`group_id`) REFERENCES `im_group` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `ck_group_file_type` CHECK (`file_id` IS NULL OR `type` IN (1, 2))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci COMMENT='群消息';

CREATE TABLE `im_message_deletion` (
  `id` bigint NOT NULL AUTO_INCREMENT COMMENT 'id',
  `user_id` bigint NOT NULL COMMENT '用户id',
  `chat_type` tinyint NOT NULL COMMENT '会话类型 1:私聊 2:群聊',
  `chat_id` bigint NOT NULL COMMENT '好友id、群聊id',
  `message_id` bigint DEFAULT NULL COMMENT '消息id',
  `delete_type` tinyint NOT NULL COMMENT '删除类型 1:按消息删除 2:按会话删除',
  `delete_time` datetime DEFAULT CURRENT_TIMESTAMP COMMENT '消息删除时间',
  PRIMARY KEY (`id`),
  KEY `idx_deletion_chat` (`user_id`,`chat_type`,`chat_id`,`message_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci COMMENT='消息删除记录';

CREATE TABLE `im_send_request` (
  `sender_id` bigint NOT NULL,
  `local_id` varchar(32) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_bin NOT NULL,
  `request_hash` binary(32) NOT NULL COMMENT '按发送原文、消息类型、目标及群选项计算，过滤敏感词前',
  `private_message_id` bigint DEFAULT NULL,
  `group_message_id` bigint DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`sender_id`,`local_id`),
  UNIQUE KEY `uk_request_private` (`private_message_id`),
  UNIQUE KEY `uk_request_group` (`group_message_id`),
  CONSTRAINT `fk_request_group` FOREIGN KEY (`group_message_id`) REFERENCES `im_group_message` (`id`),
  CONSTRAINT `fk_request_private` FOREIGN KEY (`private_message_id`) REFERENCES `im_private_message` (`id`),
  CONSTRAINT `fk_request_sender` FOREIGN KEY (`sender_id`) REFERENCES `im_user` (`id`),
  CONSTRAINT `ck_request_one_kind` CHECK (`private_message_id` IS NULL OR `group_message_id` IS NULL)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci COMMENT='跨私聊、群聊共用的发送请求标识';

CREATE TABLE `im_message_outbox` (
  `id` bigint NOT NULL AUTO_INCREMENT,
  `event_id` char(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `conversation_key` varchar(66) CHARACTER SET ascii COLLATE ascii_bin NOT NULL COMMENT 'P:双向会话键 或 G:群号',
  `seq_no` int NOT NULL,
  `private_message_id` bigint DEFAULT NULL,
  `group_message_id` bigint DEFAULT NULL,
  `payload` json DEFAULT NULL COMMENT '原推送快照；仅完成并压缩后为空',
  `status` enum('READY','CLAIMED','RETRY','PUBLISHED','OFFLINE','DEAD') NOT NULL DEFAULT 'READY',
  `pending` tinyint GENERATED ALWAYS AS ((`status` not in ('PUBLISHED','OFFLINE'))) STORED,
  `attempt_id` char(36) CHARACTER SET ascii COLLATE ascii_bin DEFAULT NULL,
  `attempts` int unsigned NOT NULL DEFAULT '0',
  `next_retry_time` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `lease_until` datetime(3) DEFAULT NULL,
  `last_error` varchar(160) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  `claimable` tinyint GENERATED ALWAYS AS ((`status` in ('READY','RETRY'))) VIRTUAL,
  `packed_payload` longblob COMMENT '终态快照的 COMPRESS(utf8mb4 JSON) 可逆副本',
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_event` (`event_id`),
  UNIQUE KEY `uk_outbox_seq` (`conversation_key`,`seq_no`),
  UNIQUE KEY `uk_outbox_private` (`private_message_id`),
  UNIQUE KEY `uk_outbox_group` (`group_message_id`),
  KEY `idx_outbox_head` (`conversation_key`,`pending`,`seq_no`),
  KEY `idx_outbox_lease` (`status`,`lease_until`,`id`),
  KEY `idx_outbox_due` (`claimable`,`next_retry_time`,`id`),
  CONSTRAINT `fk_outbox_group` FOREIGN KEY (`group_message_id`) REFERENCES `im_group_message` (`id`),
  CONSTRAINT `fk_outbox_private` FOREIGN KEY (`private_message_id`) REFERENCES `im_private_message` (`id`),
  CONSTRAINT `ck_outbox_kind` CHECK ((((`private_message_id` is not null) and (`group_message_id` is null) and (`conversation_key` like 'P:%')) or ((`group_message_id` is not null) and (`private_message_id` is null) and (`conversation_key` like 'G:%')))),
  CONSTRAINT `ck_outbox_lease` CHECK ((((`status` = 'CLAIMED') and (`lease_until` is not null) and (`attempt_id` is not null)) or ((`status` <> 'CLAIMED') and (`lease_until` is null) and (`attempt_id` is null)))),
  CONSTRAINT `ck_outbox_payload` CHECK ((((`payload` is not null) and (`packed_payload` is null)) or ((`payload` is null) and (`packed_payload` is not null) and (`status` in ('PUBLISHED','OFFLINE')) and (coalesce(json_valid(convert(uncompress(`packed_payload`) using utf8mb4)),0) = 1))))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci COMMENT='消息事务发件箱，发布成功不等于终端送达';

CREATE TABLE `im_sensitive_word` (
  `id` bigint NOT NULL AUTO_INCREMENT COMMENT 'id',
  `content` varchar(64) NOT NULL COMMENT '敏感词内容',
  `enabled` tinyint(1) DEFAULT '0' COMMENT '是否启用 0:未启用 1:启用',
  `creator` bigint DEFAULT NULL COMMENT '创建者',
  `create_time` datetime DEFAULT CURRENT_TIMESTAMP COMMENT '创建时间',
  PRIMARY KEY (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci COMMENT='敏感词';
