import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const client = new Client({ name: 'qq-bambu-verify', version: '0.1.0' });
try {
  await client.connect(new StdioClientTransport({
    command: process.execPath,
    args: [fileURLToPath(new URL('./qq-mcp.mjs', import.meta.url))],
    stderr: 'inherit',
  }));
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map(tool => tool.name).sort(), [
    'counterpart_print_progress',
    'counterpart_self_check',
  ]);
  const result = await client.callTool({ name: 'counterpart_self_check' });
  assert.equal(result.isError ?? false, false);
  assert.equal(result.structuredContent?.ok, true, '上游 Bambu MCP 自检失败');
  await assert.rejects(client.callTool({ name: 'print_3mf' }), { code: -32602 });
  await assert.rejects(client.callTool({
    name: 'counterpart_print_progress',
    arguments: { host: '127.0.0.1' },
  }), { code: -32602 });
  await assert.rejects(client.callTool({ name: 'counterpart_print_progress' }), {
    code: -32602,
    message: /缺少本机打印机设置/,
  });
  console.log('通过：MCP 启动、工具发现、上游自检、拒绝写操作及目标覆盖（未连接 QQ 或打印机）。');
} finally {
  await client.close();
}
