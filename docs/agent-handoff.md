# Agent 交接

写于 2026-11-27。新 Agent 不依赖上一轮聊天。先读本文件，再读 [PROJECT_CONTEXT.md](../PROJECT_CONTEXT.md)。产品范围以 [docs/goals.md](goals.md) 为准。

本文件描述工作区里的未提交改动。GitHub 上的 `main` 仍是 `511fd01`，那里的页面提交还不切片。当前实测与现场缺口见 [PROJECT_CONTEXT.md](../PROJECT_CONTEXT.md)。

## 要做成的事

人在本地页面选好模型和打印机，确认空盘后提交。后台自己完成后面的事，人不用再打开切片软件，也不用再选一次打印机。

当前计划只有四段，来源是上级目录的可行性稿 `output/pdf/DDY Intelligent UI 技术可行性方案.pdf`：

1. 页面选模型和打印机。后台按这台机器找到对应的原始 3MF。
2. 调用本机 Bambu Studio 命令行。参数只用文件里已经保存的机型、耗材和工艺，导出切片文件。通过标准：官方软件能导入，机型、工艺、缩略图和预计时间对得上。
3. 把切好的文件交给 Bambu Connect。看官方窗口是否还要人选择打印机并点击发送。若仍要点击，这一步记为半自动，不能写成打印机已经自己开印。
4. 打印机自己开始打，网页读回这一次任务。

官方命令行只负责切片，不负责上传和开印。局域网 Bambuddy 是第三条备选，可能要关掉云连接。只有 `.env` 里 `CXPRINT_CHANNEL=bambuddy` 才使用。

## 四段现在各到哪

| 段 | 状态 |
| --- | --- |
| 1. 选模型和打印机 | 页面可以导入、归组、绑定、确认空盘和提交。地址是 `http://127.0.0.1:4173`。 |
| 2. 自动切片 | 工作区里，页面提交会调用 `CXPRINT_SLICER`。失败或核对失败则任务失败，不发单。`npm test` 38 项用假切片程序通过。本机另已对已导入的真实项目第 1 盘完成独立预检，产物 7,593,914 字节，通过网页同款核对。网页到实机尚待验证。 |
| 3. 交给 Connect | 本机未注册 Connect 协议。实测网页任务切片成功，发送阶段提示缺少 Connect，任务里可以下载已核对的产物。官方客户端仍需现场发送。 |
| 4. 自己开印并回读 | 显式选择 Bambuddy 时已有定向入队和同单回读，两台同型号设备通过替身测试。实际切片产物已被本机 Bambuddy 文件库识别为 X2D 单盘切片。实体打印机开印和完成待现场验证。 |

摄像头、QQ、循环打印、异地访问、页内暂停或取消、AMS 槽位映射，都不在这四段里。

## 页面提交实际做什么

`app/server.mjs` 收到提交后，`app/jobs.mjs` 按这个顺序运行：

1. 用 `store.originalPath` 找到绑定的原始 3MF。
2. `app/studio-slicer.mjs` 调用 `CXPRINT_SLICER`。参数只有 `--slice`、`--export-3mf sliced.gcode.3mf`、`--outputdir`、`--debug 2` 和原文件。禁止 `--load-settings`、`--load-filaments`、`--uptodate`。
3. `app/compare-settings.mjs` 核对机型、喷嘴、工艺、打印盘。产物还要有该盘缩略图和大于 0 的预计时间。对不上就停止。
4. 通过后，`app/send-channel.mjs` 用 `bambu-connect://import-file` 打开 Bambu Connect，送入的是切好的文件。

产物目录是数据目录下的 `slices/<任务 id>/`。`data/` 被 git 忽略。

没有配置 `CXPRINT_SLICER` 时，页面仍能导入和绑定。提交后任务失败，文案是没有切片、也没有发单。

## 这台机器

- 系统是 Windows。仓库在 `E:\Project\CODEX\CX Project\cx-print-workbench`。
- Bambu Studio `02.09.02.62`，路径 `F:\bambustudio\Bambu Studio\bambu-studio.exe`。
- 本地 `.env` 已设置 `CXPRINT_SLICER=F:/bambustudio/Bambu Studio/bambu-studio.exe`。`.env` 不进 git。
- 这台开发机没有拿打印机做过开印。
- 仓库样例 `field/samples/short-single-plate.3mf` 不是 Studio 保存的项目。对本机 Studio 的一次调用退出码是 `-6`，原因是 `The input model file to the slicer can not be parsed`。不要再拿它证明切片成功。
- 旧演示数据目录里有已成功切片的私人模型。现场包需另配可分享的短时单盘样件。

## 仓库里容易看错的东西

11 月 26 日的记录准备用 Bambuddy 后台切片服务发单。那是旧计划。这些文件开头已标明，不要把它们当成当前路径：

- `documents.md`
- `docs/development.md`
- `docs/adapt-bambuddy.md`
- `docs/pinned-bambuddy.md`
- `docs/evidence/windows.md`

`legacy/` 是更早的循环打印和 QQ 查询。`app/bambuddy.mjs` 仍保留，只服务显式启用的局域网备选。默认启动不调用它来切片。

`--demo`、`DDY_MODE=demo` 和 `start-demo.cmd` 会直接退出。不要用等待或时钟把任务标成切片中、打印中或已完成。

GitHub 仓库名是 `cx-print-workbench`，地址 `https://github.com/bscbinbin-code/cx-print-workbench`。本机目录名为 `cx-print-workbench`。6 个旧 issue 已关闭，关闭只表示当时的代码进了 `511fd01`，不表示四段已经做成。

## 下一任先做的一件事

使用和现场设备匹配的、由 Bambu Studio 保存的短时单盘 3MF，按 [启动与实机测试指南](quickstart.md) 选择对应的送印通道。启动网页：

```powershell
npm start
```

打开 `http://127.0.0.1:4173`，导入该文件，绑定打印机和盘号，确认空盘后提交。看三件事：

1. 页面是否先进入切片中。
2. `data/live/slices/` 里是否出现非空的 `sliced.gcode.3mf`。
3. 用 Bambu Studio 打开这份产物，机型、工艺、缩略图和预计时间是否对得上。

任一步失败，就停在失败原因上，不要接着做 Connect 点击或局域网发单。三步都通过之后，才观察 Connect 窗口是否还要人选择打印机并点击发送。

## 验证

在仓库根目录：

```powershell
npm.cmd run check
npm.cmd test
```

2026-11-27 这次改动后，`npm test` 为 38 项通过。其中切片用的是 `test/fake-slicer.mjs`。假程序通过不能写成 Studio 已经切出文件，也不能写成打印机已经开印。

## 不要做

- 不要把页面提交改回直接发送原始 3MF。
- 不要把 Bambuddy 切片 API 恢复成默认路径。
- 不要用 `--demo` 或计时器填上第 4 段。
- 不要把访问码、序列号、内网地址、API 密钥或用户的模型文件写进仓库。
- 没有用户明确要求时，不要提交，不要推送。当前改动都还在工作区。
