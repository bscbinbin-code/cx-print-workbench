# 技术决策

- 官方控制采用 Bambu Studio CLI + Bambu Connect。切片与交接由工作台完成，当前由用户在官方软件完成发送。
- P7 优先验证 `IAccessible` 能否完成选机后的供料核对及普通发送。只有确认实际装料、目标机、一次授权及同任务开印回读后，才评估纳入正式流程。官方强制确认继续执行。 [P7 实测](connect-ui-validation.md)
- 独立监控在 Windows Node 服务直接运行。复用 ha-bambulab 的协议及解析行为，保留上游许可证。
- 网页、REST、CLI 共用规范状态。基础监控与相机分开验收，打印进度需绑定同一实体机任务。
- 旧 HA REST、FTPS、Bambuddy 保留为实验历史。生产入口使用 Connect。QQ 和外部 Harness 后续接入。 [验收记录](route-validation.md)
- P1P 与 P1S 视为可互换。两者运动结构和打印尺寸一致，差异在辅助风扇与腔体温控，对应指令在另一方会被忽略。互换时任务栏写明差异并提示 Connect 可能报机型不一致，其他机型仍按不匹配拦截。若现场出现首层、风扇或腔温异常，收回该例外。
- 设备名列表改为可选：Bambu Connect 的设备名在加密存储里，Studio 不保存名称，局域网报文只有 model_id。做法是读本机 Connect 的登录态（DPAPI 解存储密钥 + AES-GCM 解 token）后调用拓竹云只读设备列表，全程在内存里，不落盘、不进日志；Connect 未登录时退回手动输入。若拓竹调整存储格式或接口，这段会失效并提示重新登录 Connect。
