# 第三方来源

局域网 MQTT 订阅、只读状态请求和 TLS 处理参考 ha-bambulab v2.4.1（提交 `e3c7313`）的 `pybambu/bambu_client.py` 和 `commands.py`。状态解析根据上游 `pybambu/models.py` 的字段映射，用 JavaScript 适配现有 Node 进程。完整 Python 集成中含 HA 平台类型、事件、调度及云服务依赖，直接搬迁会扩大部署范围。 [MQTT 参考](https://github.com/greghesp/ha-bambulab/blob/v2.4.1/custom_components/bambu_lab/pybambu/bambu_client.py) · [状态解析参考](https://github.com/greghesp/ha-bambulab/blob/main/custom_components/bambu_lab/pybambu/models.py)

上游版权与 MIT 许可全文保存在 [源码随附声明](../app/lan-camera.NOTICE.md)。本地使用 MQTT.js 处理协议。RTSPS 使用用户安装的 FFmpeg 程序，其 TLS 实现要求见随附声明，工作台包不附带 FFmpeg。
