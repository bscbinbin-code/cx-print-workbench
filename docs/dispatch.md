# 进度与交接

当前基线为 DDY 基础版 `0.2.0-alpha.1`。默认以模拟数据运行，可交给现场按[启动与实机验收](quickstart.md)验证。目标是独立本地单页和单次打印闭环。

| 工作 | 当前证据 | 现场下一步 |
| --- | --- | --- |
| 本地页面和任务记录 | 演示可验证模型管理、原始 3MF 导入、按物理设备和打印盘绑定、提交、开印进度、结果与重启后查看。 | 按同样流程换用真实文件和设备。 |
| 原参数切片 | Bambuddy v1.3.2 的 API 入口和响应已接入。模拟接口验证原文件上传与要求保留内嵌设置。原参数切片的实际产物仍缺现场证据。 | 核对切片服务健康和原配置，验证喷嘴、工艺与打印盘。与 [Issue #2](https://github.com/bscbinbin-code/qq-bambu-harness-demo/issues/2) 对齐。 |
| 指定设备开印 | 已联调目标机队列、实际开印确认、同一任务状态，以及不明发单时避免重复。旧 H2D/X2D 记录仅验证了读取状态。 | 从预切片发单开始，再用原始 3MF 做完整复测。见 [Issue #1](https://github.com/bscbinbin-code/qq-bambu-harness-demo/issues/1)。 |
| 摄像头、远程接入 | 后续验证 | 本地实机通过后再验证抓拍、保留云连接时的组合及异地访问。 |
| QQ | 后移 | 在目标会话测试两次主动图文，见历史 [Issue #3](https://github.com/bscbinbin-code/qq-bambu-harness-demo/issues/3)。 |

以前的两轮打印、清盘后续打和 QQ 查询原型见[历史说明](../legacy/README.md)。现场测试使用[实机模板](../.github/ISSUE_TEMPLATE/bambuddy-validation.md)，填入版本、首个失败步骤和证据。GitHub 旧 Issue 可沿用作交接，口径以新版现场验收为准。
