# 历史记录 · 桌面循环打印操作卡

当前首版的操作与验收见[产品目标](../../docs/goals.md)。以下步骤供复现旧方案。

1. 按[历史版本基线](../../docs/pinned-bambuddy.md)核对 SHA256 并安装 Bambuddy。已安装同版本时直接打开。
2. 把 [bambuddy.url](field/bambuddy.url) 复制到桌面，双击打开 `http://localhost:8000`。也可从仓库运行 `pwsh -NoProfile -File legacy/desktop-loop/scripts/install-desktop-shortcut.ps1` 安装。已有同名且目标不同的快捷方式时，先重命名它。
3. 在 Settings → Workflow → Queue & Dispatch 打开 Require plate-clear confirmation。新安装默认关闭。
4. 在打印对话框确认 Quantity 能填 2。在无打印机的电脑上，无法打开这一步时记录原因。
5. 真机试打和结果回填见[现场验收](field-validation.md)。

用安装包运行 `pwsh -NoProfile -File legacy/desktop-loop/scripts/preflight.ps1 -Installer <安装包路径>`，检查 SHA256、本机 Bambuddy 版本和快捷方式指向。
