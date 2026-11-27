# Agent 协作规则

新的 Agent 不依赖上一轮聊天记录。先读 [README.md](README.md) 和 [PROJECT_CONTEXT.md](PROJECT_CONTEXT.md)，再读 [docs/goals.md](docs/goals.md)、[docs/features.md](docs/features.md)、[docs/architecture.md](docs/architecture.md) 和 [docs/decisions.md](docs/decisions.md)。

当前交接是 [docs/agent-handoff.md](docs/agent-handoff.md)。进度见 [docs/dispatch.md](docs/dispatch.md)。哪些已经验证、哪些只是代码，以 PROJECT_CONTEXT.md 为准。`legacy/`、`documents.md` 和标明 2026-11-26 的文档只代表当时的范围。

## 技术约束

- 产品入口是本仓库的本地单页。浏览器只访问本服务。页面提交后调用本机 Bambu Studio 命令行切片，核对通过才把切好的文件交给 Bambu Connect。不要把 Bambuddy 当作默认切片器。只有用户显式把 `CXPRINT_CHANNEL` 设为 `bambuddy` 时才走局域网备选。
- 演示模式已停用。不要用计时完成代替切片或开印。
- 导入后的 3MF 按原字节保存。改名、归组和删除集合只改管理记录。
- 一个模型集合里，一台物理打印机只绑定一个源文件和一个打印盘。
- 发单前要核对切片产物仍是原 3MF 的机型、喷嘴、工艺和打印盘，并且产物带有该盘缩略图和预计时间。对不上就不发单。回执不清楚时不自动重试。
- 用户提交前必须确认空盘。不要关闭打印机原有的安全检查。
- 摄像头、QQ、循环打印、耗材库存核对、异地访问和运行时大模型不是当前范围。
- 访问码、序列号、内网地址、API 密钥和用户私有模型不要写入仓库。`.env` 与 `data/` 保持忽略。

## 修改原则

- 先核对目标文档和相关代码，再改。没有用户要求时，不重构、不升级依赖、不改运行模式的默认值。
- 页面行为以 `docs/features.md` 为准，产品范围以 `docs/goals.md` 为准。新的长期目标写回这些文档，不要只留在对话里。
- 推测性的复杂分支先说明问题、概率和成本，得到同意再做。
- 保留他人未提交的改动。不要强推，不要在用户确认前创建远程仓库或推送。

## 验证与汇报

代码改动后运行：

```powershell
npm.cmd run check
npm.cmd test
```

涉及页面时，用 `npm start` 或 `npm run start:live` 打开 `http://127.0.0.1:4173`。不要使用 `--demo`。涉及切片时，说明用的是假切片程序，还是本机 Bambu Studio。假程序通过不能写成已经切出文件。

汇报时写：改了什么、为什么、怎么验证、哪些没有验证。不要把演示计时结果或单元测试写成真机已通过。
