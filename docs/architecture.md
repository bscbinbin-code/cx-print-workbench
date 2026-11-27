# 技术架构

```text
独立本地网页
  模型集合 · 导入和映射 · 选机确认 · 任务状态
        ↓
本地应用后端
  保存关联与任务 · 匹配原 3MF · 提交和查询设备任务
        ↓
经验证的执行通道
  后台切片 → 指定设备上传并启动 → 该任务的状态回读
```

## 职责与数据

| 层 | 负责内容 |
| --- | --- |
| 独立前端 | 模型库、打印机配置、文件与设备的对应关系、提交与状态展示 |
| 项目后端 | 保存逻辑归组和打印机映射。以模型 ID 与物理打印机 ID 解析源 3MF，记录本地任务 ID、目标设备、源文件、上游任务关联、时间和结果。处理重复提交，并返回后台状态。 |
| Bambuddy 候选能力 | 文件库、直接文件切片或切片服务、队列、设备状态。完工抓拍与 Webhook 待后续阶段接入。 |
| 后续通知 | 抓拍结果绑定本次打印。QQ 作为后台通知通道，开印和完成通知与打印任务状态分别记录。 |

前端只调用项目的模型、设备、提交和任务查询功能。打印路径依赖 Bambuddy API、官方客户端或其他已验证通道时，由后端处理其差异。数据持久化位置和 UI 技术栈在实现选型时确定。

## 分段验证执行路径

1. **切片。** 首选 Bambuddy 文件切片 API 的 `use_embedded_settings`。该选项本机 v1.3.2 的 OpenAPI 可见，须用现场项目 3MF 和实际切片服务对照参数及产物。普通 Slicer Pipeline 可能套用自己的机型、工艺、耗材和板型预设。只有验证保持原预设后才用于首版流程。
2. **发单。** 优先以 Bambuddy 受支持的局域网模式在目标设备验证上传和自动开印。保留 Bambu Cloud 的路线独立验证 Bambu Connect 的公开交接、选机、上传、启动及回执。公开路径不足时，再实测 pywinauto 能否稳定操作官方客户端。
3. **状态。** 确认打印机开始本次任务，保存可用于追踪的设备任务标识或等价证据。设备状态与当前任务关联后才更新结果。倒计时只负责触发查询，仍运行就每五分钟查一次。状态不明时提示用户，避免重发同一任务。
4. **摄像头与远程访问。** 先完成本地打印闭环，再测目标机型的完工取景。本地取流与保留云连接的组合可参考 ha-bambulab。异地访问另行验证远程浏览器到本地后台的安全连接。

[Bambuddy 后台切片](https://wiki.bambuddy.cool/features/slicer-api/) · [Slicer Pipelines](https://wiki.bambuddy.cool/features/slicer-pipelines/) · [Bambu Connect](https://blog.bambulab.com/updates-and-third-party-integration-with-bambu-connect/) · [ha-bambulab](https://docs.page/greghesp/ha-bambulab/setup) · [pywinauto](https://github.com/pywinauto/pywinauto)
