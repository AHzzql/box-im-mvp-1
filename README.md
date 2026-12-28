# 校园即时通信系统

电脑端与手机网页端共用业务服务和消息推送服务。默认入口为 [电脑端](http://127.0.0.1:18084/) 和 [手机网页端](http://127.0.0.1:18084/h5/)。

## 开发与部署

- [本机部署与复查](DEV_STATE.md)说明环境配置、启动、重建及数据恢复。请在本目录运行正式版的 Docker Compose 命令。
- [系统技术说明](docs/系统技术说明.md)列出功能边界、消息链路、数据模型和源码位置。
- [电脑端开发说明](im-web/README.md)列出本地开发、打包与格式检查命令。
- [建表与初始数据](db/im-platform.sql)仅用于新库初始化。已有数据卷不会自动升级，日常维护见[数据库维护说明](db/maintenance/README.md)。

## 来源与许可

基于 [bluexsx/box-im](https://github.com/bluexsx/box-im/tree/4bb4c0ff5cd2d13077c9178bb1d285ebb2c9c16d) 开发。保留[原作者许可与版权声明](LICENSE)。[上游技术文档](https://www.yuque.com/u1475064/mufu2a)及原版截图供对照，正式版支持范围见系统技术说明。
