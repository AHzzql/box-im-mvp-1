# 校园即时通信系统 · 本机部署与复查

正式版位于 `box-im-mvp-1`，分支 `feature/mvp-1`。上游基线为相邻工作树 `box-im` 的 `4bb4c0ff`。两套部署共用宿主机数据库端口 13309。正式版的功能、数据模型和验证边界见[系统技术说明](docs/系统技术说明.md)。

## 工作树与正在运行的容器

正式版是 Git 链接工作树，提交历史保存在原版的 `.git` 中。请使用 `git worktree list` 检查两者，不要将其中一个目录当作另一份完整备份。

日常查看或恢复已存在的容器，请在本目录运行：

```powershell
docker compose config --quiet
docker compose ps
# 仅当原容器已停止时执行；不重建容器
docker compose start
```

## 部署

MySQL 8.0 空卷通过 [im-platform.sql](db/im-platform.sql) 一次建立 12 张表、18 个外键及初始词库。已有数据卷直接复用。现有容器若仍绑定旧脚本路径，使用下方 Compose 命令按当前挂载重建容器并复用原卷。发件箱维护见[维护说明](db/maintenance/README.md)。

- 正式项目 `boxim-mvp-1` 的本机 `.env` 沿用原密码和签名配置，将 `COMPOSE_FILE` 设为本工作树下 `compose.yaml`、`compose.override.yaml`、`deploy/compose.rabbit.yaml` 三个绝对路径（Windows 下按此顺序用分号分隔），另设 `BOXIM_SYSTEM_RABBIT=true`。私聊、群聊、系统推送和结果回传均使用 RabbitMQ，虚拟主机 `boxim`，本机端口 15674、管理端口 25674。Redis 仍负责路由、锁、序号、读取进度及缓存。私聊增量上界保持关闭。停止或恢复服务使用同一组文件；不要仅指定基础配置启动。运行独立检查栈仍显式传入下文的三个 `-f` 和独立项目名。
- 备份集 `18084-20261227-163346` 位于 DataBase 根目录的 `.local/backups/`，包括数据库、媒体、原卷、桶策略、镜像和配置。
- 切换后有新写入时不可原地覆盖旧备份。先停写和保存增量，在隔离副本核对新增消息、附件、投递和缓存进度，再确定恢复点。旧入口不能替代新版鉴权，回退也不得重新开放匿名读。详见备份目录的恢复说明。

在本工作树根目录运行。已部署的环境保留 `.env` 及全部数据卷（本机四个）。已有环境跳过下面的环境文件生成步骤。不要在原版目录或 DataBase 根目录直接运行下列命令。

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

## 原版对照与变更

| 检查项 | 保留与变更 | 验证 |
| --- | --- | --- |
| 发送及顺序 | 保留两端的请求队列、原版会话锁、Redis 发号、私群分表、原网关路由、通道写入和送达监听；队列传输可选 | 原始调用块对照、组件排队方法与双端收发；未更换协议或承诺全局有序 |
| 本地持久化 | 保留原版浏览器 IndexedDB、原生 SQLite、通讯录版本和消息增量游标 | 关闭页面后重新进入，两个客户端均从正版本、正消息游标恢复；原生驱动桥接测试验证 1,002 条私聊、分批写入、重复落库合并、分页与私群隔离 |
| 离线恢复 | 保留补拉上限、末条补偿、缺页查询、实时缓冲与合并 | 私聊、群聊各追加 10,012 条；每类先取最新 10,000 条及低频会话的 1 条末消息；两端打开各自低频会话才取回前一条 |
| 手机实时群消息 | 原版 App.vue 的命令 4 在补拉时误投私聊缓冲区。仅改为原有群缓冲区，保留原合并处理 | 执行两端原组件回调，检查补拉中、非补拉中两种分发路径；非真实网络故障注入 |
| 业务裁剪 | 移除双端音视频通话、信令、专用配置、录音及依赖；发送入口只允许文字、图片、文件。保留旧记录显示、头像及图片文件处理 | 两类发送接口均拒绝语音、视频和通话；头像变更同步至好友及群成员，私群图片文件可按序号查询，下载字节一致 |
| 群成员与权限 | 群主复用原 `saveOrUpdate` 写版本。邀请保留原锁及批量更新，跳过已在群成员；成员列表、在线名单及邀请复用身份检查 | 已在其他群的用户建群后，原版增量 0 条、现版 1 条；重复邀请不变更时间、版本或提示数；非成员访问及非好友私聊被拒绝 |

## 复查方式

使用 Node.js 24、完整 Git 历史和 Chrome，Node 可解析 Playwright。检查栈所有写样本脚本都限定 `boxim-mvp-1-check` 和其独立卷。下述命令仅适用于本机检查栈；运行队列统计及事务检查时不要同时发其他消息。

```powershell
node tests/core-baseline.mjs
node tests/read-client.mjs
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
node tests/offline-plan.mjs --fixtures --isolated
mqck run --rm --no-deps -T transaction-check
node tests/system.mjs --fixtures --isolated
Start-Sleep 6
node tests/rabbit.mjs --fixtures --isolated
Start-Sleep 6
node tests/send.mjs --fixtures --isolated
node tests/outbox-lifecycle.mjs --fixtures --isolated
node tests/history.mjs --fixtures --isolated
node tests/read-progress.mjs --fixtures --isolated
node tests/group-version.mjs --fixtures --isolated
node tests/media.mjs --fixtures --isolated
node tests/dual.mjs --fixtures --isolated --large
node tests/media-audit.mjs --fixtures --isolated
mqck down
Remove-Item Env:BOXIM_AMQP_PORT, Env:BOXIM_MANAGEMENT_PORT, Env:BOXIM_SYSTEM_RABBIT
```

以下三项按需独立运行。历史升级演练从 Git 提交 `5d384533` 读取当时的部署清单和脚本。

- [独占故障脚本](tests/recovery.mjs)：`node tests/recovery.mjs --fixtures --isolated --inject`。需检查栈无人使用，队列和发件箱空闲。校验项目、卷、端口、消费者和显式参数后，仅在检查容器内部执行 `stop_app`，等待 9 秒后由容器内退出钩子执行 `start_app`；宿主进程另有启动兜底。若运行被强制中断，先检查 `mqck ps` 和管理接口，必要时仅对检查栈执行 `mqck exec -T rabbitmq rabbitmqctl start_app`，确认消费者恢复、查看事件状态，勿清队列或删卷。

- [群规模脚本](tests/group-scale.mjs)：`node tests/group-scale.mjs --fixtures --isolated`。

- [运行隔离演练](tests/migration-rehearsal.mjs)：`node tests/migration-rehearsal.mjs --disposable`。仅使用本机已有 MySQL 8.0 镜像和容器内存盘。

首次切换或连续运行时，先确认每条启用的主队列恰好有一个消费者、管理统计已刷新，且没有其他写入再逐项运行。切回原系统通道时须先排空，再设置 `$env:BOXIM_SYSTEM_RABBIT='false'`，重新运行 `mqck up` 和 `tests/system.mjs`。`--reference` 用于对照未修正群主版本的原版，不是现版通过条件。大样本由测试会话批量入库；双端用例的低频会话通过真实发送链路写入，冷缓存用例的低频会话仅写入检查库；不可把测试卷作为演示数据卷。原生资源也可用 `docker build -f deploy/Web.Dockerfile --target native-output --output type=local,dest=.local/native .` 单独导出，使用 18084 而非检查端口。

## 尚未调整或验证

- 回执、撤回、删除、置顶、免打扰、群管理等与共享状态相关的业务仍在，未宣称已完成全部裁剪。
- 下载根据同一对象的可见引用授权，不实现一次性地址；未实现跨库与对象存储的原子提交、已下载副本撤销或其他云存储平台适配。
- 已构建原生资源并通过 SQLite 驱动桥接检查；没有进行真机安装或持续弱网测试。短时代理断连与孤立租约的验证结果见[系统技术说明](docs/系统技术说明.md)。
