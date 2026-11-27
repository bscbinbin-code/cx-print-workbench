# Agent 协作规则

新的 Agent 不依赖上一轮聊天记录。先读 [README.md](README.md) 和 [PROJECT_CONTEXT.md](PROJECT_CONTEXT.md)，再读 [docs/goals.md](docs/goals.md)、[docs/features.md](docs/features.md)、[docs/architecture.md](docs/architecture.md) 和 [docs/decisions.md](docs/decisions.md)。

[docs/dispatch.md](docs/dispatch.md) 和 [docs/agent-handoff.md](docs/agent-handoff.md) 是较早的计划与交接，其中有些句子把实机能力写成已经可演示。当前哪些已经验证、哪些只是代码，以 PROJECT_CONTEXT.md 为准。旧 Issue、`legacy/` 和现场记录只代表当时的范围。

## 技术约束

- 产品入口是本仓库的本地单页。浏览器只访问本服务。实机能力通过 Bambuddy v1.3.2 的 HTTP API 完成，不改、不嵌入它的管理页面，除非用户明确要求并单独记录上游改动。
- 演示模式已停用。不要用计时完成代替切片或开印。
- 导入后的 3MF 按原字节保存。改名、归组和删除集合只改管理记录。
- 一个模型集合里，一台物理打印机只绑定一个源文件和一个打印盘。
- 实机发单前要确认使用了原 3MF 的内嵌参数，并且机型匹配。回执不清楚时不自动重试。完成状态必须对上这一次任务的设备、文件和打印盘。
- 用户提交前必须确认空盘。不要关闭 Bambuddy 或打印机原有的安全检查。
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

涉及页面时，用 `npm start` 或 `npm run start:live` 打开 `http://127.0.0.1:4173`。不要使用 `--demo`。涉及实机调用时，说明是否只跑了假 Bambuddy 测试，还是连上了本机 `127.0.0.1:8000`。

汇报时写：改了什么、为什么、怎么验证、哪些没有验证。不要把演示计时结果或单元测试写成真机已通过。
