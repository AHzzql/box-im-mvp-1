# 发件箱和发送请求的维护

适用 MySQL 8.0.46、使用[统一建表脚本](../im-platform.sql)初始化的 `im_platform`。本目录不挂到初始化目录，没有定时清理。脚本使用当前数据库会话的参数。先确认实例、库和备份；下列 `SOURCE` 命令供从项目根目录启动的 MySQL 命令行客户端使用。图形化客户端可在**同一连接**设置变量后运行相应文件。

| 记录 | 生命周期 | 维护边界 |
|---|---|---|
| `im_send_request` | 同一事务内占位、绑定；回滚不留下占位；提交后保留原键、摘要和消息指向 | 同键同内容返回原消息当前状态，换内容拒绝。历史可见窗口不是发送重试截止时间，不能据此删键或重算过滤前摘要。 |
| `READY`、`RETRY` | 到期后可领取，仍需无更早的未完成前序 | 始终保留原始快照。 |
| `CLAIMED` | 租约内处理，过期按主键和尝试标识回收 | 保留原始快照；不通过维护脚本改状态。 |
| `DEAD` | 隔离，仍阻塞同一会话后继 | 保留快照和现场，不压缩、不删除、不自动重放。 |
| `PUBLISHED`、`OFFLINE` | 发件箱的两个完成状态，不是对端已收或已读 | 仅在不再需要直接检查原始快照时手动压缩。保留原行、唯一键、状态、时间及消息关联。 |

## 1. 只读核对

[核对请求](audit-requests.sql) 从请求出发，按主键每页最多 200 条，分别连接私聊或群聊消息及对应事件。取上页最后一行的 `sender_id` 和 `local_id` 作为下一页起点。要求全库数量核对时，在停写或同一只读一致性快照中执行。系统提示和撤回不一定有客户端请求，不能反向据此断定缺失。

```sql
SET @after_sender = NULL; -- 上一页末条请求的发送者；第一页为空
SET @after_local = NULL;  -- 同一条请求的本地标识；第一页为空
SOURCE db/maintenance/audit-requests.sql
SET @after_event = 0;     -- 上一页末条事件主键；首次从 0 开始
SOURCE db/maintenance/preview-outbox.sql
```

除 `OK` 外，`UNBOUND` 表示未绑定，`MESSAGE_MISMATCH` 表示原消息缺失、发送者或本地标识不符，`OUTBOX_MISSING` 表示缺投递事件，`OUTBOX_MISMATCH` 表示会话或序号不符。异常需复核，脚本不补写、不发消息。核对的是引用关系，不能证明下游已收到消息。

## 2. 按明确范围压缩及还原

[预览](preview-outbox.sql) 按主键每页最多返回 200 行，显示状态、时间、快照字节数和理论可节省的字节数，不显示正文。先排除需要对账、排障或人工重放的范围。每批**主键首尾差不超过 199**，有空号时也按编号计算。不要用全表时间范围批量更新。

```sql
SET @outbox_first = NULL;  -- 本批首个事件主键（含），替换成已核对的正整数
SET @outbox_last = NULL;   -- 本批最后事件主键（含）
SET @outbox_before = NULL; -- 已确定的终态时间上界（不含），按数据库本地时间，不得晚于当前时间
SOURCE db/maintenance/pack-outbox.sql
```

空参数不执行压缩。仅当 `updated_at` 早于指定时间、转换前后规范化字节相同且快照至少减少 64 字节时才更新。64 字节是避免重写小记录的空间门槛，不是保留期限。压缩前为 `payload`，压缩后为 `packed_payload`，由数据库约束保证仅终态可使用压缩形式。每批一条更新，保持 `updated_at` 不变，重复运行同一批次不重复压缩。建议在低峰期逐批执行并复查影响行数。减少的是快照字段字节，不承诺表文件立即缩小。

压缩后直接读取 `payload` 会得到空值。查看单条快照时可在获授权的库中按主键读取，不需重投：

```sql
SET @inspect_id = NULL; -- 指定待查事件主键
SELECT id, status, COALESCE(payload, CAST(CONVERT(UNCOMPRESS(packed_payload) USING utf8mb4) AS JSON)) AS snapshot
FROM im_message_outbox WHERE id = @inspect_id;
```

还原前同样核对首尾主键。还原只恢复快照，不改变投递状态；对原始快照重复执行无影响。

```sql
SET @outbox_first = NULL; -- 待还原的首个事件主键（含）
SET @outbox_last = NULL;  -- 待还原的最后事件主键（含）
SOURCE db/maintenance/restore-outbox.sql
```

## 3. 结构回退

停写，排空在途投递并停止投递进程，备份，再逐批还原。确认下列查询为 **0** 才能移除压缩列。无法还原时停止操作、保留原表和备份。只回退压缩功能时保留领取索引。

```sql
SELECT COUNT(*) FROM im_message_outbox WHERE payload IS NULL OR packed_payload IS NOT NULL;
```

移除压缩列前须先还原所有快照。

```sql
ALTER TABLE im_message_outbox
    DROP CHECK ck_outbox_payload,
    MODIFY COLUMN payload JSON NOT NULL COMMENT '原推送对象快照，包含接收人和终端策略，不保存动态网关编号',
    DROP COLUMN packed_payload;
```

回退领取索引时必须同步切回使用原领取条件的后端（`1f97f6f5`），再恢复服务：

```sql
ALTER TABLE im_message_outbox
    DROP INDEX idx_outbox_due,
    DROP COLUMN claimable,
    ADD INDEX idx_outbox_due (status, next_retry_time, id);
```

结构变更分步提交，不能依赖事务整体回滚。回退不删除消息、请求或事件表，也不改变代理队列。
