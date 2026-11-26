import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const client = new Client({ name: 'qq-bambu-local-status', version: '0.1.0' });
try {
  await client.connect(new StdioClientTransport({
    command: process.execPath,
    args: [fileURLToPath(new URL('./qq-mcp.mjs', import.meta.url))],
    env: {
      PRINTER_HOST: process.env.PRINTER_HOST ?? '',
      BAMBU_MODEL: process.env.BAMBU_MODEL ?? '',
      BAMBU_SERIAL: process.env.BAMBU_SERIAL ?? '',
      BAMBU_TOKEN: process.env.BAMBU_TOKEN ?? '',
    },
  }));
  const result = await client.callTool({ name: 'counterpart_print_progress' });
  if (result.isError || !result.structuredContent?.state) {
    throw new Error('上游 MCP 未返回有效的状态，请检查本机配置和 MCP 日志。');
  }
  console.log(JSON.stringify(result.structuredContent, null, 2));
  if (result.structuredContent.state === 'offline') {
    console.error('未收到打印机状态。请核对局域网连接、地址和 LAN 访问码。');
    process.exitCode = 1;
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  await client.close();
}
