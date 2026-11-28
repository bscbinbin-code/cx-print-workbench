> 这是 2026-11-26 的旧记录，当时准备用 Bambuddy 做切片和发单。当前路径见 [README](../../README.md)：页面提交后由 Bambu Studio 命令行切片，再把切好的文件交给 Bambu Connect。

# 开发与诊断

先读 [AGENTS.md](../../AGENTS.md)、[产品目标](../../docs/goals.md)及[现场验证](../../docs/field-validation.md)。基础版的模拟启动和实机环境见[启动与实机验收](../../docs/quickstart.md)。

## 环境

1. 本机或打印机所在网络准备 [Bambuddy 验证版本](../../docs/pinned-bambuddy.md)。按发布页核对安装包与哈希。打开本机服务的 `http://127.0.0.1:8000/openapi.json`，记录服务版本和所需接口。
2. 按对应版本的 [Bambu Studio 切片服务说明](https://github.com/maziggy/bambuddy/tree/v1.3.2/slicer-api)启动切片服务。选择包含 Bambu Studio 的服务，验证其 `/health`，并在 Bambuddy 的切片设置选择 Bambu Studio 并启用切片 API。跨容器或跨机器部署时，填写 Bambuddy 后端实际可访问的地址。
3. 记录应用、切片服务版本和目标机型号及固件。使用一份包含人工调整预设的 3MF 作为测试输入。保持原文件，按[验证步骤](../../docs/field-validation.md)留存脱敏的参数与产物对照。

应用在局域网模式下需要后端访问目标打印机。云端执行路径、远程访问及完工摄像头另行确认。无需为首版准备 QQ 账号或模型 API 密钥。

## 基础版验证

```powershell
npm.cmd run check
npm.cmd test
```

应用和这两项检查使用 Node.js 24 自带能力。测试覆盖 3MF 导入及原字节保留、归组与设备绑定、模拟打印、Bambuddy 适配器以及模拟实机接口的错机与重复发单处理。

## 可选的只读诊断

本仓库已有的 Node.js 命令用于旧 MCP 的可选只读对照。它们可验证辅助工具运行，不能证明新产品已经实现。

```powershell
npm.cmd ci
npm.cmd run verify
```

`status` 命令需从现场环境获取设备设置。凭据仅留在本机。旧任务原型的复现命令见[历史目录](../README.md)。

## 后端接入

- 通过被测版本的 OpenAPI 确认文件切片、打印队列和设备状态入口。首先证明 `use_embedded_settings` 在实际产物中保留打印配置，再设计项目的提交与任务查询能力。
- 已验证接口能完成需求时优先独立接入。缺口需要修改上游时按[Bambuddy 扩展原则](adapt-bambuddy.md)处理。
- 开发后分别验证页面交互、后台执行和实机结果。用[现场 Issue 模板](../../.github/ISSUE_TEMPLATE/bambuddy-validation.md)回填。进度进入[项目状态](../../PROJECT_CONTEXT.md)。
