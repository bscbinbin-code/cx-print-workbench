# 技术决策

- 官方控制采用 Bambu Studio CLI + Bambu Connect。切片与交接由工作台完成，当前由用户在官方软件完成发送。
- P7 优先验证 `IAccessible` 能否完成选机后的供料核对及普通发送。只有确认实际装料、目标机、一次授权及同任务开印回读后，才评估纳入正式流程。官方强制确认继续执行。 [P7 实测](connect-ui-validation.md)
- 独立监控在 Windows Node 服务直接运行。复用 ha-bambulab 的协议及解析行为，保留上游许可证。
- 网页、REST、CLI 共用规范状态。基础监控与相机分开验收，打印进度需绑定同一实体机任务。
- 旧 HA REST、FTPS、Bambuddy 保留为实验历史。生产入口使用 Connect。QQ 和外部 Harness 后续接入。 [验收记录](route-validation.md)
