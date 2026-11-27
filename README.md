# 本地打印工作台

版本 `0.2.0-alpha.1`。界面左上角是 C-X 标志。这是一个只在本机打开的网页：选择模型集合和一台已关联的打印机，确认空盘后提交一次。后台匹配原始 3MF、切片、发单，并跟踪这一次任务。

包名仍是 `qq-bambu-harness-demo`。当前状态以 [PROJECT_CONTEXT.md](PROJECT_CONTEXT.md) 为准。

## 解决的问题

用户准备好带打印参数的 3MF 后，希望在一个页面里选定模型和具体打印机，确认空盘，然后离开电脑。程序应使用文件里已经保存的参数切片，发给这台机器，并在网页上显示同一次任务的结果。设备通信和切片留给本机已安装的 [Bambuddy](https://github.com/maziggy/bambuddy) v1.3.2，不把 Bambuddy 的管理页面当作本产品的界面。

## Demo 当前实现的功能

默认 `npm start` 是演示模式。它不连接 Bambuddy，也不连接打印机。

- 导入 3MF，按原字节保存，读取打印盘、缩略图和是否带有项目配置。
- 新建或归入模型集合，改名，在集合之间移动文件，删除集合。删除集合不删除已保存的原文件。
- 把一个源文件和一个打印盘绑定到一台具体打印机。同一集合里同一台打印机只有一条绑定。
- 从模型卡片选择已关联的打印机，确认空盘后提交。未关联时进入配置，不能直接发单。
- 侧栏显示打印机和任务。演示模式用计时器走完切片、等待、打印和「已完成 · 待取件」，大约 4 秒。这不是真实切片或开印。
- 实机模式的添加打印机、上传、按内嵌参数切片、入队和状态核对已经写在 `app/bambuddy.mjs`。自动化测试用假的 Bambuddy 接口验证过这条路径。尚未在本机真实 Bambuddy、切片服务和打印机上跑通。

## 技术栈与架构

- Node.js 24，原生 ES 模块。页面是一份 HTML、CSS 和原生 JavaScript，没有前端框架。
- 本机服务使用 Node 自带的 `http`。数据是 JSON 文件加上原始 3MF。
- 浏览器只访问 `http://127.0.0.1:4173`。
- 实机模式由本服务调用 Bambuddy 的 `http://127.0.0.1:8000/api/v1/`。不嵌入、不操作 Bambuddy 自己的网页。
- 切片由 Bambuddy 背后的 Bambu Studio 切片服务执行。本仓库没有单独的切片命令。
- `bambu-printer-mcp` 和 MCP SDK 只用于 `legacy/` 与 `scripts/` 里的旧查询，打印页面不使用它们。

## 运行

需要 Windows 和 Node.js 24 或以上。打印页面不需要 `npm install`。

```powershell
npm start
```

或双击 `start-demo.cmd`，然后打开 `http://127.0.0.1:4173`。关闭启动窗口即停止。

实机验证使用另一套数据和 `start-live.cmd`。事先安装并打开 Bambuddy v1.3.2 与 Bambu Studio 切片服务，按 [docs/quickstart.md](docs/quickstart.md) 和 [docs/pinned-bambuddy.md](docs/pinned-bambuddy.md) 配置。密钥只放在本机 `.env`，样例见 `.env.example`。

```powershell
npm.cmd run check
npm.cmd test
```

`npm test` 覆盖导入与原文件保留、演示任务，以及用假 Bambuddy 验证的实机切片和发单规则。它不能代替真机验收。

## 限制与后续方向

- 演示完成不代表已经切片或开印。朋友验自动切片、添加打印机和指定机器开印时，必须走实机模式。
- 真机尚未证明：切片产物保留原喷嘴、工艺和打印盘；指定机器自己开始打印；网页读回的是这一次任务的完成。
- 多色 AMS 槽位、页内暂停或取消、清盘确认操作、摄像头和 QQ 不在当前范围内。
- 下一步是用一台空闲打印机和一个带项目配置的短时单盘 3MF，按 [docs/field-validation.md](docs/field-validation.md) 做现场复测。失败时记录第一个失败步骤，再决定是补本仓库还是单独修改 Bambuddy。

产品目标见 [docs/goals.md](docs/goals.md)，页面规格见 [docs/features.md](docs/features.md)，调用关系见 [docs/architecture.md](docs/architecture.md)。
