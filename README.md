# C-X 打印控制台

## 项目说明

Windows 本地网页负责选模型、选实体机和监控。后台用 Bambu Studio CLI 切片，校验后交给 Bambu Connect，用户在官方窗口完成最终确认。监控独立通过局域网读取，保留打印机现有官方云连接和 Bambu Handy。

## Windows 公测 v0.2.0-beta.2

- [下载完整测试包 ZIP](https://github.com/bscbinbin-code/cx-print-workbench/archive/refs/tags/v0.2.0-beta.2.zip)，完整解压后运行 `setup-windows.cmd`。也可以检出同名 Git 标签，走同一入口。首次安装可能需要处理拓竹官方安装窗口。 [部署指南](docs/quickstart.md)
- 此版本包含尚待真实打印机验收的监控与 Connect 交接改动。发送前请在 Connect 核对实际设备、打印盘和料槽。 [当前卡点](PROJECT_CONTEXT.md)
- 在 Connect 登录自己的账号并确认设备，在工作台添加打印机和自己的 3MF。目前可试用切片、官方交接和独立只读监控。P7 代点发送试验默认关闭。
- 在工作台查看设备状态。设置本机设备绑定后可调用同一套 [监控 API 和 CLI](docs/lan-monitor.md)。

## 给部署 Agent

在使用者日常登录的 Windows x64 会话中打开项目目录。克隆仓库和解压 ZIP 使用相同的命令。

```powershell
.\setup-windows.cmd -CheckOnly    # 只读检查。退出码 2 表示有缺失组件
.\setup-windows.cmd -PrepareOnly  # 安装缺失组件并写入本机配置
.\setup-windows.cmd               # 启动工作台，默认地址为 127.0.0.1:4173
```

启动后用 `/api/health` 确认 `mode=live`、`channel=connect`，并在 `/api/dashboard` 检查 `connect.ready=true`。请使用者在官方窗口完成安装提示、Connect 登录及设备确认，然后在工作台添加自己的打印机和 3MF。首次部署用这两项 API 验证即可。 [完整部署指南](docs/quickstart.md) · [Agent 接手说明](AGENTS.md)

## 验证状态

| 环节 | 已有证据 |
| --- | --- |
| 自动切片 | 历史 X2D 实机工程已生成盘 1、2，核对原机型、喷嘴、工艺和盘号。 |
| 官方交接 | 本机 Connect 导入入口就绪。真实 X2D 窗口已读回文件及当前设备，工作台任务已有交接记录。实体机开印闭环待验。 |
| 界面自动化 | 已实测设备菜单和供料状态。重选设备会清空料槽映射，当前任务要求 PLA，外置候选报告 ABS-GF。后台代点发送尚待验证。 [P7 实测](docs/connect-ui-validation.md) |
| 只读监控 | 已验证回环 TLS、MQTT、JPEG 和软件端多机逻辑。当前登记设备尚无局域网监控配置。保持官方云时的真机字段和两类相机待验。 |

[架构](docs/architecture.md) · [分项验收](docs/route-validation.md) · [项目历史](legacy/README.md)
