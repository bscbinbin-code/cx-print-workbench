import { dumpConnectDialog } from '../app/send-channel.mjs';

try {
  const output = await dumpConnectDialog();
  console.log(output);
  if (output === 'window-unavailable') {
    console.error('提示：请先在当前交互式 Windows 桌面打开 Bambu Connect 窗口再运行此探针。');
    process.exitCode = 2;
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
