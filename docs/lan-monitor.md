# 本地设备监控与验收

工作台直接通过局域网读取打印状态。保持打印机当前的官方云设置，Windows 本地 Node.js 服务负责读取、归一化和分发。网页和 Agent 使用同一只读接口。

## 配置

1. 从网页登记每台实体机，使用其在 Bambu Connect 中的唯一显示名与确切机型。通过本机 `GET /api/dashboard` 找到工作台设备 ID。
2. 将对应的局域网 IP、序列号与 Access Code 填入本机忽略的 `.env`。同一序列号只绑定一个工作台 ID。信任证书可从 Studio 安装目录的 `resources/cert/printer.cer` 起步，旧机型证书链需要现场核对。HTTPS/TLS 使用可信 CA 和序列号核验。以下值均为占位。

```dotenv
CXPRINT_CHANNEL=connect
CXPRINT_LAN_CA="C:/path/to/bambu-printer-ca.pem"
CXPRINT_LAN_DEVICES='{"设备ID":{"host":"192.0.2.10","serial":"REPLACE001","accessCode":"本机填写","camera":true}}'
# X2D/H2D 等 RTSPS 型号需要 FFmpeg 8.1+ 的 GnuTLS 构建
# CXPRINT_CAMERA_FFMPEG="C:/path/to/ffmpeg.exe"
```

每次订阅成功后最多发出一次只读 `pushall` 状态请求。状态报告可局部更新，服务保留同一次连接的前值，连接掉线后撤下旧读数。按上游格式读取 AMS、温度、风扇、层数、剩余时间与 HMS。字段缺失时留空。现阶段保留风扇原始档位和异常代码。

Connect 能导入文件时，监控仍可能显示 `unconfigured`。在看板取得当前目标机的有效报文后，才能把开印与本次任务关联。 [当前验收进度](../PROJECT_CONTEXT.md)

## REST 与 CLI

默认仅监听 `127.0.0.1:4173`。网页和 DeepSeek Harness 可使用以下 API。Agent 的外部运行器接线另行验证。

| 方法 | 用途 |
| --- | --- |
| GET `/api/monitor` | 车队清单、`states`、`details` |
| GET `/api/printers/:id/status` | 逐机状态、观测时间、运行数据及异常代码 |
| GET `/api/monitor/events?after=0` | 最近事件，游标为响应中的事件 ID。每次进程启动重新计数，当前保留最近 250 条 |
| GET `/api/printers/:id/camera` | 新鲜图像与 `X-CX-Captured-At`；取帧失败返回 503 |
| POST `/api/jobs` | 工作台现有提交接口。传已绑定的模型和设备 ID、确认空盘、提交编号。用户在 Connect 完成最终发送 |

```powershell
npm.cmd run monitor -- list
npm.cmd run monitor -- status <设备ID>
npm.cmd run monitor -- events 0
npm.cmd run monitor -- snapshot <设备ID> --out snapshot.jpg
```

事件包括开印、完工、失败、取消、AMS 异常、设备异常及离线。事件由本地后端判定。浏览器截图和 CLI 使用同一取帧入口。时间为后端从实时连接收到画面的时间。载入旧画面失败时显示不可用。摄像头独立验收，基础数据仍可在摄像头不可用时使用。

## 实机验收

- 先选 A1/P1 与 X2D/H2D 各一台。记录固件、工作台版本、云模式、证书结果和实际可见字段。保持 Handy 在线，比较空闲、Studio 发起的打印、暂停、异常和断连。对同型号两台机器分别核对。
- 相机独立复核 A1/P1 的 TLS JPEG 和 X2D/H2D 的 RTSPS。新机型按上游要求启用「局域网模式实况」。记录收到的帧、采集时间、失败状态及 Handy 同时可用的证据。缓存旧帧不算通过。
- 最后从网页提交一个短样件。Connect 窗口核对目标机、盘号和料槽，用户最终发送。只在设备报告中匹配本次唯一文件名或已绑定设备任务 ID 后更新工作台任务。缺少可关联字段时，保留交接记录。
- 真机材料仅记录脱敏型号、固件、功能结果。 [上游设备实体](https://docs.page/greghesp/ha-bambulab/entities) · [验收任务](route-validation.md)
