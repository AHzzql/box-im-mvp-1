# feature/mvp-1 开发状态与本机运行

基线：`course-im` 的 `4bb4c0ff5cd2d13077c9178bb1d285ebb2c9c16d`，独立 Git 工作树。没有合并旧 `feature/mvp` 的业务代码。原版 18082、旧开发版 18083 不参与构建、初始化或回归。本分支使用 18084。README.md 是上游说明，不是本分支的服务地址。

## 本机启动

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
| 发送及顺序 | 保留两端的请求队列、原版会话锁、Redis 发号、私群分表、原推送链路和送达监听 | 原始调用块对照、组件排队方法与双端收发；未更换协议或承诺全局有序 |
| 本地持久化 | 保留原版浏览器 IndexedDB、原生 SQLite、通讯录版本和消息增量游标 | 关闭页面后重新进入，两个客户端均从正版本、正消息游标恢复；原生驱动桥接测试验证 1,002 条私聊、分批写入、重复落库合并、分页与私群隔离 |
| 离线恢复 | 保留补拉上限、末条补偿、缺页查询、实时缓冲与合并 | 私聊、群聊各追加 10,012 条；每类先取最新 10,000 条及低频会话的 1 条末消息；两端打开各自低频会话才取回前一条 |
| 手机实时群消息 | 原版 App.vue 的命令 4 在补拉时误投私聊缓冲区。仅改为原有群缓冲区，保留原合并处理 | 执行两端原组件回调，检查补拉中、非补拉中两种分发路径；非真实网络故障注入 |
| 业务裁剪 | 移除双端音视频通话、信令、专用配置、录音及依赖；发送入口只允许文字、图片、文件。保留旧记录显示、头像及图片文件处理 | 两类发送接口均拒绝语音、视频和通话；头像变更同步至好友及群成员，私群图片文件可按序号查询，下载字节一致 |
| 群成员与权限 | 群主复用原 `saveOrUpdate` 写版本。邀请保留原锁及批量更新，跳过已在群成员；成员列表、在线名单及邀请复用身份检查 | 已在其他群的用户建群后，原版增量 0 条、现版 1 条；重复邀请不变更时间、版本或提示数；非成员访问及非好友私聊被拒绝 |

## 数据库验证

原版九张表保持不变。新增七条外键，约束好友双方、群主、群成员两端、私聊有向好友关系及群消息所属群。原版封禁与解封任务使用发送者 0，不为系统号伪造群成员。群内真人发送仍走原服务端成员校验。成员唯一、私聊及群聊会话内序号唯一。入群时间改为与发送时间一致的毫秒精度，不恢复旧库已舍入的时间，也不保证同一毫秒内的先后关系。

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

新增索引会增加写入与存储成本；不改变原版客户端的重发标识或消息唯一性。此样本中，额外测试的会话加主键、发送者加主键索引未稳定降低主要补拉查询的扫描量，未上线。没有强制指定执行计划、拆分查询、修改游标或缩小补拉范围。

## 复查方式

Node.js 24，完整 Git 历史，已安装 Chrome，Node 可解析 Playwright（本机通过 `NODE_PATH` 指向已安装依赖）。前两项不需要容器。三个数据库脚本仅要求检查库，可与 18084 同时运行，不映射宿主机端口。最后的浏览器双端检查需要释放 18084 等端口，只在独立检查项目中写样本。

```powershell
node tests/core-baseline.mjs
node tests/mobile-sqlite.mjs
docker compose -f compose.yaml -p boxim-mvp-1-check up -d --no-build --wait --wait-timeout 180 mysql
node tests/integrity.mjs --fixtures
node tests/directory-plan.mjs --fixtures
node tests/message-plan.mjs --fixtures
docker compose -f compose.yaml -p boxim-mvp-1-check down

docker compose -p boxim-mvp-1 stop
docker compose -p boxim-mvp-1-check up -d --no-build --wait --wait-timeout 180
node tests/dual.mjs --fixtures --large
docker compose -p boxim-mvp-1-check down
docker compose -p boxim-mvp-1 up -d --no-build --wait --wait-timeout 180
```

`--reference` 用于对照未修正群主版本的原版，不是现版的通过条件。大样本由测试会话批量入库，低频会话通过真实发送链路写入；不可把测试卷作为演示数据卷。

## 尚未调整或验证

- 回执、撤回、删除、置顶、免打扰、群管理等与共享状态相关的业务仍在，未宣称已完成全部裁剪。
- 原版两端手动重发文本会生成新的 `localId`。会话序号唯一不等于同一次业务请求幂等；未更改重试协议、缓存合并、事务推送时机或附件访问模式。原版附件按存储地址读取，未做逐消息下载授权。
- 已构建原生资源并通过 SQLite 驱动桥接检查；没有进行真机安装、弱网或服务故障注入。下一步先核对手动重发、后台恢复和去重的共同约束，再决定是否调整原版重试语义。
