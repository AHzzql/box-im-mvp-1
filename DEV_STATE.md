# feature/mvp-1 开发状态与本机运行

基线：`course-im` 的 `4bb4c0ff5cd2d13077c9178bb1d285ebb2c9c16d`，独立 Git 工作树。没有合并旧 `feature/mvp` 的业务代码。原版 18082、旧开发版 18083 不参与构建、初始化或回归。本分支原运行实例使用 18084，新版在独立检查栈 [18085](http://127.0.0.1:18085/) 运行。README.md 是上游说明，不是本分支的服务地址。

## 本机启动（仅适用于全新库或已完成 05 至 08 升级的库）

**现场 18084 尚未执行 05 至 08，不要直接重建后端。** 原六服务默认走 Redis。新增 RabbitMQ 使用独立叠加配置，切换条件和独立检查命令见下文。

在本工作树根目录运行。已部署的环境保留 `.env` 和三个数据卷。不要在原版或 18083 目录运行这些命令。

```powershell
.\deploy\New-LocalEnv.ps1
docker compose config --quiet
docker compose up -d --no-build --wait --wait-timeout 180
docker compose ps
```

首次构建或源码变化时，在启动前执行 `docker compose build web im-platform`。后端镜像同时包含业务和推送程序；前端镜像同时包含电脑和手机网页。首次使用须预先备好本机 MinIO 镜像：如本地已有 `minio/minio:RELEASE.2025-10-15T17-29-55Z`，用 `docker tag minio/minio:RELEASE.2025-10-15T17-29-55Z boxim-mvp-1/minio:RELEASE.2025-10-15T17-29-55Z` 另打标签即可，不共享卷。构建需要依赖仓库或本地缓存；客户端运行连接本机。

- [电脑端](http://127.0.0.1:18084/) 和 [手机网页端](http://127.0.0.1:18084/h5/) 共用 Nginx 的 `/api/`、`/im` 与 `/box-im/`，不转发到官方演示站。
- 宿主机映射只绑定 `127.0.0.1`：MySQL 13309（库 `im_platform`），Redis 16381，MinIO 19092 / [控制台 19093](http://127.0.0.1:19093/)，业务服务 18890，WebSocket 18880。映射与 Redis 命名用户配置在 [compose.override.yaml](compose.override.yaml)。本机登录资料在未入库的 `.local/本机账号.md`。新机器空卷不预设演示用户；可从客户端注册。
- 电脑端开发调试：运行 `npm.cmd --prefix im-web ci` 和 `npm.cmd --prefix im-web run dev -- --host 127.0.0.1`。Vite 保留 `/api` 前缀代理到 18084，推送走 `ws://127.0.0.1:18084/im`。已用临时开发端口验证登录、群聊摘要及实际推送连接，生产构建通过。
- 原生资源：Node.js 24 下依次运行 `npm.cmd --prefix im-uniapp ci --legacy-peer-deps --ignore-scripts`、`npm.cmd --prefix im-uniapp run build:app`，产物在 `im-uniapp/dist/build/app`。原生配置指向回环地址；安卓真机调试应将设备 18084 反向转发至电脑 18084。手机网页端与原生端属于同一终端类型。
- [03-integrity.sql](db/03-integrity.sql) 在原版建表和词库脚本之后执行，仅适用于这个分支的新卷。非空卷不会自动运行初始化脚本。未提供针对用户历史库的原地升级或回填；保留旧环境是回退路径。不要把这个脚本反复执行在旧库上。

## 原版对照与变更

| 检查项 | 保留与变更 | 验证 |
| --- | --- | --- |
| 发送及顺序 | 保留两端的请求队列、原版会话锁、Redis 发号、私群分表、原网关路由、通道写入和送达监听；队列传输可选 | 原始调用块对照、组件排队方法与双端收发；未更换协议或承诺全局有序 |
| 本地持久化 | 保留原版浏览器 IndexedDB、原生 SQLite、通讯录版本和消息增量游标 | 关闭页面后重新进入，两个客户端均从正版本、正消息游标恢复；原生驱动桥接测试验证 1,002 条私聊、分批写入、重复落库合并、分页与私群隔离 |
| 离线恢复 | 保留补拉上限、末条补偿、缺页查询、实时缓冲与合并 | 私聊、群聊各追加 10,012 条；每类先取最新 10,000 条及低频会话的 1 条末消息；两端打开各自低频会话才取回前一条 |
| 手机实时群消息 | 原版 App.vue 的命令 4 在补拉时误投私聊缓冲区。仅改为原有群缓冲区，保留原合并处理 | 执行两端原组件回调，检查补拉中、非补拉中两种分发路径；非真实网络故障注入 |
| 业务裁剪 | 移除双端音视频通话、信令、专用配置、录音及依赖；发送入口只允许文字、图片、文件。保留旧记录显示、头像及图片文件处理 | 两类发送接口均拒绝语音、视频和通话；头像变更同步至好友及群成员，私群图片文件可按序号查询，下载字节一致 |
| 群成员与权限 | 群主复用原 `saveOrUpdate` 写版本。邀请保留原锁及批量更新，跳过已在群成员；成员列表、在线名单及邀请复用身份检查 | 已在其他群的用户建群后，原版增量 0 条、现版 1 条；重复邀请不变更时间、版本或提示数；非成员访问及非好友私聊被拒绝 |

## 数据库验证

原版九张业务表保留，另见下方两张技术表。新增七条外键，约束好友双方、群主、群成员两端、私聊有向好友关系及群消息所属群。原版封禁与解封任务使用发送者 0，不为系统号伪造群成员。群内真人发送仍走原服务端成员校验。成员唯一、私聊及群聊会话内序号唯一。入群时间改为与发送时间一致的毫秒精度，不恢复旧库已舍入的时间，也不保证同一毫秒内的先后关系。

在独立 MySQL 8.0.46 上核对过带样本的建表变更前后导出（统一时间尾部零精度后内容一致），随后以全新卷重新初始化并执行回归。外键限制、反向私聊及群内重复序号、重复成员、系统提示、事务回滚均已验证。

[执行计划对照](tests/directory-plan.mjs) 使用两张各 10,000 行的临时表，对原服务三个等值键加版本范围查询执行 `EXPLAIN ANALYZE`。下表是访问节点实际行数，不是线上吞吐量。

| 场景 | 原索引 / 行数 | 联合索引 / 行数 |
| --- | --- | --- |
| 群内成员变化 | idx_group_id / 2,000 | idx_group_version / 5 |
| 用户群列表变化 | idx_user_id / 500 | idx_user_version / 5 |
| 好友变化 | idx_user_friend_id / 1,000 | idx_friend_version / 5 |

### 发送中消息恢复的查询路径

电脑端 `im-web/src/stores/chat.ts`、手机端 `im-uniapp/store/chatStore.js` 的 `reloadSendingMessage` 会从本地页取出发送中消息，按会话与 `localIds` 查询服务端。私聊和群聊均走原版 `loadHistoryMessage`，按会话、时间范围及消息标识过滤，按 `seq_no` 返回。它不同于正常翻页，也不是重新发送。

[04-message-lookup.sql](db/04-message-lookup.sql) 只增加 `(conv_key, local_id)`、`(group_id, local_id)` 两个非唯一索引。新卷在 03 之后执行，本机 18084 已单独执行过一次。既有测试卷不会自动追加。18084 增加索引前后，私群消息表数据导出逐字节一致；用同一批已保存消息分别按本地标识、序号调用两个历史接口，结果一致。

[消息查询对照](tests/message-plan.mjs) 在独立检查库克隆私群两张临时表，各装载 100,000 条合成消息。移除再加入两个候选索引，对比 12 条原版查询的执行计划及完整返回主键序列。每一条的返回内容标识和顺序都一致。

| 查询 | 原访问节点行数 | 新访问节点行数 |
| --- | ---: | ---: |
| 私聊 25,000 条中查回两条发送中消息 | 25,000 | 2 |
| 群聊 25,000 条中查回两条发送中消息 | 25,000 | 2 |
| 按序号取 100 条私聊 / 群聊历史 | 各 100 | 各 100 |
| 按全局游标取最近 10,000 条跨群 / 私聊消息（此样本分布） | 各 80,000 | 各 80,000 |

04 的索引会增加写入与存储成本；索引本身不提供发送幂等。此样本中，额外测试的会话加主键、发送者加主键索引未稳定降低主要补拉查询的扫描量，未上线。没有强制指定执行计划、拆分查询、修改游标或缩小补拉范围。

## 消息历史与离线增量（仅检查栈 18085 已升级）

对照作者的 [08 离线消息](https://www.yuque.com/u1475064/mufu2a/rkwzwtvk90m0df7e)、[10 消息可靠性、顺序与唯一性](https://www.yuque.com/u1475064/mufu2a/gwyuh6g99olp1e4r) 及 `4bb4c0ff`。两端从本地库分别取私聊、群聊的最大消息主键，登录和重连时增量拉取，补拉期间缓冲实时消息，进入会话后按序号补页。原作者保证会话内局部有序，不保证所有会话按提交顺序排列。私聊原注释为一个月，实际与群聊、历史查询共用 60 天常量，本次未改变查询窗口长度或数据清理规则。

- **历史查询**：[私聊](im-platform/src/main/java/com/bx/implatform/service/impl/PrivateMessageServiceImpl.java) 和 [群聊](im-platform/src/main/java/com/bx/implatform/service/impl/GroupMessageServiceImpl.java) 保留本地标识、指定序号、序号区间的优先级，以及原排序、100 条上限、入群和退群时间、删除可见性。序号页在各 10 万条临时样本中都只访问 100 行，未改分页或增加消息表索引。群历史仍读取本人已读位置；与原版离线处理一样，只在遇到本人发出的回执消息时读取一次全群位置。独占检查时，普通页、他人回执页、本人两条回执页的 Redis `HGETALL` 增量分别为 0、0、1，后者两条已读人数均为 1。
- **删除记录**：[06 脚本](db/06-deletion-lookup.sql) 将 `im_message_deletion` 的 `idx_user_id` 替换成 `idx_deletion_chat(user_id,chat_type,chat_id,message_id)`，保留左前缀，索引数量不变，单项变宽。原检查表升级时没有删除记录，下表来自 [同一组 10,000 条临时样本](tests/deletion-plan.mjs) 的 `EXPLAIN ANALYZE`，逐行比较结果相同；不代表实际耗时或生产吞吐。未更改删除业务或增加唯一性规则。

| 删除记录访问路径 | 原访问行数 | 新访问行数 |
| --- | ---: | ---: |
| 私聊 / 群聊单会话历史 | 各 1,000 | 各 10 |
| 离线同步按用户与会话类型 | 1,000 | 500 |
| 判断两条消息是否已删除 | 1,000 | 2 |

- **大批量离线**：保留各自最近 10,000 条和 Redis 批读低频会话末条。主查询满页且有未覆盖会话时，若该会话缓存缺失或超过本轮主查询最大主键，[补偿查询](im-platform/src/main/java/com/bx/implatform/service/impl/OfflineMessageHeads.java) 每批最多 256 个会话，在同一时间窗及 `(有效下界, 本轮主查询最大主键]` 内按会话取 `MAX(id)`，再按会话和主键读取正文。复用原有身份与删除过滤，不把历史快照回填 Redis。命中的正常缓存不增加聚合查询。群聊仍用时间索引和 30 分钟缓存缩小主键范围，取严格早于下界的最后一条作为界外记录，主查询再按实际发送时间（含下界）过滤。
- **边界**：限制的是本轮末条补偿，不是全局快照。未改变两端游标、实时推送、发送队列、会话锁、发号、发件箱、媒体处理或消息协议。未处理缓存值合法但早于真实末条的情形；原版时间窗映射仍依赖发送时间与主键顺序大致一致。不同会话的事务可能先分配较小主键、后提交，本轮未验证或解决这种跨会话提交顺序问题。原三类群补拉样本加时间过滤后结果和访问行数不变，跨群和私聊样本仍各访问 80,000 行。
- **验证**：[历史和冷缓存](tests/history.mjs) 在新会话中导入没有末条缓存的消息，未清空 Redis；单条删除、清空后新消息、对方可见性、群成员过滤、增量下界及末尾空页通过。[热缓存双端回归](tests/dual.mjs) 使用原发送链路。冷热两组均返回每类 10,000 + 1 条，电脑和手机网页均在进入低频会话后再取前条。真实事务检查 24 项通过，包括 [缓存领先、下一轮取回、时间边界](im-platform/src/test/java/com/bx/implatform/service/impl/OfflineMessageHeadsProbe.java)。两端原版对照、原生存储驱动、约束、并发幂等、私群与系统消息队列回归通过。未做真机或服务故障注入。
- **迁移 / 回退**：只对 18085 的既有检查卷单独执行了 06，部署前后核对结构和数量。非空库先停写、备份、确认旧索引存在且新索引不存在，再单次执行 06，核对表内容及索引顺序。回退 06 仅需 `ALTER TABLE im_message_deletion DROP INDEX idx_deletion_chat, ADD INDEX idx_user_id(user_id);`。查询逻辑可单独退回本阶段之前的后端；不要删除 05 的请求和投递表。

## 发送事务与可恢复投递（从 9e5ae3a2 分阶段实施）

- [05-message-delivery.sql](db/05-message-delivery.sql) 增加 `im_send_request` 与 `im_message_outbox`，共 11 表、12 外键。仅对启用后新提交的请求去重。旧消息没有过滤前原文，不猜测摘要、不回放旧库。**非空库先停写、备份并核对两张表不存在，再执行一次 05，核对表及外键后才能启用新后端**。当前 18084 环境尚未升级，请勿直接将新镜像连到旧库。
- 同一发送者和 `localId` 在私群间唯一。先鉴权，按目标、类型、原文或附件、群提醒及回执计算摘要。在唯一索引处占位并当前读；同请求返回原记录的当前状态，冲突返回业务码 409；绑定前不得提交。两端手动重发文本沿用原标识和本地记录，仍走原请求队列。附件接口同样幂等，不新增文件重传交互。
- 保留原分表、会话锁、Redis 自增及原库回查；消息保存锁延迟至外层事务完成再释放。Redis 序号在数据库回滚时可能有间隔。双向好友、建群、邀请、撤回、群提示同事务写入推送快照。通讯录状态通知提交后调用原客户端，不当作持久聊天。末条缓存提交后更新，非持久通知与缓存不等同于可靠队列。
- 提交后唤醒独立投递任务，定时扫描补漏，`SKIP LOCKED` 短事务只领取会话队首。60 秒租约，尝试编号防止陈旧回写；失败后 1/5/15/30/60 秒退避；仍失败或多次租约过期则 `DEAD` 阻塞本会话，需核查原因、下游是否接收后再有条件重投。其他会话可继续。在 `8e83ab8d` 后，`PUBLISHED` 表示至少有在线批次且已成功交给相应通道（包括本人其他终端），`OFFLINE` 表示没有可发批次，两者均不等于对方送达。禁止删除未完成事件或在新旧版本同时写入。
- 只在 `boxim-mvp-1-check` 独立卷和 18085 检查。原 Redis 通道实测：私群各 12 次相同请求并发各 1 条消息、1 个事件；跨入口同键一胜一拒，双方各会话 16 条并发按主键与序号同序。三表显式回滚、撤回不回退、两个真实浏览器页面、图片文件、私群各 10,012 条离线样本通过。68 条发件箱样本的领取查询执行计划使用 idx_outbox_due、idx_outbox_head，仍有排序，不代表大队列性能。未做服务故障注入。

## 发件箱领取与幂等记录生命周期（07、08，仅检查栈已升级）

对照原作者的 [消息可靠性、顺序性和唯一性](https://www.yuque.com/u1475064/mufu2a/gwyuh6g99olp1e4r)、[离线消息](https://www.yuque.com/u1475064/mufu2a/rkwzwtvk90m0df7e) 和 `4bb4c0ff`：原版在业务服务保存消息后调用推送，双端缓冲、补拉和本地去重，原九表没有发件箱和请求表。本轮用 `1f97f6f5` 对照本分支新增的两张技术表，不把它们归为上游设计。服务运行代码只改了 [OutboxStore.claim](im-platform/src/main/java/com/bx/implatform/delivery/OutboxStore.java) 的候选筛选，不改消息写入、同会话前序判断、租约、推送和回执协议。

- [07](db/07-outbox-due.sql)：`pending` 用于判断前序是否完成，包含在途和隔离事件；新虚拟列 `claimable` 只将 `READY`、`RETRY` 映射到 1，仍要检查到期时间。用 `(claimable,next_retry_time,id)` 替换原状态在前的投递索引，不增加索引数量。一次有序范围读取可跨两个状态取队首，保持 `NOT EXISTS` 和 `FOR UPDATE SKIP LOCKED`。不以 `pending=1` 直接替代领取条件。
- [执行计划与双连接](tests/outbox-plan.mjs)：在独立检查库的 40,000 行副本中，38,000 行完成、2,000 行为不同会话的到期队首。首个候选可领取时，外层候选索引实际访问 2,000 → 1 行，消除额外排序。2,000 个主键返回顺序一致。前序隔离、在途、退避时后继仍等待，两连接跳过被锁定队首并在回滚后重新领取。该结果不表示任意积压分布只读一行，前面有阻塞会话时还要继续扫描。
- [08](db/08-outbox-payload.sql)：原位增加可选的压缩快照和数据完整性约束。只有 `PUBLISHED`、`OFFLINE` 可以在压缩后把原始快照置空；两者都不代表接收者已读。未调整文件和聊天记录。**压缩不是定时任务，也不删除事件**。维护时须指定主键范围和终态时间界限，已压缩行直接查询 `payload` 为空；查阅与还原见 [维护手册](db/maintenance/README.md)。
- 幂等表按发送者和本地标识的联合主键已单行定位（40,000 条样本）。不增加索引、不设过期时间。绑定随消息保留；删除幂等键会让旧重试重新产生消息。新增 [分页核对](db/maintenance/audit-requests.sql)，只读识别未绑定、消息不符、缺事件和事件不符，不重新计算过滤前摘要。
- [生命周期回归](tests/outbox-lifecycle.mjs)：200 条现有检查快照的临时副本从 83,905 字节降至 54,456 字节，还原后逐条核对内容、时间。仅计快照数据，不是表空间或整库体积。真实私聊和群聊各一条新样本在压缩后重试均返回原消息，异内容被拒绝，未新投递；测试结束还原。检查库分批核对了 660 条请求，无遗漏或异常关联。真实事务 24 项、约束、原版对照、双端持久化与大批离线、私群和系统消息投递回归通过。
- **升级与回退**：18085 停写排空并备份后执行 07、08，两步分别核对 571 条请求和 677 条事件的全部原字段未变。隔离空库按 Compose 挂载的 01–08 初始化为 11 表、12 个外键；带样本验证压缩、还原、退 08、退 07、重升 07 和 08。回退前须停写、逐批还原并核对压缩列为空，移除 07 时切回旧领取代码，见 [步骤](db/maintenance/README.md)。18084 未升级。

## RabbitMQ 私群推送与结果回传

**部署边界**：`ae001e75` 引入发送事务，`96cdcde5` 增加真实事务检查，`8e83ab8d` 接通私群推送与回传。18084 实例仍运行改动前的程序和原数据库。下方检查使用独立项目、镜像、网络及四个数据卷，不导入任何存量账号、文件或消息。

### 真实链路

1. 业务端接收原有发送请求。数据库提交后才唤醒发件箱；后台在单实例最多并行处理两个会话。同一会话有更早的待投递、重试、已领取或隔离事件时，后续事件不可越过它。队首规则不要求序号无空洞。
2. 沿用原 `IMClient → IMSender` 的批量在线路由、按网关聚合、自己其他终端同步和离线回调。原网关的临时编号由 Redis 自增，注册到稳定槽 `gw01`，15 秒续期、2 分钟失效。查不到网关槽视为投递失败，不冒充离线。只验证了单网关；多网关需要各自独立槽及重路由验证。
3. [通道选择](im-common/src/main/java/com/bx/imcommon/mq/ChatRoutes.java) 使每一类推送和结果成对切换。开启时停用对应 Redis 列表拉取任务，不双发或自动降级。Redis 仍承担在线路由、心跳、原分布式会话锁、序号、增量版本、缓存和已读位置。系统消息可单独切换（见下文）；上下线、强制下线、封禁与解封任务使用原列表。好友、群变化等非持久通知不享有聊天发件箱重试保障。
4. [发布](im-common/src/main/java/com/bx/imcommon/mq/RabbitTransport.java) 使用持久消息、独立尝试标识和关联发布确认，必须收到肯定确认且没有不可路由退回。推送批关联原事件与逻辑槽。8 秒确认超时视为结果不确定，重试可能重投。成功只代表代理接受，不代表终端已收到。参考 [Spring 发布确认与退回](https://docs.spring.io/spring-amqp/reference/amqp/template.html)。
5. [拓扑](im-common/src/main/java/com/bx/imcommon/mq/RabbitTopology.java)：`im.push.exchange`、`im.result.exchange`、`im.dead.exchange`。四条主队列 `im.push.private.gw01`、`im.push.group.gw01`、`im.result.private.im-platform`、`im.result.group.im-platform` 各配一条 `.dead` 隔离队列，均为持久仲裁队列。单节点没有机器故障冗余。主队列单活、预取 1、手动确认。消费处理异常有界退避，超过限制转入隔离；隔离转发采用 `at-least-once` 与 `reject-publish`，参考 [RabbitMQ 仲裁队列](https://www.rabbitmq.com/docs/quorum-queues)。
6. 推送端沿用原 Netty 写入及异步结果汇总。消费者线程等通道完成并在需要时等结果发布确认，不在 Netty 事件线程等待消息代理。结果端复用原批处理任务及监听器。只有真实接收方成功结果才能把待送达推进为已送达；未找到连接、写入失败均不伪造成功，继续依赖原离线恢复。双方都不能把代理确认等同于用户已读。
7. 两端收到正文、提示或撤回时，按会话串行检查原本地库，匹配已有本地标识、服务端主键和会话则不再重复触发未读、提醒或摘要。原本地库仍以雪花标识为主键，不改变协议或数据库主键格式；不同账号刻意伪造相同本地标识的客户端碰撞不在本次保证内。发送接口按用户隔离。未改跨会话增量游标，不宣称全局有序或端到端恰好一次。

### 本机启动与切换条件

- RabbitMQ 4.4.2 管理版：[叠加配置](deploy/compose.rabbit.yaml)。本机消息端口 15674，管理端口 25674，虚拟主机 `boxim`，本地账号 `admin`，口令取 `BOXIM_MQ_PASSWORD`（本机未设置时为 `123456`）。仅绑定回环地址。检查环境另用 15675、25675。已存在的 15673 属于其他项目，不使用。
- 全新空卷会运行 01 至 08。旧卷**不会**自动执行 05 至 08；先确认项目、备份数据库及记录旧镜像、停写并排空两侧队列、核对 03/04 已生效及 05 尚未执行，再单独导入 [05](db/05-message-delivery.sql)。比较原九表的数量及内容、确认新表初始为空、12 条外键和原媒体都正常。确认 05 完成后，按上文的索引迁移步骤执行尚未应用的 [06](db/06-deletion-lookup.sql)。继续核对并顺序执行未应用的 [07](db/07-outbox-due.sql)、[08](db/08-outbox-payload.sql)，核对原记录、索引与约束后再启动新后端。维护脚本不在初始化目录中。不得删除原卷强制初始化。下面是新环境或已完成迁移的命令，不是自动升级脚本。
- 正常切换前停止外部发送并等待发件箱无 `pending=1`，检查待切换的 Redis 消息及结果列表没有积压、RabbitMQ 无就绪或未确认消息且隔离队列为空。按类别停旧启新，业务端与推送端使用同一组开关。恢复发送前确认两端、网关和各队列消费者都正常。原网关会随业务或推送容器替换而重启，避免沿用旧容器地址。

```powershell
function mq { docker compose -p boxim-mvp-1 -f compose.yaml -f compose.override.yaml -f deploy/compose.rabbit.yaml @args }
mq config --quiet
mq build web im-platform
mq up -d --no-build --wait --wait-timeout 180
mq ps
```

- 原通道无需启用 RabbitMQ 叠加文件。使用叠加时，`BOXIM_PRIVATE_RABBIT`、`BOXIM_GROUP_RABBIT` 默认均为 `true`。只开私聊：启动前设 `$env:BOXIM_GROUP_RABBIT='false'`；回退到全部 Redis 通道：确认已排空后将两项与 `BOXIM_SYSTEM_RABBIT` 均置 `false` 再执行同一组启动命令，保留数据库幂等与发件箱。若代理本身不可用且有在途消息，不直接换通道，先核对原事件、未确认投递及接收状态。回退不等于恢复旧版写程序。
- 处理 `DEAD` 或 `.dead` 前按事件、目标、序号和已落库结果核对是否部分成功。数据库发件箱与代理隔离是两种不同的失败位置，不能一起批量重发。尚未提供自动清除或自动重放。当前未改变原文件生命周期。

### 已执行的独立检查

| 场景 | 观察结果 |
| --- | --- |
| 实际服务回滚 | [事务探针](im-platform/src/test/java/com/bx/implatform/delivery/TransactionProbe.java) 在 Spring 事务内调用真实私群发送服务，首连接看到 6 条关联记录，独立连接为 0；回滚后全部为 0，末条缓存未发布，两把原会话锁均释放 |
| 回调与租约 | 本人其他终端不能代替接收人；重复成功、迟到成功不覆盖已读及撤回。旧尝试更新 0 行、租约到期重新领取、不同会话独立领取、同会话队首阻塞、退避与间断序号通过 |
| 原通道、私聊单切、私群双切、回退、再次双切 | 电脑和手机网页均完成收发和刷新。回退期间四条 RabbitMQ 主队列消费者均为 0，发布及确认计数未增加；双切后每条均 1 位消费者 |
| [队列联调](tests/rabbit.mjs) | 实际两路 WebSocket 接收，私群各 12 次请求含 2 次重复，各 10 条有序消息；私聊只到目标、群聊两人都收到。四条队列每条新增 10 次发布与 10 次确认，无积压及隔离消息 |
| 消息同步与资源 | 启用新通道后再次通过私群各 10,012 条离线样本、低频会话补页、图片文件、头像、权限和双端增量恢复。原生资源已重新构建，SQLite 桥接测试通过，未在真机安装 |

未主动停止消息代理、破坏网络、制造机器故障或模拟客户端宕机。未验证多节点故障切换、大规模积压吞吐、实际死信重放或现场存量库迁移。保留原增量同步和缓存策略不等于已消除所有边界风险。

## 剩余 Redis 列表与系统消息通道

对照 `4bb4c0ff` 和本分支，原作者的[登录与鉴权](https://www.yuque.com/u1475064/mufu2a/uz5z4vguai603gr6)、[在线路由与消息发送](https://www.yuque.com/u1475064/mufu2a/zxxpgk1qr1hauxl8)描述的是按连接所在网关推送、上线下线通知业务层。保留路由、会话锁、发号和客户端同步。此次没有新表、数据迁移、公告入口或新的终端协议。

| Redis 列表（不含已迁移的私聊、群聊） | 调用链和决策 |
| --- | --- |
| `im:message:system:<serverId>`、`im:result:system:<serviceName>` | `IMClient.sendSystemMessage → IMSender → SystemMessageProcessor → SystemMessageResultResultTask → SystemMessageListener`。源、目的和回调都在仓库，复用私群通道的持久化、发布确认、不可路由退回、单活、手动确认和隔离。按开关成对切换，不双发。 |
| `im:user:event` | 登录和断连 → `UserEventTask` → `UserEventListener` → `FriendServiceImpl.sendOnlineStatus`。当前状态以 Redis 在线路由为准；广播给好友的后半段已走私聊通道。保留原批量状态通知。 |
| `im:user:force_logout:<serverId>` | 跨网关登录或封禁 → `PullForceLogoutTask` → `ForceLogoutProcessor`。命令没有旧连接的唯一标识，迟到重投可能作用到新连接。保留原网关定向列表；同网关互斥登录原本就直接写旧连接。 |
| `im:queue:user:banned`、`im:queue:group:banned`、`im:queue:group:unban` | 三个管理消费者没有仓库内配套生产端，参数只有目标和可选原因，不能把目标编号当操作编号去重。重投可能延长拒绝访问标记或重复写群提示。保留入口；已有群提示仍在原事务中保存消息与发件箱。 |

### 业务边界和确认顺序

- 开源版提供系统消息发送方法，但没有调用它的公告业务。两端 `handleSystemMessage` 是占位处理，不能把连接收到 `cmd=5` 当成展示了公告。上游模型注释写空列表广播，实际按显式收件人查路由，不枚举所有在线用户。本次只校正注释。群内系统提示仍是群消息。
- [叠加配置](deploy/compose.rabbit.yaml) 中 `BOXIM_SYSTEM_RABBIT` 默认 `false`，只在所有系统发送端、网关和回调端一致时启用。启用后用 `im.push.system.gw01` 和 `im.result.system.im-platform` 以及各自的 `.dead` 队列。生产者等待代理确认；网关先等实际通道写入完成，要求回调时还须等结果发布确认；结果端在原监听器处理后才确认。重投已写入的终端只补回传，不能把代理确认理解成已读。
- [临时去重记录](im-common/src/main/java/com/bx/imcommon/mq/SystemReceipts.java)：调用方跨请求重试须复用 `IMSystemMessage.eventId`，省略则每次调用为新事件。在线批次按来源与标识绑定正文和是否回调；异内容拒绝，允许接收集合有交集。按用户、终端分别记通道成功与结果回调，回调另分结果码。批量读、流水写，24 小时后过期，不向终端透传投递标识。
- 这些标记不替代聊天表的唯一约束。开源系统通知没有持久消息或事务发件箱，发送者需处理发布失败或确认超时；离线走原回调，不补发公告。缓存失效、跨网关同时处理、写入成功到记标记之间的崩溃仍可能重复。原 Redis 通道不新增代理或跨调用去重保证。
- [Redis 轮询](im-common/src/main/java/com/bx/imcommon/mq/RedisMQPullTask.java) 收到应用关闭事件后不再领取新批次，也不重排轮询；已领取批次按原代码执行，不中断共享线程池。没有将 Redis 的弹出消费改成确认队列，切换前仍须停止发送、排空并核对在途工作。检查栈单独启用控制台日志，避免上游 `local` 配置缺少输出而看不到回调或关闭异常。

### 检查结果（仅 18085）

- [系统通道联调](tests/system.mjs) 用 [测试发送端](im-platform/src/test/java/com/bx/implatform/delivery/SystemPushProbe.java) 调用原发送入口，不增加线上测试接口。检验系统推送的两种模式：关闭时系统两条代理队列没有消费者、发布和确认计数不增加；开启时每条代理队列单活，单轮各发布、确认 6 次，无隔离。覆盖仅系统启用、仅私群启用及三类同时启用。仅系统启用时，私群四条代理队列消费者均为 0，双端仍能经原通道收发、恢复。
- 两名在线用户的三条真实连接合计 6 帧，原业务监听器记录 4 条成功结果；另 2 帧明确无需回调。验证一个用户多终端、重叠接收集合、重复发送、同标识异正文被拒、未传标识的兼容发送、离线回调和去重记录到期时间。验证好友上线、下线、重连和同网关同终端互斥登录；未对外部管理命令或跨网关强制下线做实测。
- 事务检查曾在断言完成后观察到已排期轮询访问关闭的 Redisson 连接。修复后加入有效租约保护检查，23 项断言全部通过，程序正常退出，未再出现关闭异常。继续保留原有弹出消费的限制，未验证进程在批次中途被强制结束时的恢复。
- [电脑登录页](im-web/src/views/LoginView.vue) 仅移除备案占位组件。实际浏览器检查登录页没有备案文字、图标和外链，注册入口和注册页未变。18084 的既有容器、数据库和媒体卷未升级。

### 私群投递：修正已确认的消息被再次发送

- 联调时，群聊中同一序号出现两帧。检查库仅有一条消息、一个发件箱事件（编号 450，尝试 2 次），代理重投为 0。InnoDB 死锁记录显示：到期回收先锁住 `idx_outbox_due` 再等主键；已发布回写先锁主键再等该索引。回写被回滚后，旧逻辑把数据库异常误判成发送异常，安排了第二次发送。保留这条旧测试记录供核对。
- [到期回收](im-platform/src/main/java/com/bx/implatform/delivery/OutboxStore.java) 先普通读最多 100 个到期候选，不再执行范围写入。按主键更新时同时校验原尝试标识、状态及到期时间。检查库 `EXPLAIN`：候选查询走 `idx_outbox_lease`，更新走 `PRIMARY`。不新增索引。
- [投递任务](im-platform/src/main/java/com/bx/implatform/delivery/OutboxRelay.java) 将网络发送与状态写回分开。仅发送失败才安排消息重投；数据库临时异常只重试原尝试的条件更新，含首次共最多 3 次，间隔 40 毫秒。若仍无法确认写回，不主动改成重发，保留原租约回收机制。租约到期后仍可能重投，继续保留接收方去重。
- 修复后 [私群联调](tests/rabbit.mjs) 连续 3 轮共 72 次请求，落库私聊与群聊各 30 条，两个接收端严格比对原始消息顺序和数量通过。此后本轮新增 138 条发件箱记录（编号大于 452），全部只领取 1 次，无待处理或隔离。双端私群各 10,012 条离线样本、权限、头像、图片、文件和刷新恢复再次通过。未人为制造死锁、断网或停止代理。

## 复查方式

使用 Node.js 24、完整 Git 历史和 Chrome，Node 可解析 Playwright。检查栈所有写样本脚本都限定 `boxim-mvp-1-check` 和其独立卷。下述命令仅适用于本机检查栈；运行队列统计及事务检查时不要同时发其他消息。

```powershell
node tests/core-baseline.mjs
node tests/mobile-sqlite.mjs
$env:BOXIM_AMQP_PORT='15675'
$env:BOXIM_MANAGEMENT_PORT='25675'
$env:BOXIM_SYSTEM_RABBIT='true'
function mqck { docker compose -f compose.yaml -f deploy/compose.check.yaml -f deploy/compose.rabbit.yaml -p boxim-mvp-1-check @args }
mqck config --quiet
mqck build web im-platform transaction-check
mqck up -d --no-build --wait --wait-timeout 180
node tests/integrity.mjs --fixtures
node tests/directory-plan.mjs --fixtures
node tests/message-plan.mjs --fixtures
node tests/deletion-plan.mjs --fixtures
node tests/outbox-plan.mjs --fixtures
mqck run --rm --no-deps -T transaction-check
node tests/system.mjs --fixtures --isolated
Start-Sleep 6
node tests/rabbit.mjs --fixtures --isolated
Start-Sleep 6
node tests/send.mjs --fixtures --isolated
node tests/outbox-lifecycle.mjs --fixtures --isolated
node tests/history.mjs --fixtures --isolated
node tests/dual.mjs --fixtures --isolated --large
mqck down
Remove-Item Env:BOXIM_AMQP_PORT, Env:BOXIM_MANAGEMENT_PORT, Env:BOXIM_SYSTEM_RABBIT
```

首次切换或连续运行时，先确认每条启用的主队列恰好有一个消费者、管理统计已刷新，且没有其他写入再逐项运行。切回原系统通道时须先排空，再设置 `$env:BOXIM_SYSTEM_RABBIT='false'`，重新运行 `mqck up` 和 `tests/system.mjs`。`--reference` 用于对照未修正群主版本的原版，不是现版通过条件。大样本由测试会话批量入库；双端用例的低频会话通过真实发送链路写入，冷缓存用例的低频会话仅写入检查库；不可把测试卷作为演示数据卷。原生资源也可用 `docker build -f deploy/Web.Dockerfile --target native-output --output type=local,dest=.local/native .` 单独导出，使用 18084 而非检查端口。

## 尚未调整或验证

- 回执、撤回、删除、置顶、免打扰、群管理等与共享状态相关的业务仍在，未宣称已完成全部裁剪。
- 原版附件按存储地址读取，未做逐消息下载授权。
- 已构建原生资源并通过 SQLite 驱动桥接检查；没有进行真机安装、弱网或服务故障注入。
