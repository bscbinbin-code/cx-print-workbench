# CX Print 工作台

`0.2.0-alpha.1` 是面向 Windows 的本地打印工作台。本轮验收走拓竹官方链路：网页匹配文件，Bambu Studio CLI 自动切片，Bambu Connect 负责送印。

## 日常操作

1. 首次为模型集合导入带打印参数的项目 3MF，为每台打印机绑定对应文件和盘号。
2. 点击模型卡片，选择目标打印机，确认空盘，点击「切片并打开 Connect」。
3. 工作台按原参数切片并核对产物。通过后才请求 Windows 打开 Connect 并导入该文件。
4. 在 Connect 确认导入，核对文件、打印盘和实体打印机，然后点击发送。看到目标打印机实际开始打印，才算送印通过。

Connect 可以在打开工作台时保持关闭。网页检查的是 Windows 导入入口，实体机在线与否由 Connect 显示。任务栏的「已请求 Connect 导入」表示 Windows 已接到交接请求。若没有弹窗，从原任务下载已核对的切片并在 Connect 手动打开。复试前先核对 Connect 里是否还有同一次任务。

## 本机验证情况

- 同一真实 X2D 项目已用 Bambu Studio CLI 切出第 1、2 盘并通过校验。第 1 盘还通过了网页任务入口和切片下载。
- 同一份已核对的切片已在已登录的 Bambu Connect 中出现导入确认弹窗。
- 当前首测要取得实体机开印证据。Connect 模式下，网页会保留本地任务和切片结果，实体机的开印和完工状态在官方客户端或设备上观察。
- 无人值守定向发单和网页回读同一任务是长期验收目标。

## 运行与测试

需要 Windows、Node.js 24 或更新版本和 Bambu Studio。配置 `CXPRINT_SLICER` 后，在仓库根目录运行 `npm start`，打开 `http://127.0.0.1:4173`。走官方送印还需要安装 Bambu Connect。按[启动与第一次试打](docs/quickstart.md)配置和验收。

主界面使用 HTML、CSS 和原生 JavaScript。Node.js 提供本地 HTTP 服务，模型映射和任务保存在本地 JSON 文件中，原始 3MF 原样保存。主流程不需要安装 MCP SDK 或运行历史脚本。

```powershell
npm.cmd run check
npm.cmd test
```

自动化测试覆盖匹配、机型校验、切片产物检查和交接状态。测试中的切片程序和设备服务使用替身。

[项目上下文](PROJECT_CONTEXT.md) · [文档导航](documentation.md) · [现场验收表](docs/field-validation.md)
