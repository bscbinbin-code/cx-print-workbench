> 这是 2026-11-26 的旧安装记录。当天没有打印机，也没有做切片。不能用它说明当前切片已经完成。

# Windows 安装与界面证据

这台 Windows 旁边没有打印机。记录日期 2026-11-26。没有发单，没有改 LAN / Developer Mode。没有写访问码、序列号或内网地址。

| 步骤 | 结果 | 记录 |
| --- | --- | --- |
| 安装包 SHA256 | 通过 | `%TEMP%\bambuddy-w\bambuddy-1.3.2-windows-x64-setup.exe` 与 [pinned-bambuddy.md](../pinned-bambuddy.md) 一致 |
| 安装 v1.3.2 | 通过 | `C:\Program Files\Bambuddy\VERSION` 为 `1.3.2` |
| 打开 8000 | 通过 | `http://127.0.0.1:8000/` 返回 200 |
| 收盘开关默认 | 通过 | 新装后是关。`settings.require_plate_clear=false` |
| 打开收盘开关 | 未做 | 记录当时仍关闭 |
| Quantity 填 2 | 未测 | 没有打开发单对话框 |
| 桌面快捷方式文件 | 通过 | 桌面 `Bambuddy.url` 指向 `http://localhost:8000/` |
| 双击 | 未测 | 只确认文件在，没有观察双击 |
| 切片 | 未测 | 本机没有 Bambu Studio |
| 发单 | 未做 | 打印机 0 台，队列 0 条 |

旧版预检脚本现位于 [legacy/desktop-loop](../../legacy/desktop-loop/scripts/preflight.ps1)。当时以 `-Installer` 指向上述安装包，退出码 0。

待验收项见[需求与实测进度](../../PROJECT_CONTEXT.md)。
