# 技术架构

朋友的 Windows 电脑运行 Harness、QQ 插件和 MCP 服务，连接同一局域网的打印机。

```text
QQ 私聊 → 腾讯 dsh-qqbot → DeepSeek Harness MCP 客户端
         → 本项目的只读 MCP 入口 → 上游 bambu-printer-mcp → 局域网打印机

朋友在 Windows 上操作 MCP Inspector → 上游 bambu-printer-mcp → 现场确认后启动样件
```

[QQ 适配器](../scripts/qq-mcp.mjs) 只暴露无参数的 `counterpart_self_check` 和 `counterpart_print_progress`。它从启动时的本机配置取得设备参数，用官方 MCP SDK 转发查询。设备通信由原版 `bambu-printer-mcp` 完成。本地的 `npm.cmd run status` 与 QQ 走同一个适配器。

[QQ profile 模板](../config/qqbot.profile.yml) 配置私聊白名单、独立工作目录和状态回复规则。扫码后腾讯插件更新自己的 profile 文件。[Harness 配置补丁](../config/cordis.qq.patch.yml) 禁用通用命令和文件工具，并挂载打印机 MCP。试用时核对实际会话权限以及未授权账号的访问结果。
