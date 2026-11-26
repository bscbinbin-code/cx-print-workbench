# 开发与试用手册

从项目根目录运行命令。首次验收先做无硬件检查，再用本地命令读取状态、绑定 QQ 查询同一设备，最后由现场人员确认试打。

## 安装和无硬件检查

在 Windows 用 PowerShell 进入解压后的项目目录，安装 Node.js 24.9 或更新的 24.x 版本，并保证 `node.exe`、`npm.cmd` 可从 PATH 找到。QQ 试用另需 `pnpm` 可从 PATH 找到。真机验证需要拓竹打印机与这台 Windows 电脑处于可互通的局域网。现场试打另需用 Bambu Studio 为实际机型预先切好一个单色小件。

```powershell
npm.cmd ci
npm.cmd run check
npm.cmd run verify
```

`check` 校验脚本语法。`verify` 启动实际的上游 MCP 并检查工具清单和依赖自检，同时确认启动打印、覆盖目标地址和无设备配置的查询都被拒绝。这两项检查无需绑定 QQ 或准备打印机。

## 本地读取打印机状态

在同一个 PowerShell 窗口输入设备参数并运行查询。状态命令和 QQ 使用同一个只读适配器。

```powershell
$env:PRINTER_HOST = Read-Host 'Printer LAN IP'
$env:BAMBU_MODEL = Read-Host 'Bambu model code, e.g. h2d'
$env:BAMBU_SERIAL = Read-Host 'Printer serial'
$env:BAMBU_TOKEN = [System.Net.NetworkCredential]::new('', (Read-Host 'Printer LAN access code' -AsSecureString)).Password
npm.cmd run status
```

将回执里的 `state`、`job` 和 `observedAt` 与设备屏幕核对。如果状态是 `offline`，先核对局域网连接、设备地址和 LAN 访问码。连接失败与认证失败都可能显示为 `offline`。

## 绑定 QQ

继续使用同一个 PowerShell 窗口。以下步骤固定 Harness CLI `0.2.2-rc.5` 和 QQ 插件 `0.5.5`。绑定配置写入项目内的 `.dsh`，该目录由 Git 忽略。

```powershell
$dshCli = '@deepseek-ai/dsh@0.2.2-rc.5'
$env:BAMBU_DEMO_ROOT = (Get-Location).Path
$env:BAMBU_DEMO_NODE = (Get-Command node.exe -ErrorAction Stop).Source
$env:BAMBU_DEMO_BRIDGE = Join-Path $env:BAMBU_DEMO_ROOT 'scripts/qq-mcp.mjs'
$env:DSH_HOME = Join-Path $env:BAMBU_DEMO_ROOT '.dsh'
$env:DSH_PERMISSION_MODE = 'read-only'
$env:BAMBU_DEMO_QQ_WORKSPACE = Join-Path $env:DSH_HOME 'qq-workspace'
$demoPatch = Join-Path $env:BAMBU_DEMO_ROOT 'config/cordis.qq.patch.yml'
$qqProfile = Join-Path $env:DSH_HOME 'profiles/qqbot/cordis.patch.yml'

New-Item -ItemType Directory -Path $env:BAMBU_DEMO_QQ_WORKSPACE -Force | Out-Null
npx.cmd -y $dshCli plugin --profile qqbot add '@tencent-connect/dsh-qqbot@0.5.5'
if ($LASTEXITCODE -ne 0) { throw 'QQ plugin installation failed' }

if ((Get-Content -LiteralPath $qqProfile -Raw) -match '(?m)^\s*\[\s*\]\s*\z') {
    Copy-Item -LiteralPath (Join-Path $env:BAMBU_DEMO_ROOT 'config/qqbot.profile.yml') -Destination $qqProfile
}

$env:DEEPSEEK_API_KEY = [System.Net.NetworkCredential]::new('', (Read-Host 'DeepSeek API key' -AsSecureString)).Password
$env:QQBOT_BIND_OPEN_BROWSER = '1'

npx.cmd -y $dshCli --profile qqbot --patch $demoPatch
```

1. 保持 Harness 运行，按腾讯插件提示用手机扫码。QQ 插件会把凭据和扫码者的私聊白名单写回 `$qqProfile`。重启时保留该文件。群聊默认关闭，额外的私聊操作者通过插件账号设置加入白名单。
2. 从已授权账号发送 `/bot-ping` 检查 QQ 连通，再发送“查询打印机现在的状态和任务”。核对 `mcp__bambu__counterpart_print_progress` 的回执、QQ 回复和设备屏幕。用未授权账号试一次普通查询，确认它无法获得设备信息。
3. 找不到 MCP 工具时，可以运行 `npx.cmd -y $dshCli --profile qqbot --patch $demoPatch --dump-config | Select-String '^- id: (im-qqbot|mcp-bambu-demo-readonly)$'`，只输出对应条目名称。完整配置和日志可能包含凭据，交接时只记录脱敏错误。

局域网模式按机型与固件决定。先记录现有设置。若读状态已通过但启动被拒绝，请按拓竹说明确认是否需要 LAN Only 和 Developer Mode。更改模式前由设备所有者确认，因为 LAN Only 会影响 Bambu Handy 的云端功能。

## 现场打印与验收

先查阅 [打印机接口与实机交接](../documents.md)。H2D 是首选试打目标，A1 mini 可作备选。X2D 在本预览版的 Windows 路径上用于验证状态查询。

1. 在朋友的 Windows 上打开 [MCP Inspector](https://modelcontextprotocol.io/docs/tools/inspector)。使用 `npx.cmd -y @modelcontextprotocol/inspector` 时，按 Inspector 的要求使用 Node.js 24.22.1 或更新的 24.x 版本。
2. 选 `STDIO`，命令用 `node.exe` 的绝对路径，参数用 `node -p "require.resolve('bambu-printer-mcp')"` 从项目目录查到的入口绝对路径。在 Inspector 的进程环境配置中填入 `PRINTER_HOST`、`BAMBU_MODEL`、`BAMBU_SERIAL`、`BAMBU_TOKEN`，并连接原版上游 MCP。
3. 调用 `counterpart_print_progress`，核对打印机空闲。由朋友在设备旁核对机型、喷嘴、耗材和样件后，手动调用 `print_3mf`，将 `three_mf_path` 指向已切片的 `.gcode.3mf` 绝对路径。工具会上传并尝试启动。若回执是 `unconfirmed` 或超时，先查看打印机屏幕，以免重复发单。
4. 验收需在打印机上看到样件开始第一层，并从 QQ 查询到同一任务。如果设备在上传或启动时拒绝，用验收 Issue 记录首先失败的步骤和错误码。

## 发布与反馈

获授权后给通过无硬件检查的 commit 打预览标签，在 GitHub Release 附上安装入口、已测项和待测项。朋友下载该标签并用[实机验收模板](../.github/ISSUE_TEMPLATE/hardware-validation.md)记录版本、结果和首个失败步骤。修复后用 PR 的具体 commit 复测。

## 上游文档

- [腾讯 QQ Bot 0.5.5 发布源码](https://github.com/tencent-connect/dsh-qqbot/tree/a4a01fa9f122e187733fbd990c3d6a41e4d7e538)
- [DeepSeek Harness CLI](https://github.com/deepseek-ai/deepseek-harness/tree/master/apps/cli/reference)
- [DeepSeek Harness MCP 客户端配置](https://github.com/deepseek-ai/deepseek-harness/tree/master/packages/mcp/mcp-client)
- [Bambu MCP 的 LAN 直连和故障定位](https://github.com/DMontgomery40/bambu-printer-mcp/blob/main/docs/SETUP.md)
