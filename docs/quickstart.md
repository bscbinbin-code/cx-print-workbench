# 验证版启动与实机测试

## 启动

1. 准备 Node.js 24 或更新版本。把 `.env.example` 复制为 `.env`。
2. 在 `.env` 设置 `CXPRINT_SLICER`，指向本机 `bambu-studio.exe`。路径含空格时加引号。
3. 在仓库根目录运行 `npm start`，打开 `http://127.0.0.1:4173`。
4. 页面标题栏显示当前发单通道。测试另一条通道时，先更新 `.env` 再重启服务。

## 用真实项目文件试切片

在 Bambu Studio 保存一份含机型、喷嘴和工艺设置的短时单盘 3MF。仓库的 `field/samples/short-single-plate.3mf` 用于自动化测试。

只装了 Bambu Studio 的电脑可以直接运行预检。它用网页同款规则检查机型、喷嘴、工艺预设、所选打印盘、缩略图和预计时间，并将产物与报告写到 `field/work/`。

```powershell
node --env-file-if-exists=.env scripts/field-precheck.mjs --input "<项目 3MF 的路径>" --plate 1
```

## 第一次用 Bambu Connect 试打

1. 在同一台 Windows 电脑安装 Bambu Connect，登录后确认设备页能看到目标机。本机目标为 `X2DOOM`（X2D）。默认使用 `CXPRINT_CHANNEL=connect`，Connect 可以在打开工作台时保持关闭。
2. 导入为目标机保存的短时单盘项目 3MF，并把它绑定到该打印机和盘号。已有绑定时直接用模型卡片选机。确认空盘后，点击一次「切片并打开 Connect」。
3. 工作台自动检查导入入口、切片并核对产物。切片可从任务栏下载，也保存在 `data/live/slices/<任务 ID>/`。网页显示「已请求 Connect 导入」时，检查客户端是否弹出本次文件的导入窗口。
4. 在 Connect 确认导入，核对目标设备在线且可用，以及文件、盘号、耗材和预计时间，然后发送。看到指定设备实际开始打印，才算首次送印通过。按 [实机验收表](field-validation.md) 记录结果。

网页显示的是本地交接状态，设备在线和任务进度由 Connect 显示。若无弹窗，先检查 Connect 是否已有这次导入。需要手动打开时，从原任务下载产物，无需重新切片或再次提交。

## 用 Bambuddy 验证网页定向开印与状态回读

1. 在 `.env` 设置 `CXPRINT_CHANNEL=bambuddy`、`BAMBUDDY_URL`，以及启用认证时的 `BAMBUDDY_API_KEY`。测试基线为 [Bambuddy v1.3.2](pinned-bambuddy.md)。密钥需能读取设备状态、上传文件和提交队列。
2. 在 Bambuddy 添加试验设备，使其在线、空闲并允许局域网打印。网络模式、清盘确认与队列审核按试验设备当前配置处理。切片仍由本机 Studio 命令行完成。
3. 在网页为同一模型绑定两台设备各自的源 3MF 和打印盘。确认目标设备空盘，选择其中一台并提交一次。核对队列目标、文件和盘号，确认设备真实开印，以及另一台未收到这单。
4. 等这单结束，核对网页和目标设备的结果。更换目标复测，再按 [实机验收表](field-validation.md) 记录版本、机型、固件和首个失败步骤。

如需跳过网页单独验证文件进入 Bambuddy 队列，可在预检通过、现场确认设备可试打后，向明确的设备 ID 提交一次。网页试打和独立命令是两次提交，单轮选择其中一个入口。

```powershell
node --env-file-if-exists=.env scripts/field-send.mjs --printer-id "<Bambuddy 中的打印机 ID>"
```
