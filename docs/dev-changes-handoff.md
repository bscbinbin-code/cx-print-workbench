# C-X 打印控制台 · 本轮开发修改与接手文档

> 记录时间：2026-11-28 · 基于本地提交 `0df70e0` 继续开发（已保留工作区原有对 `docs/agent-handoff.md` 的未提交改动）。
> 本轮完成了所有**无需真机即可实现**的核心功能与本地诊断能力；以下列出全部文件改动、接口契约、验证范围与待实机验证项，方便后续 Agent 直接在真机环境接手验证。

---

## 一、本轮解决的核心问题

1. **局域网设备管理产品化**：补齐了 `connect` 模式下网页端直接扫描/录入/热重载/自检局域网监控的能力，不再强迫用户手查 UUID 并手改 `.env`。
2. **Connect 选机与供料核对增强**：在 `connect-printer.cs` 中增加发送按钮状态、可见供料摘要、以及在唯一匹配时的自动料槽选择（不匹配或存在歧义时安全阻塞并返回候选）。
3. **同任务生命周期与事件底座**：覆盖打印机 `PREPARE`/`SLICING`（`preparing`）前置状态、按 `deviceTaskId` 优先与最近任务匹配、超过预计耗时每 5 分钟复查（`job_overdue_check`），并提供统一的只读通知事件接口 `/api/notifications`。
4. **Windows 环境诊断与检查修复**：新增 `npm.cmd run diagnose`，并修复手工 `npm install` 后 `setup-windows.cmd -CheckOnly` 误报 `dependenciesReady: false` 的问题。

---

## 二、修改与新增文件清单

### 1. 局域网设备发现、持久化与热重载

| 文件 | 变更类型 | 说明与关键符号 |
| --- | --- | --- |
| [app/lan-discovery.mjs](../app/lan-discovery.mjs) | 新增 | 纯 Node.js `dgram` UDP SSDP 设备发现：`parseSsdpResponse`、`discoverLanPrinters`（探测端口 `2021` / `1900`，`ST: urn:bambulab-com:device:3dprinter:1`，含 `C11`/`C12`/`O1D` 等常见型号映射，按 `serial` 去重）。 |
| [app/store.mjs](../app/store.mjs) | 修改 | 新增 `readLanTargets()` 与 `writeLanTargets(targets)`，将局域网监控凭据（`host`、`serial`、`accessCode`、`camera`）原子写入数据目录下的 `lan-targets.json`（与 `state.json` 分离，`data/` 保持 gitignore）。 |
| [app/lan-transport.mjs](../app/lan-transport.mjs) | 修改 | 1. `connectionReason` 细化 `ECONNREFUSED`（`mqtt_connection_refused`）、`ETIMEDOUT`/`ESOCKETTIMEDOUT`（`mqtt_timeout`）、`EHOSTUNREACH`/`ENETUNREACH`（`mqtt_unreachable`）。<br>2. 新增 `detach(id)` 与 `replace(id, target)`，且在事件回调校验 `clients.get(id) === client` 防止旧连接串扰。<br>3. 新增一次性自检 `probeLanMqtt({ host, serial, accessCode, ca, timeoutMs })`。 |
| [app/three-mf.mjs](../app/three-mf.mjs) | 修改 | 上传解析 3MF 时同步提取 `declaredMaterials`（`project_settings.config` 的 `filament_type`/`filament_colour`）与 `plateMaterials`（`slice_info.config` 各盘实际用料），随文件元数据持久保存。 |
| [app/lan-monitor.mjs](../app/lan-monitor.mjs) | 修改 | 1. 导出 `inspectLanConfig(env, storedTargets)`：合并 `lan-targets.json` 与 `.env` 中的 `CXPRINT_LAN_DEVICES`，分步返回脱敏校验错误（JSON 格式、IP/序列号/访问码、CA 可读性与 PEM 校验），`ffmpegPath` 默认回退 `'ffmpeg'`。<br>2. `createLanMonitor` 新增 `reloadTargets(nextStoredTargets, printers)` 热重载连接、`testPrinter(printer)` 单机测通（MQTT + 相机）、以及 `onEvent` 回调。<br>3. `formatReport` 补全 `ha-bambulab` 级字段：目标温度（`target`）、双喷嘴激活状态（`nozzles[].active`）、风扇百分比（`partPercent` 等）、打印阶段中文（`stageLabel`）、速度挡位（`speed`）、仓灯与 Wi-Fi（`chamberLight`/`wifiSignal`）、按 AMS 单元分组与 `tray_now` 激活槽位（`amsUnits` / `externalTrays`）、以及 HMS 错误简译（`errors[].description`）。 |

### 2. Connect 供料读回、匹配与任务状态

| 文件 | 变更类型 | 说明与关键符号 |
| --- | --- | --- |
| [app/connect-printer.cs](../app/connect-printer.cs) | 修改 | 1. `Select` 增加可选第 4 参数 `expectedMaterials`（保留 3 参数重载兼容）。<br>2. `ClickMenuItem` 区分 `window-minimized`（`IsIconic`）与 `foreground-unavailable`。<br>3. 抽出 `FindDropdownByName`（`SameName` 匹配）与 `FindSendButton`，消除 `Select` 与 `SendPrepared` 重复。<br>4. 选机确认后通过 `InspectSendButtonState`、`InspectSupplySummary` 和 `TryMatchSupply` 读取发送按钮状态与供料摘要；仅当材质存在唯一匹配槽位时点击选择，若 `mismatch` 或 `ambiguous` 则关闭菜单并安全返回候选。<br>5. 返回格式扩展为 `selected\u001f<actualName>\u001f<sendState>\u001f<supplySummary>\u001f<supplyState>\u001f<supplyChoices>`（兼容只读前两段的调用方）。 |
| [app/send-channel.mjs](../app/send-channel.mjs) | 修改 | 接收 `materials` 并经 `CXPRINT_CONNECT_MATERIALS` 传给 C# 助手；解析并透传 `sendButtonState`、`supplySummary`、`supplyState`、`supplyChoices`，补充 `window-minimized` / `foreground-unavailable` 文案。 |
| [app/jobs.mjs](../app/jobs.mjs) | 修改 | 1. `ACTIVE` 集合与 `observe` 状态映射增加 `prepare`/`slicing` → `preparing`。<br>2. `compareProjectSettings` 在 `connect` 模式下也开启 `includeMaterials: true`，提取 `requiredMaterials`。<br>3. `observe` 优先按 `deviceTaskId` 匹配，其次按 `findLast` 匹配最近同文件交接任务。<br>4. 新增 `onEvent` 回调与 `checkOverdueConnectJobs`：支持发出 `job_started`、`job_overdue_check`（超预计时间每 5 分钟一次）、`job_completed`（含 `photoAvailable`/`photoUrl`）、`job_failed`、`job_cancelled`；`run()` 透传用户在提交弹窗选定的 `selectedMaterials`。 |

### 3. 服务路由、前端 UI 与通知队列

| 文件 | 变更类型 | 说明与关键符号 |
| --- | --- | --- |
| [app/models.mjs](../app/models.mjs) | 新增 | 抽离独立轻量的 `knownModel(name)` 机型映射模块，解除 `server.mjs` 与 `lan-camera.mjs` 对 `bambuddy.mjs` 的静态依赖。 |
| [app/notifications.mjs](../app/notifications.mjs) | 新增 | `createNotificationQueue()`：维护最近 250 条带递增 `id` 游标的脱敏事件队列，汇集任务生命周期与 `filament_alert`/`printer_error`/`device_offline` 设备告警。 |
| [app/server.mjs](../app/server.mjs) | 修改 | 1. 接入 `store.readLanTargets()`、`notifications` 及 `app/models.mjs`（`bambuddy.mjs` 改为仅在 `channel === 'bambuddy'` 时动态导入）。<br>2. `connect` 模式下 `POST /api/printers` 与 `PATCH /api/printers/:id` 同时兼容 `serialNumber`/`serial` 并写入 `lan-targets.json` 热重载监控；接口返回不回显明文凭据。<br>3. 新增 `DELETE /api/printers/:id`（存在活跃任务时返回 HTTP 409；清除设备、模型映射与 `lan-targets.json` 并热重载监控）。<br>4. 优化 `submitJob`（`POST /api/jobs`）：支持提交弹窗直接传 `{ fileId, plate, selectedMaterials }` 并自动记住最近映射，不再强迫用户先单独走一遍手动绑机；按选定料槽优先排序传给 Connect；保留强制 `confirmed === true` 校验与同机型阻塞。<br>5. 新增任务清理/收尾路由：`POST /api/jobs/:id/resolve`（`completed`/`cancelled`）、`DELETE /api/jobs/:id` 与 `POST /api/jobs/clear-history`（支持 `includeStaleHandoffs: true` 一并清理过时/被覆盖的交接记录）。<br>6. 新增启动 `backfillFileMaterials(store)` 自动回填存量 `.3mf` 材质与机型元数据；注册 `/ui-kit.js` 与 `/fleet.js` 静态路由；新增 `/api/monitor/discover`、`POST /api/printers/:id/test-lan`、`GET /api/notifications?after=0`。 |
| [public/index.html](../public/index.html) | 修改 | 重整首页信息架构：移除右上角冗余「打印机」栏与过时 `Bambu Connect 在线提示`，将 `＋ 添加打印机`、`＋ 导入 3MF` 与 `只读大屏` 收口到顶栏；模型库增加 `#model-search` 搜索框；右侧收窄为带 `#clear-finished-jobs` / `#history-toggle-wrap` 的「任务与交接」面板，**让下方打印机监控看板重回首屏主视野**。 |
| [public/ui-kit.js](../public/ui-kit.js) | 新增 | 前端公共 ES 模块：统一词典、DOM/SVG 构造器（`el` / `svgEl`）、整数盘号兼容 `normalizePlates`、耗材辅助函数、弹窗会话生命周期（监听原生 `dialog.close` 事件防 stale 污染）、`showToast` 与 `api()`。 |
| [public/fleet.js](../public/fleet.js) | 新增 | 重写为 `ha-bambulab` 风格硬件卡片组件：`fleetCardViewModel`、`createPrinterIllustrationSvg`（CoreXY Enclosed vs A1/P1P Open-Frame 矢量机型图 + 腔灯/喷头加热/打印高度指示）、`createSpoolSvg`（AMS 立体料卷 + 湿度头 + 供料中脉冲高亮）与视图内相机封面流切换；未配置设备在卡片内直接提供「扫描局域网接入」与「手动填写」；`syncHiddenCardCameras` 在隐藏卡片或删机时自动清理定时器与在途请求；修复空值风扇 `Number(null)===0` 误显 `0%` 问题。 |
| [public/app.js](../public/app.js) | 修改 | 精简为主流程编排模块并彻底对齐后端契约：<br>1. 修复 `buildPrinterPayload` 传 `serialNumber`（原发 `serial`）、`openMapping` 调 `PUT /mappings/:printerId` 与 `{ fileId, plate }`、`openPrint` 使用 `normalizePlates` 兼容整数盘号、强制 `confirmed: true` 勾选且可直接切换同集合多 `.3mf` 文件并提示 `!hasProjectSettings`。<br>2. `openPrinter` 恢复「测试连接与相机」（`test-lan`）并支持「删除打印机」二次确认及 `autoDiscover` 打开即扫；`openImport` 自动回填名字，若 `.3mf` 上传失败自动回滚删掉空模型卡片。<br>3. 任务列表不再对 `handed_to_connect` 伪造「发送到 Connect」按钮（仅 `connectSendTest: true` 才显示「检查并代点发送」），并将超过 30 分钟或已被新任务覆盖的旧 `handed_to_connect` 自动折叠入「历史与过往记录」且支持一键清理。<br>4. 识别 `/monitor` 路径为 `body.is-monitor-view` 纯只读监控大屏视图。 |
| [public/styles.css](../public/styles.css) | 修改 | 添加全局 `[hidden] { display: none !important; }`（修复 `.notice` / `.button` 显式 display 覆盖 `[hidden]` 导致顶部出现只有「重试」的空黄条及空列表仍显示「清理记录」的问题）、`.button` 防换行、合并清理历史双层覆盖样式与废 `.dock*` 类，补充 `workspace-top`、`is-monitor-view` 与 `ha-card` 布局。 |

### 4. CLI、安装脚本与测试

| 文件 | 变更类型 | 说明与关键符号 |
| --- | --- | --- |
| [scripts/diagnose.mjs](../scripts/diagnose.mjs) | 新增 | 只读本机诊断脚本（`npm.cmd run diagnose`），脱敏输出 Node/依赖、Studio/`printer.cer`、Connect 协议与 C# 编译、LAN 配置（含 `lan-targets.json`）、FFmpeg RTSPS 能力及运行中工作台状态。 |
| [scripts/device-monitor.mjs](../scripts/device-monitor.mjs) | 修改 | 新增 `discover` 与 `notifications [游标]` 子命令。 |
| [scripts/setup-windows.ps1](../scripts/setup-windows.ps1) | 修改 | 修复 `dependenciesReady` 检查（校验 `node_modules` 核心包存在，不再因缺少 `.cxprint-runtime/dependencies.sha256` 误报未就绪）；增强官方安装器非 0 退出码排查提示。 |
| [package.json](../package.json) | 修改 | 更新 `check` 与 `test` 脚本列表，新增 `diagnose` 脚本。 |
| 测试文件 | 新增/修改 | 新增 [test/lan-discovery.test.mjs](../test/lan-discovery.test.mjs) 与 [test/frontend.test.mjs](../test/frontend.test.mjs)；扩展 [test/lan-transport.test.mjs](../test/lan-transport.test.mjs)、[test/lan-monitor.test.mjs](../test/lan-monitor.test.mjs)、[app/send-channel.test.mjs](../app/send-channel.test.mjs) 和 [test/demo.test.mjs](../test/demo.test.mjs)。 |

---

## 三、本轮验证结果（已实测 vs 未实测）

### 已通过的验证
- `npm.cmd run check`：通过（覆盖全部新增、拆分及修改后的 `.mjs` / `.js` 文件）。
- `npm.cmd test`：**76 项测试全部通过（0 失败）**，包含：
  - [test/frontend.test.mjs](../test/frontend.test.mjs) 中的 **12 项前端测试**（部分凭据拦截与 `serialNumber` 输出校验、侧栏随监控实时刷新、大写/未知状态防崩溃与 XSS 转义、相机弹窗关闭中止 `fetch` 与 503 透传、扫描关闭/直接 `dialog.close()` 防污染、乱序 `reload()` 竞态丢弃、提交前实机装料不匹配拦截、`ha-bambulab` 矢量卡片渲染与空风扇不误报 `0%`、筛选隐藏停止内嵌相机、二次确认删机、验证 `handed_to_connect` 无虚假按钮与整数盘号/`confirmed` 门禁，以及**前端弹窗代码直连真实回环 `server.mjs` 的添机、绑定映射与任务收尾/清理历史集成测试**）。
  - [test/demo.test.mjs](../test/demo.test.mjs) 新增集成测试：验证启动时 `backfillFileMaterials` 自动回填老 3MF 的 `declaredMaterials` 与 `embeddedModel`、进行中任务删机拦截（HTTP 409）、正常删除同步清理映射与 `lan-targets.json`，以及 `/api/jobs/:id/resolve` + `/api/jobs/clear-history`。
  - 以及全部后端 SSDP、MQTTS、目标温度与 AMS 分组解析、Connect 选机/供料匹配、超期复查等套件。
  - *注：上述测试基于本地回环、轻量 DOM 桩、假 socket/MQTT 客户端和替身注入完成，尚未在真机硬件及真实桌面浏览器视觉下逐项点检。*
- `.\setup-windows.cmd -CheckOnly`：返回 `{"nodeReady":true,"studioReady":true,"connectProtocolReady":true,"dependenciesReady":true}`，退出码 `0`。
- `npm.cmd run diagnose`：通过，本机核对到 Node `v24.15.0`、Bambu Studio 与 PEM `resources/cert/printer.cer`、Connect URI 与 `app/connect-printer.cs` 编译（`csCompiles: true`）、以及 `PATH` 中 `ffmpeg 8.1.1`（`--enable-gnutls`）均已就绪。

### 尚未在真机/现场验证的部分
1. **旧服务重启**：当前本机 `127.0.0.1:4173` 若仍在运行修改前的旧 Node 进程，需重启工作台才能加载新路由与新版前端。
2. **真机局域网只读监控与相机**：本机尚无 `CXPRINT_LAN_DEVICES` 或 `lan-targets.json` 绑定（`X2DOOM` 仍为 `unconfigured`）。需在实机环境测试 SSDP 扫描、MQTTS 8883 握手、X2D RTSPS 取帧与 Handy 共存。
3. **Connect 窗口供料自动匹配实测**：`TryMatchSupply` 基于 `IAccessible` 控件树实现，需在 `Bambu Connect` 真实发送窗口复核实际控件层级（`Grouping` vs `ButtonMenu`、`Ext` / `AMS` 候选项文本格式）并验证唯一匹配与不匹配阻塞。
4. **真机开印到完工闭环**：需用确认空盘的短样件实测 Connect 下发后打印机上报的 `subtask_name` / `gcode_file` 是否命中 `jobs.mjs` 同任务关联，跟踪到 `completed` 并保存完工照片。
5. **跨机型、P7 代点发送与外部 QQ/Harness 消费**：P1P/P1S 跨机型、P7 无人值守焦点边界、`QQ` 机器人轮询 `/api/notifications` 投递图文仍待在真机闭环后单独验收。

---

## 四、对抗性审查后已修复的高危隐患

1. **热重载 CA 证书传递缺失（`lan-monitor.mjs`）**：修复了启动时未配置任何设备导致 `options.ca` 为空、随后通过网页热重载添加设备时 `nextTarget` 未携带 `ca` 而无法建连的问题；并在 `inspectLanConfig` 实现单台设备错误隔离（`invalid_config`），单台配置损坏不再连坐整支车队。
2. **Connect 供料菜单防误点与带病放行（`connect-printer.cs`）**：`TryMatchSupply` 仅在下拉控件文本明确含供料/槽位指示词（`IsSupplyIndicator`）时才会点选，防止误触其他 `chevron_down` 下拉；当发送按钮虽亮起但窗口摘要明显与所需材质族冲突（`HasSupplyConflict`）时改判 `mismatch`；并改用 `Unique` 匹配弹窗防止重叠旧窗误操作。
3. **相机型号识别对齐（`lan-camera.mjs`）**：复用 `knownModel`，兼容带喷嘴后缀的型号字符串（如 `Bambu Lab X2D 0.4 nozzle`）及内部代号（`C12`/`N6`/`O1D`）。
4. **多网卡 SSDP 与并发探测保护（`lan-discovery.mjs`、`server.mjs`）**：遍历全部非内环 IPv4 网卡调用 `setMulticastInterface` 发送探测；为 `POST /api/printers/:id/test-lan` 增加单机并发互斥锁；前端异步回调增加弹窗存活校验。
5. **超期复查文案保留与完工照片目录保障（`jobs.mjs`）**：修复超期状态下后续 MQTT 报文冲掉 5 分钟复查提示的问题；写完工照片前先 `mkdir(..., { recursive: true })`。
6. **Connect 步骤 4 & 5 深度打通（`connect-printer.cs`、`compare-settings.mjs`、`send-channel.mjs`、`scripts/connect-inspect.mjs`）**：
   - 冷启动主窗等待放宽至 `25s`（导入窗 `15s`、预览/发送窗 `12s`），文件路径比对改用规范化 `SamePath` + `WaitFor`。
   - **免重选防清空**：初始选中设备通过 `SameName` 匹配目标设备时，不再点开并重选下拉框，100% 保留既有供料映射。
   - **跨焦点锁前置**：`BringWindowToFront` 在 `Select` 流程恢复最小化窗口，并通过 `AttachThreadInput` + `BringWindowToTop` + `SetForegroundWindow` 解决从浏览器提交后后台拉起 Connect 点击菜单被系统拦截的问题。
   - **供料兜底与监控交叉提示**：`compare-settings.mjs` 在 `slice_info.config` 无 `<filament>` 时从 `filament_type` 提取 `declaredTypes`；`AnyPopupMenu` 兼容 `MenuPopup` 与 `List` 控件；`server.mjs` 把 `lanMonitor` 读到的实机 `trays` 传给 `sendSlicedFile`，在未就绪/不匹配时附带“实机当前装料”提示；新增只读探针 `npm.cmd run connect:inspect`。

---

## 五、后续 Agent 现场接手步骤

1. **重启本地工作台**：关闭旧进程后运行 `npm.cmd run start:live`（或 `.\setup-windows.cmd`），确认 `http://127.0.0.1:4173` 已加载新版代码。
2. **网页直接绑定设备监控**：打开工作台右侧 `X2DOOM` 的「设置」→ 点「扫描局域网设备」（或手填 IP 与序列号）→ 输入打印机屏幕上的 LAN 访问码 → 保存后点「测试连接与相机」，记录返回结果与首次失败点（若有）。
3. **短样件真机闭环**：确认空盘后从模型卡片发起一次短样件打印，观察 Connect 窗口选机、供料自动匹配结果（或阻塞提示），由用户最终发送，跟踪工作台是否依次进入 `preparing` → `printing` → `completed` 并生成完工照片，同时检查 `/api/notifications?after=0`。
4. **实机对照调优**：若发现真实 Connect 窗口的供料下拉控件角色/名称或真实 MQTT 报文中的任务名格式与当前假设有差异，优先调整 [app/connect-printer.cs](../app/connect-printer.cs)（`TryMatchSupply`）和 [app/jobs.mjs](../app/jobs.mjs)（`observe` / `printName`），并把真实脱敏样本补进单元测试。

---

## 六、项目健康度与当前剩余问题

### 本轮已解决的结构臃肿与小缺陷
1. **前端单体拆分与异步生命周期收口**：将原 ~65 KB `public/app.js` 拆分为 `public/ui-kit.js`、`public/fleet.js` 与 `public/app.js` 原生 ES 模块；弹窗会话号（`dialogSessionId`）现在监听原生 `<dialog>` 的 `close` 事件，且 `renderFleet` 筛选隐藏卡片或删机时会自动调用 `syncHiddenCardCameras` / `stopCardCamera` 停止内嵌摄像头定时器与在途 `fetch`。
2. **`styles.css` 历史叠加清理**：合并去除早期双层覆盖与未使用的 `.dock` 等死样式类，与 `public/index.html` DOM 结构对齐。
3. **`bambuddy.mjs` 解耦**：抽离 `app/models.mjs` 仅负责 `knownModel`，主服务在 `connect` 模式下不再无谓引入 `bambuddy.mjs`。
4. **删机接口与老 3MF 材质启动回填**：补齐 `DELETE /api/printers/:id`（含活跃任务 409 拦截、映射与 `lan-targets.json` 清理）及服务端 `backfillFileMaterials(store)`。

### 当前仍存在的问题 / 待现场处理项
1. **必须重启旧服务进程生效**：本机 `127.0.0.1:4173` 若仍在运行修改前的旧进程，需要关闭后重新执行 `npm.cmd run start:live`，才会返回新静态模块、新路由与回填后的 3MF 元数据。
2. **真机硬件与真实浏览器 UI 尚未现场实测**：`X2DOOM` 仍处于 `unconfigured` 未绑监控状态，真实 MQTTS 8883 遥测、RTSPS 实时画面、`Bambu Connect` 实窗选槽下拉树（`connect:inspect` / `TryMatchSupply`）、开印至完工抓拍闭环以及浏览器真实视觉排版（高分屏/窄屏下卡片高度与弹窗交互）均待实机与浏览器手点验证。
3. **非阻塞历史包袱与静态资源**：
   - `public/brand-logo.png` 仍为约 1.22 MB 的未压缩 PNG（可后续离线无损压缩替换）。
   - `app/bambuddy.mjs`、`app/ha-*.mjs`、`app/demo.mjs` 及 `basic-ftp` 仍保留在主仓库中，以便 `test/live.test.mjs`、`app/bambuddy.test.mjs` 与历史对照回归继续运行；待项目不再需要技术对比时再统一剥离归档。
