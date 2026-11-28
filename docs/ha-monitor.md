> 历史方案。Windows 当前入口见[直连监控](lan-monitor.md)。

# ha-bambulab 局域网监控

工作台首页和 `/monitor` 读取同一套设备状态。每五秒通过 Home Assistant 的只读 `GET /api/states` 获取一次状态快照，后端只把已绑定打印机的看板字段发给网页。打印中可查看进度、预计剩余时间、层数、文件、喷嘴和热床温度、料槽，以及摄像头。读取不依赖 Connect 或工作台是否提交过任务。设备忙闲也不能单独证明工作台某单已开始。 [HA 状态 API](https://contributors.home-assistant.io/core/internals/rest-api/#get-apistates) · [ha-bambulab 实体一览](https://docs.page/greghesp/ha-bambulab/entities)

## 真机接入

1. 在同一局域网的 Home Assistant 安装 ha-bambulab 并添加设备。保留拓竹云时，填写打印机的局域网地址及访问码，启用直接连接打印机 MQTT。确认 HA 的 MQTT connection mode 显示 Local。 [上游配置](https://docs.page/greghesp/ha-bambulab/setup)
2. 在工作台登记设备。从本机 `/api/dashboard` 读取 `printers[].id`，在 HA 开发者工具核对每台机器的实体 ID。同型号设备按实体机分别绑定。建议启用 Online 诊断实体，便于区分断连与上游保留的旧状态。
3. 在本机忽略的 `.env` 填写 HA 地址、令牌及实体映射，重启工作台。连接模式和打印状态用于确认局域网读数，其他字段可按机型配置。下方示例中的名字均需用实际实体替换。

```dotenv
HA_URL=http://homeassistant.local:8123
HA_TOKEN=本地填写访问令牌
HA_PRINT_STATUS='{"工作台打印机ID":{"status":"sensor.example_print_status","connection":"sensor.example_mqtt_connection_mode","online":"binary_sensor.example_online","task":"sensor.example_task_name","progress":"sensor.example_print_progress","remaining":"sensor.example_remaining_time","currentLayer":"sensor.example_current_layer","totalLayers":"sensor.example_total_layer_count","nozzle":"sensor.example_nozzle_temperature","bed":"sensor.example_bed_temperature","printError":"binary_sensor.example_print_error","trays":[{"label":"A1","entity":"sensor.example_ams_tray_1"},{"label":"外置","entity":"sensor.example_external_spool"}]}}'
HA_PRINT_CAMERAS='{"工作台打印机ID":"camera.example_chamber"}'
```

`nozzle` 在双喷嘴机器上可绑定活动喷嘴温度。只需监控时使用可读取对应实体的 HA 令牌。摄像头由工作台代理，预览打开后约每 1.5 秒取一帧。X2D 按上游说明启用 LAN Only Liveview 后验收保留云连接的摄像头。HA 发单通道用同一实体的进度和剩余时间更新已确认的同一任务。 [上游摄像头说明](https://docs.page/greghesp/ha-bambulab/entities#cameras) · [发单配置](ha-dispatch.md)

## 实机验收

- 先用一台已经在打印的机器和一台空闲机器。逐台对照 HA 和工作台，检查设备、任务、进度、剩余时间、层数、温度和料槽。用 Studio 发起的任务也应出现。
- 打开两台设备的摄像头核对各自画面。离线或读取失败时，页面应撤下陈旧进度与动画，保留设备卡片和原因。相机取帧失败时隐藏旧画面。
- 独立验收 FTPS、HA 开印权限和目标机开印证据。只有已追踪到同一任务并收到完工结果，才为该工作台任务保存照片。
- 当前工作台用内置示意动画。上游原版卡片随 ha-bambulab 提供，用于 HA 仪表盘。原版卡片移植以及从外网登录只读看板的实机验收仍待完成。 [上游卡片](https://docs.page/greghesp/ha-bambulab/frontend) · [演示](simulation.md)
