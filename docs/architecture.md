# 技术架构

```text
独立本地网页
  模型集合 · 导入和映射 · 选机确认 · 任务状态
        ↓
本地应用后端
  找到这台机器绑定的原始 3MF · 核对切片产物 · 记录任务
        ↓
Bambu Studio 命令行
  只用 3MF 里已保存的参数切片并导出
        ↓
Bambu Connect
  按需打开并请求导入。用户在客户端核对设备并确认发送
```

## 职责与数据

| 层 | 负责内容 |
| --- | --- |
| 独立前端 | 模型库、打印机配置、文件与设备的对应关系、提交与状态展示 |
| 项目后端 | 保存逻辑归组和打印机映射。以模型 ID 与物理打印机 ID 解析源 3MF，记录本地任务 ID、目标设备、源文件、上游任务关联、时间和结果。处理重复提交，并返回后台状态。 |
| Bambu Studio 命令行 | 读取原始 3MF 并导出切片文件。不负责上传和开印。 |
| 后续通知 | 抓拍结果绑定本次打印。QQ 作为后台通知通道，开印和完成通知与打印任务状态分别记录。 |

前端使用 HTML、CSS 和原生 JavaScript，只访问本地 Node.js 服务。模型绑定和任务保存在 JSON，3MF 字节存入本地数据目录。后端区分 Connect 和显式启用的 Bambuddy 通道。

## 分段验证执行路径

1. **切片。** 调用本机 Bambu Studio 命令行，参数只有 `--slice`、`--export-3mf`、`--outputdir`、`--debug` 和原始文件。不另换机型、耗材或工艺。产物要能被官方软件导入，机型、喷嘴、工艺、打印盘、缩略图和预计时间与原文件对得上。对不上就停止。
2. **交接与发单。** Connect 模式下，网页检查 Windows 导入入口，切片通过后请求导入。Connect 的公开入口接受文件路径、名称和协议版本。用户在窗口核对目标机与打印盘并确认发送。Bambuddy 只有显式启用时才接收已切好的文件。
3. **状态。** 确认打印机开始本次任务，保存可用于追踪的设备任务标识或等价证据。设备状态与当前任务关联后才更新结果。倒计时只负责触发查询，仍运行就每五分钟查一次。状态不明时提示用户，避免重发同一任务。
4. **摄像头与远程访问。** 先完成本地打印闭环，再测目标机型的完工取景。本地取流与保留云连接的组合可参考 ha-bambulab。异地访问另行验证远程浏览器到本地后台的安全连接。

[Bambuddy 后台切片](https://wiki.bambuddy.cool/features/slicer-api/) · [Slicer Pipelines](https://wiki.bambuddy.cool/features/slicer-pipelines/) · [Bambu Connect](https://blog.bambulab.com/updates-and-third-party-integration-with-bambu-connect/) · [ha-bambulab](https://docs.page/greghesp/ha-bambulab/setup) · [pywinauto](https://github.com/pywinauto/pywinauto)
