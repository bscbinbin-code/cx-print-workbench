# Windows 公测部署与首次使用

## 从 ZIP 或 Git 安装

在连接打印机的 Windows 10/11 x64 电脑上登录日常 Windows 账号。将公测 ZIP 完整解压，或用下面的命令检出同一版本。在本机可写目录运行 `setup-windows.cmd`。路径可以包含空格和中文。

```powershell
git clone --branch v0.2.0-beta.2 https://github.com/bscbinbin-code/cx-print-workbench.git
cd cx-print-workbench
.\setup-windows.cmd
```

脚本复用已安装的 Node.js 24+ 与拓竹客户端。缺少 Node.js 时，把校验过的官方运行时解压到本项目的 `.cxprint-runtime/`。缺少 Bambu Studio 或 Bambu Connect 时，下载并校验对应的官方安装包，打开安装窗口，由用户处理安装提示。脚本识别 Studio 的实际路径，验证当前 Windows 用户的 `bambu-connect` 协议入口，生成或补全本机 `.env`，按 `package-lock.json` 安装依赖，并打开 Connect 和[本地工作台](http://127.0.0.1:4173/)。 [Node.js 下载](https://nodejs.org/en/download) · [Bambu Studio 发布页](https://github.com/bambulab/BambuStudio/releases) · [Bambu Connect 官方说明](https://wiki.bambulab.com/en/software/bambu-connect)

保持启动终端开启。同一目录再次运行脚本会复用已装组件、有效配置和匹配锁文件的依赖。已运行的 Connect 工作台会直接打开现有页面。已设置的监控凭据留在自己的 `.env` 中。

## 连接自己的打印机

1. 在官方 Connect 中登录自己的拓竹账号，确认目标设备显示在列表里。官方登录、设备绑定及首次安装提示由账号或设备所有者处理。
2. 在工作台添加打印机并扫描局域网。选择对应实体机，填写设备的 LAN 访问码并保存。扫描不到时手动填写 IP、序列号、访问码，以及 Connect 中的设备名称和机型。等待工作台显示设备在线且空闲。 [局域网监控](lan-monitor.md)
3. 导入自己从 Bambu Studio 保存的项目 3MF，选择文件、打印盘和目标机。
4. 选短时样件，确认空盘后提交一次。在 Connect 核对文件、打印机、盘号与耗材，再确认发送。用真机屏幕确认开印。 [实机验收](field-validation.md)

如果重选设备后料槽显示 `?` 或「发送」变灰，打开供料菜单，核对切片要求及目标机报告的材质。实际装料匹配并完成供料映射后继续。 [P7 实测](connect-ui-validation.md)

## 给部署 Agent 的命令

| 命令 | 结果 |
| --- | --- |
| `.\setup-windows.cmd -CheckOnly` | 只读检查，输出 JSON。退出码 `0` 代表四项就绪，`2` 代表缺少组件，`1` 代表执行错误。 |
| `.\setup-windows.cmd -PrepareOnly` | 安装缺失组件并配置工作台，完成后退出。可在 Windows 交互会话中调用，以便用户处理官方安装窗口。 |
| `.\setup-windows.cmd -StudioPath "D:\Apps\Bambu Studio\bambu-studio.exe"` | 使用自定义 Studio 安装位置，更新该项配置并启动。 |
| `.\setup-windows.cmd` | 准备组件后启动本地工作台。用 `GET /api/health` 确认 `mode` 为 `live`、`channel` 为 `connect`，再用 `GET /api/dashboard` 核对 `connect.ready`。 |

Agent 安装完先核对启动和官方客户端就绪，让用户在官方窗口完成登录并确认打印机。首次部署无需提交打印任务。需要定位问题时保留命令的退出码和错误文本，省略设备地址、序列号和访问码。 [Agent 交接](agent-handoff.md)

若 Connect 已安装但协议检查失败，请在用于启动工作台的同一 Windows 账号里打开或修复 Connect，再运行检查。若 `4173` 已被其他程序使用，在本机 `.env` 设置可用的 `DDY_PORT` 后重新启动。已有 Node.js 和两款官方客户端时，仍可用 `npm.cmd ci` 和 `npm.cmd start` 手动启动。
