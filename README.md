# cxprint

`cxprint` `0.2.0-alpha.1` 是本地验证版。导入带打印参数的 3MF，用 Bambu Studio 命令行切片并核对，再按配置交给 Bambu Connect，或交给显式启用的 Bambuddy。版本仍是预发布，不是正式 1.0。GitHub 仓库名是 `cx-print-workbench`。本机目录仍是 `qq-bambu-harness-demo`，这里不移动历史提交。哪些已经核对，以 [PROJECT_CONTEXT.md](PROJECT_CONTEXT.md) 为准。

演示计时已停用。`npm start`、无参数启动 `app/server.mjs` 和 `start-demo.cmd` 都不会再调用演示设备，也不会用时钟把任务标成切片中、打印中或已完成。`--demo` 和 `DDY_MODE=demo` 会直接退出。页面上的完成只能来自真实通道返回的同一次任务。

## 在这台开发机上可以做的

不连接打印机时，可以改页面、导入并原样保存 3MF、维护模型与打印机关联，并用 `npm test` 检查这些规则。测试里的假 Bambuddy 只核对请求和拒绝条件。

这些结果停在本仓库。它们不能代替下面三件必须在连接打印机的机器上观察的事。

## 必须在连接打印机的机器上观察

这里没有打印机证据，下面三件不能写成已经跑通：

1. 指定机器是否自己开始打印。
2. 网页读到的是不是同一次任务。
3. Bambu Connect 窗口是否还需要点击。

## 解决的问题

用户准备好带打印参数的 3MF 后，希望在一个页面里选定模型和具体打印机，确认空盘，然后离开电脑。程序应使用文件里已经保存的参数切片，发给这台机器，并在网页上显示同一次任务的结果。设备通信和切片留给本机已安装的工具。不把 Bambuddy 的管理页面当作本产品的界面。只有显式启用时才把任务交给 Bambuddy。

## 当前代码里已经有的部分

默认 `npm start` 只打开本机页面。它不连接打印机。

- 导入 3MF，按原字节保存，读取打印盘、缩略图和是否带有项目配置。
- 新建或归入模型集合，改名，在集合之间移动文件，删除集合。删除集合不删除已保存的原文件。
- 把一个源文件和一个打印盘绑定到一台具体打印机。同一集合里同一台打印机只有一条绑定。
- 从模型卡片选择已关联的打印机，确认空盘后提交。未关联时进入配置，不能直接发单。
- 侧栏显示打印机和任务。没有打印机时，页面不会在数秒内变成已完成。页面上要承认的完成，只能来自真实通道返回的同一次任务。
- 实机模式的添加打印机、上传、按内嵌参数切片、入队和状态核对写在 `app/bambuddy.mjs`。自动化测试用假的 Bambuddy 接口验证过这条路径。尚未在本机真实 Bambuddy、Bambu Studio 命令行、Bambu Connect 和打印机上跑通。

## 技术栈与架构

- Node.js 24，原生 ES 模块。页面是一份 HTML、CSS 和原生 JavaScript，没有前端框架。
- 本机服务使用 Node 自带的 `http`。数据是 JSON 文件加上原始 3MF。
- 浏览器只访问 `http://127.0.0.1:4173`。
- 验证路径是：Bambu Studio 命令行切片并核对，再按配置交给 Bambu Connect，或显式启用的 Bambuddy。这条路径还没有打印机证据。
- 当前实机代码仍调用 Bambuddy 的 `http://127.0.0.1:8000/api/v1/`。不嵌入、不操作 Bambuddy 自己的网页。本次不改切片器或发单适配器。
- `bambu-printer-mcp` 和 MCP SDK 只用于 `legacy/` 与 `scripts/` 里的旧查询，打印页面不使用它们。

## 运行

需要 Windows 和 Node.js 24 或以上。打印页面不需要 `npm install`。

在仓库根目录启动验证版页面：

```powershell
npm start
```

然后打开 `http://127.0.0.1:4173`。关闭该进程即停止。`start-demo.cmd` 会说明演示已停用并退出。验证模式用 `npm start`、`npm run start:live` 或 `start-live.cmd`。

连接打印机的机器上，先按 [docs/quickstart.md](docs/quickstart.md) 准备 Bambu Studio，并按配置启用 Bambu Connect 或 Bambuddy。密钥只放在本机 `.env`，样例见 `.env.example`。

```powershell
npm run start:live
```

```powershell
npm.cmd run check
npm.cmd test
```

`npm test` 覆盖导入与原文件保留、默认启动和 `--demo` 不会把任务计时成已完成，以及用假 Bambuddy 验证的切片和发单规则。测试不连接真实打印机，也不要求安装 Bambu Studio。它不能代替真机上的三件观察。

## 限制与后续方向

- 页面上的完成只能来自真实通道返回的同一次任务。开发机上的测试通过，不等于指定机器已经开印。
- 真机尚未证明：Bambu Studio 命令行切片保留原喷嘴、工艺和打印盘；指定机器自己开始打印；网页读回的是这一次任务；Bambu Connect 窗口可以不再点击。
- 多色 AMS 槽位、页内暂停或取消、清盘确认操作、摄像头和 QQ 不在当前范围内。
- 下一步是用一台空闲打印机和一个带项目配置的短时单盘 3MF，按 [docs/field-validation.md](docs/field-validation.md) 做现场复测。失败时记录第一个失败步骤，再决定是补本仓库还是单独修改上游工具。

产品目标见 [docs/goals.md](docs/goals.md)，页面规格见 [docs/features.md](docs/features.md)，调用关系见 [docs/architecture.md](docs/architecture.md)。
