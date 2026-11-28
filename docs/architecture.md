# 混合架构

| 组件 | 职责 |
| --- | --- |
| 网页与 Agent | 保留模型、实体机绑定、任务与看板。网页和 Agent 使用同一监控 REST/CLI。 |
| 官方打印 | Studio CLI 按原 3MF 设置切片。校验通过后通过官方 URI 移交 Bambu Connect，尽量读回目标机，用户完成最终发送。 |
| 独立数据服务 | `lan-transport.mjs` 在局域网接收目标实体机报文，`lan-monitor.mjs` 合并状态、生成规范数据与事件。 |
| 独立相机 | `lan-camera.mjs` 按机型获取新帧，返回后端收到帧的时间。 |
| 同任务关联 | `jobs.mjs` 在同一物理机回报本次唯一文件名时建立关联，有设备任务 ID 后按该 ID 更新，完工时尝试保存照片。 |

P7 在现有 `IAccessible` 预选助手上验证界面操作。供料核对须发生在选机后，因为 Connect 重选设备可能清空映射。候选助手应回读本次文件、真实目标、候选材质和发送控件状态。普通发送能否封装为本地 CLI/API，取决于同任务实机验证及官方确认边界。 [P7 验证](connect-ui-validation.md)

服务在 Windows 本机运行，打印机保持官方云和 Handy 连接。IP、序列号和 Access Code 由后端从本机忽略的配置读取。历史 HA REST、FTPS 和 Bambuddy 实验作为验证材料保留。 [接口与启动](lan-monitor.md) · [许可](third-party.md) · [验收](route-validation.md)
