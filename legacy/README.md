# 历史原型

这些材料记录以往验证环境与方案。当前开发入口见[项目说明](../README.md)和[产品目标](../docs/goals.md)。

- [桌面循环打印](desktop-loop/field-validation.md)保留旧验收、快捷方式、操作卡和任务状态原型。它记录打印次数和人工清盘后续打的旧方案。
- [旧 QQ 查询](qq-query/hardware-validation.md)保留原 Issue 模板和 [Cordis 插件配置](qq-query/config/cordis.qq.patch.yml)、[QQ 配置](qq-query/config/qqbot.profile.yml)。对应 MCP 只读诊断脚本留在根目录的 `scripts/`，仍可作为现场对照。
- 早期 [Bambuddy 后台切片试验](bambuddy/development.md)与[扩展设想](bambuddy/adapt-bambuddy.md)按历史方案保存。
- 既有安装和设备证据见[Windows 安装记录](../docs/evidence/windows.md)与[机型实测记录](../docs/evidence/devices-2026-11-26.md)。

## 复现桌面任务原型

在仓库根运行 `npm.cmd run test:legacy` 重跑原有本地测试。`npm.cmd run legacy:job -- show` 读取旧原型存储的任务。原型仅维护 JSON 状态。设备真实开印以现场验证记录为准。
