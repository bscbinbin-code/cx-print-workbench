> 这是 2026-11-26 的旧记录。当前切片不依赖这份 Bambuddy 基线。当前路径见 [README](../README.md)。

# Bambuddy 试验版本基线

以下版本和安装包用于复现已有安装记录，并作为首轮技术验证基线。更换版本时记录 Bambuddy 与切片服务版本，复测原参数切片、开印和状态效果。

| 项 | 值 |
| --- | --- |
| 上游 | https://github.com/maziggy/bambuddy |
| 标签 | `v1.3.2` |
| 发布页 | https://github.com/maziggy/bambuddy/releases/tag/v1.3.2 |
| 安装包 | `bambuddy-1.3.2-windows-x64-setup.exe` |
| 下载 | https://github.com/maziggy/bambuddy/releases/download/v1.3.2/bambuddy-1.3.2-windows-x64-setup.exe |
| SHA256 | `9596c9e90b07e4a84b0a721c1348b59469989c59ac627ad5eadf3ae073d5388f` |
| 许可 | AGPL-3.0 |
| 本机界面 | `http://localhost:8000` |
| 数据与日志 | `C:\ProgramData\Bambuddy\` |

同一次发布里还有一个文件名写成 `bambuddy-.1.3.2-windows-x64-setup.exe`（多了一个点），不要下那个。

校验：

```powershell
Get-FileHash -Algorithm SHA256 .\bambuddy-1.3.2-windows-x64-setup.exe
```
