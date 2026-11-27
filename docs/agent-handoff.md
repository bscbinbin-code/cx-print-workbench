# Agent 交接

本版本用于官方 Connect 首次试打。接手时依次读 [项目上下文](../PROJECT_CONTEXT.md)、[现场启动指南](quickstart.md)和[进度](dispatch.md)。历史开发证据保留在 [机型实测记录](../documents.md)和 [Windows 安装记录](evidence/windows.md)。

## 主流程

网页按所选设备匹配项目 3MF 与盘号。Bambu Studio CLI 按文件中保存的参数切片。产物校验通过后，Windows 按需唤起 Bambu Connect。Connect 需要确认导入，并由接收方核对实体设备和盘号后发送。

官方路线的注册探测、交接请求、客户端收到文件、实体机开始打印是独立的步骤。工作台可以证实本地切片以及是否发出导入请求。实际导入窗口由 Connect 显示。实体设备在线、已开印和已完工不从 Connect 导入入口推断。

## 代码入口

- `public/app.js` 负责导入、模型绑定、选机和任务显示。
- `app/server.mjs` 负责配置、Windows 导入入口预检、本地任务去重和切片下载。
- `app/studio-slicer.mjs`、`app/compare-settings.mjs` 负责 CLI 切片和产物核对。
- `app/jobs.mjs`、`app/send-channel.mjs` 负责异步执行和交接状态。
- `app/bambuddy.mjs` 是显式配置的替代通道。本轮首测保持 Connect，切换通道和设备网络模式属于独立决策。

## 下一次操作

按 [首测步骤](quickstart.md) 对一台空闲打印机提交一份匹配的短时单盘 3MF。记录切片结果、Connect 导入文件名、实际接收的实体设备及开印情况。界面还未确认上一单时，检查 Connect 中的导入状态并沿用原任务的切片文件。根据[现场验收表](field-validation.md)回填证据。

运行 `npm.cmd run check` 和 `npm.cmd test`。自动化测试通过与实机打印通过分别记录。访问码、序列号、内网地址、API 密钥和私人模型保持在现场。
