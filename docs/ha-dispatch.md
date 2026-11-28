> 历史方案。当前生产送印采用 [Bambu Connect](quickstart.md)。

# ha-bambulab 局域网送印

首验从工作台模型卡片选择实体机，确认空盘后提交一次，直到该机显示并运行本次打印。Home Assistant（HA）负责运行 ha-bambulab 集成。打印机平时连接拓竹云、Studio 及既有局域网状态查询均可独立于 HA 使用。先确认目标固件在当前网络模式下允许第三方控制；要求签名的固件会阻止 HA 控制动作。记录现场限制再决定发单路线。[上游开印动作](https://docs.page/greghesp/ha-bambulab/actions)

## 配置试打设备

1. 在 HA 中按[上游配置](https://docs.page/greghesp/ha-bambulab/setup)绑定实体机，保留云连接并启用直接连接打印机 MQTT。检查目标机的打印状态、MQTT 连接模式、任务名、序列号和 IP 实体。若有 Hybrid MQTT control blocked 诊断实体，一起启用并绑定。模板 API 用来读回这些实体所属的设备和当前值，需要有模板 API 权限的本地 HA 令牌。
2. 从工作台添加打印机，导入项目并绑定盘号。在本地 `/api/dashboard` 的 `models[].mappings` 找到该机的 printerId、fileId 和 plate。沿用已有绑定。按源文件与盘号登记实际供料，核对喷嘴对应的 AMS、切片耗材编号（从 1 开始）、料槽实体及上游动作使用的槽号（从 0 开始）。单种外置供料将 slot 写为字符串 `external`。程序在上传前后读取装料材质和颜色。换接喷嘴或改动供料路径时更新绑定。
3. 在本机忽略的 `.env` 填入下面配置，重启工作台。HA_PRINT_STATUS 可沿用监控配置。HA_FTPS_CA 指向 Studio 安装目录内的 `resources/cert/printer.cer`（PEM 证书）。本机服务按照 HA 报告的 IP 连接，以机器序列号校验证书。凭据仅保存在本机。

```dotenv
CXPRINT_CHANNEL=ha-bambulab
HA_URL=http://homeassistant.local:8123
HA_TOKEN=<本机填写>
HA_FTPS_CA="F:/bambustudio/Bambu Studio/resources/cert/printer.cer"
HA_PRINT_STATUS='{"工作台打印机ID":{"status":"sensor.example_print_status","connection":"sensor.example_mqtt_connection_mode"}}'
HA_PRINT_TARGETS='{"工作台打印机ID":{"serial":"sensor.example_serial_number","ip":"sensor.example_ip_address","task":"sensor.example_task_name","blocked":"binary_sensor.example_hybrid_mqtt_control_blocked","accessCode":"本机填写","plates":{"源文件ID/1":[{"filament":2,"entity":"sensor.example_ams_tray_1","slot":0}]}}}'
```

## 验收与现场证据

- 空盘确认后从网页提交短时样件。程序继承 3MF 预设，用本次任务的唯一文件名经 FTPS 流式上传到目标机存储根目录，读回远端字节数，再请求 HA 执行 `bambu_lab.print_project_file`，传入实体设备 ID、相对文件路径、盘号及供料选项。
- 切片、上传、HA 动作响应和设备实际运行逐项记录。只有目标机的任务名与本次文件对应，才更新打印状态。记录设备屏幕、实际人工操作、机型、固件及云连接状态。换到第二台同型号机器复测，确认仅选中的机器收到任务。
- 短样件验证通过后，用真实的大型任务记录源文件大小、切片大小、上传时长、远端大小及开印结果。当前原始 3MF 网页导入上限为 100 MiB，上传阶段从切片文件流式读取。更大原始工程的导入和切片内存占用待验证。
- 上游返回控制受限时记录原因，上传中断时保留本地切片，开印回执不清楚时用原任务核对机器。下一阶段验收摄像头、完工抓拍与 QQ，以及从外网登录只读监控页观察原版动画。
