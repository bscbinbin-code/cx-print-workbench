# Agent 协作规则

## DeepSeek Harness 现场接手

这份 Demo 的验收目标是你所在的 Windows 电脑。它需要与朋友的拓竹打印机处于同一可互通的局域网。你的任务是协助现场操作者按下面顺序验证这个版本，并记录每一步的实际结果。

1. 从本目录查明交付版本和 Windows、Node.js、npm 版本。按试用手册运行 `npm.cmd ci`、`npm.cmd run check` 和 `npm.cmd run verify`。记录退出码和首个失败步骤。三项通过后开始设备验收。 [开发与试用手册](docs/development.md#安装和无硬件检查)
2. 请操作者在本机 PowerShell 输入打印机配置。运行 `npm.cmd run status`，请操作者核对 `state`、任务名称和进度。设备地址、序列号和访问码留在该窗口，不收进对话或报告。 [本地查询说明](docs/development.md#本地读取打印机状态)
3. 协助在上述 PowerShell 窗口启动项目专用的 `qqbot` profile，让操作者亲自扫码并从已授权账号发送 `/bot-ping` 和打印状态查询。将 QQ 回执与步骤 2 和设备屏幕对照，再让操作者用未授权账号验证白名单。 [QQ 绑定步骤](docs/development.md#绑定-qq)
4. 现场打印单独记录。操作者在打印机旁确认设备和样件后，通过本地 Inspector 手动启动。看到第一层开始并从 QQ 读到同一任务后，记录完整结果。 [试打步骤](docs/development.md#现场打印与验收)
5. 用实机模板向操作者汇报，标记每项通过、失败或未测，并附组件版本、机型和首个失败步骤。由操作者决定何时提交脱敏结果。 [实机验收模板](.github/ISSUE_TEMPLATE/hardware-validation.md)

## 开发接手

新对话先读本文和[项目目标](docs/goals.md)，再查看当前任务及已有 Issue、PR 和交接评论。运行和测试查[开发手册](docs/development.md)，改调用链时读[架构](docs/architecture.md)和[决策](docs/decisions.md)，涉及设备时读[接口记录](documents.md)。

- 默认只读，按用户授权修改。为低概率问题增加复杂度前，先说明后果、概率和成本，取得同意。
- 每个开发任务从最新 `main` 开独立分支。接手已有任务先核对分支和 commit。同机并行任务使用独立工作区。
- 修改前检查 `git status`，提交前检查 diff 和暂存区，只提交本任务改动。遇到重叠修改先与负责人协调，禁止擅自丢弃他人改动或强推共享分支。
- 代码或配置变动在 Windows 运行 `npm.cmd run check` 和 `npm.cmd run verify`，纯文档改动检查链接和步骤。每个 commit 聚焦一个改动。获授权后推送任务分支并开 PR，写明变更和测试结果，由另一位维护者复核后合并。
- 简单修改可直接开 PR。跨机器接手、实机验收或需跟踪的故障用 Issue 记录版本、结果和下一步。只有实机证据支持的步骤才标为通过。
- 真实打印或变更设备设置由现场人员确认。凭据、内网地址、序列号和打印文件留在本机，分享前脱敏。
- 反复适用的经验可通过 PR 更新本文并说明原因。临时进度留在 Issue 或 PR，技术选择记入决策文档。
