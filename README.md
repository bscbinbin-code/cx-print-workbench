# QQ Bambu Harness Demo

这个 Windows Demo 用来验证能否从 QQ 私聊查询一台局域网拓竹打印机。现场启动打印单独验收。

在验收电脑上解压后，请让 DeepSeek Harness 在项目目录读取现场接手说明并按顺序验证。 [现场接手入口](AGENTS.md#deepseek-harness-现场接手)

1. 下载维护者指定的版本，在项目根目录打开 PowerShell，按[开发与试用手册](docs/development.md)安装并运行无硬件检查。
2. 用 `npm.cmd run status` 在本机读取打印机状态，再用 QQ 查询同一台设备，与设备屏幕核对。现场试打前查看[机型与接口记录](documents.md)。
3. 在 GitHub 用[实机验收模板](.github/ISSUE_TEMPLATE/hardware-validation.md)记录版本、机型、各步结果和首个失败步骤。

开发者和新对话从 [AGENTS.md](AGENTS.md) 开始。
