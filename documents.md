# 打印机接口与实机交接

本文整理自 2026-11-26 导出的 `打印机情况.md`，其中网络结论以第 7 轮按设备地址复测的记录为准。导出文件只收录了对话正文，以下是该次排查报告的结果。设备当前状态、固件和本项目的端到端表现由现场复测确认。项目目标、安装和运行步骤见 [documentation.md](documentation.md)。

## 设备与局域网记录

| 机型 | 当时的观测 | 在 Windows Demo 中的用途 |
| --- | --- | --- |
| H2D | MQTT 认证并读到打印中状态、任务名、进度和剩余时间。 | 主力目标。先验证 QQ 查询，设备空闲且现场确认后，可作为首个试打候选。 |
| X2D | MQTT 认证并读到设备的失败状态和任务名。 | 主力目标。用现有 Windows MCP 验证状态查询，打印启动单独记录平台兼容性。 |
| A1 mini | 两台都出现在局域网状态清单中，当时显示任务完成。 | H2D 暂不可试打时，可选一台空闲设备验证 Demo 的完整流程。 |
| 其他设备含 A1、X1 | 最终共识别 8 台，其中另外 4 台列为 A1 或 X1。设备清单和精确型号由现场人员确认。 | 后续多机扩展的背景，首版只配置一台。 |

- 首轮短超时扫描漏掉了 H2D 和 X2D。用户提供实际地址后，延长等待时间定向复测，两台设备均报告 `8883`、`990`、`6000` 端口可达。复测时云端仍在线，同时读到了本地状态。已知目标优先用设备屏幕上的当前地址和型号核对，扫描结果和单个端口仅作为排查线索。
- 附件中的内网地址、序列号、访问码、任务文件名和私人目录保留在现场。`PRINTER_HOST`、`BAMBU_MODEL`、`BAMBU_SERIAL`、`BAMBU_TOKEN` 按 [本地查询说明](docs/development.md#本地读取打印机状态) 在朋友电脑上配置。交接只记录机型、固件、网络模式、组件版本和脱敏结果。

## 各接口的证据和限制

| 接口 | 现有证据 | 接手时如何判断 |
| --- | --- | --- |
| MQTT 状态 `8883` | 原记录报告 H2D、X2D 已成功认证并读取状态。状态以增量推送为主，涉及 `gcode_state`、`subtask_name`、`mc_percent`、`mc_remaining_time`、层数和温度。 | Demo 复用上游 `counterpart_print_progress`。以设备屏幕和 QQ 返回的真实状态一致为通过，记录报文时间和任务名的脱敏版本。 |
| FTPS 文件 `990` | 原记录报告端口可达。文件上传、回查和设备端写入授权仍待验证。 | 现场授权后按所选机型验证上传。若单独测试上传，以设备端文件回查或上游可核实的上传结果为证据。 |
| 启动打印 | 原记录提出了 FTPS 上传与 MQTT 下发方案，未给出已完成的试打结果。 | 用已切片的样件由现场人员确认启动。设备显示同一任务并实际开始第一层后，才记录启动通过。 |
| 摄像头 `6000` / `322` | 原记录报告 `6000` 可达，缺少成功取帧记录。固定的 `bambu-printer-mcp@1.1.103` 对 A1 mini 使用 TCP `6000`，对 H2D、X2D 使用 RTSPS `322`，后者需要 `ffmpeg`。 | 端口可达仅用于定位连接问题。截图功能留待后续按机型和已安装的 MCP 版本验证。 [Bambu MCP 摄像头说明](https://github.com/DMontgomery40/bambu-printer-mcp#camera_snapshot) |

**X2D 的 Windows 限制。** 仓库固定的 `bambu-printer-mcp@1.1.103` 在其包内 README 中说明，Windows 支持 X2D 状态读取和切片，X2D 的原生打印要求 macOS 或 x86-64 Linux 与对应 helper。本次 Windows Demo 的完整试打优先用 H2D，必要时用 A1 mini。 [Bambu MCP 的 X2D 支持说明](https://github.com/DMontgomery40/bambu-printer-mcp#x2d-native-transport-macos)

**模式和授权。** 按设备当前模式先复测读取。上传或启动被拒绝时，记录固件、网络模式和原始错误码，再根据对应机型的指引判断 LAN Only 或 Developer Mode 是否适用。网络设置变更由现场设备所有者确认。 [Bambu MCP 的 LAN 设置](https://github.com/DMontgomery40/bambu-printer-mcp/blob/main/docs/SETUP.md#enabling-developer-mode-for-direct-lan) · [拓竹第三方集成说明](https://blog.bambulab.com/updates-and-third-party-integration-with-bambu-connect/)

## Bambu Studio 和后续需求

- 现场选择 Bambu Studio，以复用已经保存的打印参数。原记录使用 Windows 上的 `02.08.02.61`，测试中 `--help` 无输出，`--slice` 退出码为 `-2`，另有调用报 `0xC0000409`。官方仍提供 CLI 参数文档，这些 2026-11-26 的结果只覆盖当时测试的本机安装和入口。Demo 用 Bambu Studio 界面为对应设备预先切好一个单色 `.gcode.3mf`。 [Bambu Studio 官方 CLI 文档](https://github.com/bambulab/BambuStudio/wiki/Command-Line-Usage)
- 同一份记录显示，OrcaSlicer 当时可以启动 CLI，现场版本缺少主力机型的设备配置，也没有用户保存好的工艺参数。项目按现场选择保留 Bambu Studio。
- 原记录能读取 Bambu Studio 的 UI Automation 控件树，但现场 Agent 环境中的鼠标键盘注入和窗口消息测试未能完成有效点击。后续如需自动切片，再单独验证 Bambu Studio 的可用入口和是否占用前台。
- 后续需求包括后台低占用、文件到机型的路由和轮换、完成通知及摄像头截图。现场希望尽量保留主屏，电脑可持续运行。这些需求在单机 Demo 验证之后再排期。

## 下一位 Agent 的接手顺序

1. 阅读 [AGENTS.md](AGENTS.md) 和[开发手册](docs/development.md)。本地已通过 `npm.cmd run check` 和 `npm.cmd run verify`，它们验证脚本和实际 MCP 的无硬件流程。朋友侧的 QQ 绑定、实机查询和打印仍待验收。
2. 从当前预览版开始，先选一台设备并记录型号、固件、网络模式和组件版本。现场提供设备配置后，先用 `npm.cmd run status` 读状态，再用已授权的 QQ 私聊查询同一设备。
3. 对空闲的 H2D 或 A1 mini，由现场人员核对样件、喷嘴和耗材后试打。记录上传是否成功、启动是否成功、首层是否实际开始，以及 QQ 是否读到同一任务。X2D 的 Windows 验收记录状态查询即可。
4. 使用 [实机验收模板](.github/ISSUE_TEMPLATE/hardware-validation.md) 记录通过、失败或未测及其证据。实机结果回来后，在对应 Issue 或 PR 交接版本、结果和下一步。
