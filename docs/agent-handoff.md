# 开发交接

部署公测包时执行 [Windows 公测部署](quickstart.md) 中的 Agent 命令。仓库 ZIP 和 Git 检出使用同一套脚本，最终以 `/api/health` 和 `/api/dashboard` 返回为准。

从[项目进度](../PROJECT_CONTEXT.md)了解证据，按[快速启动](quickstart.md)进入新路线。生产打印由 Studio CLI 切片、Connect 官方确认。现有网页继续使用独立本地设备服务。

P0–P7 的工作项和阻塞见[路线验收](route-validation.md)。送印侧优先用现有 `app/connect-printer.cs` 的 `IAccessible` 路线，复现重选设备后供料映射清空，核对实际候选材质和发送按钮状态。先用正确装料的短样件验证准备步骤，再按[实机验收](field-validation.md)取得同一任务的开印证据。把官方强制确认、普通界面操作和设备回执分别记录。 [P7 实测](connect-ui-validation.md)

监控侧对 A1/P1 和 X2D/H2D 代表固件分别验证遥测及相机，记录版本、云模式、实际可用字段和首个失败点。

QQ 和外部 Harness 留到后续。开发运行 `npm.cmd run check` 和 `npm.cmd test`。
