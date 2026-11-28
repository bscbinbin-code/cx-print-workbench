# C-X 打印控制台 · Agent 接手文档

更新于 2026-11-28。接手后优先完成一单短样件的真机闭环，依次取得 **Connect 目标机读回、用户最终发送、同一任务开印、完工和抓拍** 的证据。Windows 工作台使用 Bambu Studio CLI 按原 3MF 参数切片，经 Bambu Connect 官方窗口发送。局域网监控独立只读，保留打印机现有云连接和 Bambu Handy。 [产品目标](goals.md) · [项目进度](../PROJECT_CONTEXT.md) · [实机验收](field-validation.md)

## 从哪里开始

1. 从 `cx-print-workbench` 仓库根目录进入，先读协作规则和项目进度，运行 `git status --short --branch` 和 `git log -5 --oneline`。本轮接手基线是本地合并提交 `0df70e0`，已包含上游 `05fa4d6` 和 `0400e28` 的历史。记录时该合并提交尚未推送。其他电脑检出后先用 `git log` 核对所用版本，公测 ZIP 对应旧标签 `v0.2.0-beta.1`。 [协作规则](../AGENTS.md)
2. 在用于打印的 Windows 用户桌面上运行 `.\setup-windows.cmd -CheckOnly`。若缺组件，按部署指南准备并启动。遇到此前的 Connect 安装器错误时，在该电脑复查官方安装器并记录报错及退出码。账号登录和设备绑定由使用者在官方客户端完成。 [Windows 部署指南](quickstart.md)
3. 工作台默认地址为 `http://127.0.0.1:4173`。读取 `/api/health` 核对 `mode=live`、`channel=connect`，再读 `/api/dashboard` 检查 `connect.ready=true`。从 `/api/monitor` 确认所选实体机的监控绑定和在线状态。Connect 就绪表示导入入口可用，任务执行以真机回执为准。 [监控配置与接口](lan-monitor.md)

## 当前实现与证据

| 环节 | 已有证据 | 现场待核对 |
| --- | --- | --- |
| 导入与切片 | 512 MiB 单文件上限，上传流式写盘，按需读取 ZIP 元数据。合成 101 MiB 文件的上传、SHA-256 和盘号读回通过，超限声明返回 HTTP 413。此前真实 X2D 工程的盘 1、2 已由 Studio 切出。 | 在目标电脑用实际大工程验证导入和 Studio 切片。 |
| Connect 选机 | 现有 Windows 无障碍助手读取发送窗口，匹配设备名时忽略大小写和多余空格。按 Connect 显示名读回复核，缺失时给出菜单候选。助手通过编译，候选传递和任务状态通过自动化测试。 | 新逻辑需用两台实体机复测。当默认机就是目标机时，确认供料映射保留。当默认机不同，记录切换后供料映射和实际目标。 |
| 供料与发送 | 现场重选设备曾清空供料映射，PLA 任务的外置槽报告 ABS-GF，发送按钮变灰。六条已检查的本机任务停在 `handed_to_connect`。 | 在实际供料匹配时完成映射，由用户在 Connect 最终发送，取得目标机开印证据。 |
| 状态与相机 | 既有回环及替身验证覆盖 TLS、MQTT、JPEG 和同任务关联。本机登记设备曾返回 `unconfigured`。 | 在保留 Handy 时验证真机报文和两类相机新帧，跟踪同一次打印到完工。 |

本轮通过 `npm.cmd run check`、55 项自动化测试及 Connect 助手编译。变更还包括任务准备阶段与计时、现场报告路径脱敏。设备候选取自官方发送窗口，账号会话由 Connect 管理。P1P/P1S 继续分别按目标机预设准备文件，并做精确机型核对。 [详细证据](../PROJECT_CONTEXT.md) · [页面规格](features.md)

## 现场推进顺序

1. **先取得只读设备证据。** 给已经登记的实体机按工作台 ID 配置局域网监控，先用一台正在打印的机器对照 Handy 和工作台。分别验证 A1/P1 的 TLS JPEG 与 X2D/H2D 的 RTSPS 新帧，记录固件、采集时间及首次失败点。 [监控配置](lan-monitor.md)
2. **从正常网页入口验证交接。** 使用已确认空盘、供料匹配的短样件，让 Connect 默认机与工作台选择不同。核对切片源机型、喷嘴、工艺和盘号，再读回 Connect 实际文件、目标机、盘号、实际料槽及按钮状态。同型号设备按具体实体机区分。目标缺失、重名、料槽不匹配或结果无法确认时，停在当前阶段并保留任务和切片。 [实机验收](field-validation.md)
3. **记录发送与同任务回执。** 用户在官方窗口最终发送。确认目标机屏幕显示本次任务，再用唯一文件名或已关联的设备任务 ID 跟踪开印、进度、异常和完工照片。回执不明确时先核对 Connect 和目标机任务记录，避免重复发送。 [同任务关联](architecture.md)
4. **单独验收 P7 和后续集成。** P7 代点发送默认关闭。先验证普通人工发送及供料，再在明确授权的试验中记录发送控件响应与独立开印回执，分别核对失焦、最小化和锁屏。官方强制确认仍由用户完成。QQ、DeepSeek Harness 和外网看板等真机事件及照片验收后再接入。 [P7 实测](connect-ui-validation.md) · [路线验收](route-validation.md)

## 代码入口与交接记录

| 任务 | 文件 |
| --- | --- |
| 工作台请求、导入和模型映射 | [app/server.mjs](../app/server.mjs) · [public/app.js](../public/app.js) |
| 3MF 元数据、切片与产物核对 | [app/zip.mjs](../app/zip.mjs) · [app/three-mf.mjs](../app/three-mf.mjs) · [app/studio-slicer.mjs](../app/studio-slicer.mjs) · [app/compare-settings.mjs](../app/compare-settings.mjs) |
| Connect 交接、选机与任务状态 | [app/send-channel.mjs](../app/send-channel.mjs) · [app/connect-printer.cs](../app/connect-printer.cs) · [app/jobs.mjs](../app/jobs.mjs) |
| 只读遥测、截图与诊断 CLI | [app/lan-transport.mjs](../app/lan-transport.mjs) · [app/lan-monitor.mjs](../app/lan-monitor.mjs) · [app/lan-camera.mjs](../app/lan-camera.mjs) · [scripts/device-monitor.mjs](../scripts/device-monitor.mjs) |

代码改动后运行 `npm.cmd run check` 和 `npm.cmd test`。每轮在项目进度中写明检出版本、测试环境、工作台选择的实体机、下游实际读回、用户操作、设备证据和第一个失败步骤。区分替身、回环、真实 Studio 切片、Connect 交接和实体机开印。设备地址、序列号、访问码和私有模型留在本机。 [项目进度](../PROJECT_CONTEXT.md)
