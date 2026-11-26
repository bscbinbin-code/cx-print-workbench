import { createRequire } from 'node:module';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ErrorCode, ListToolsRequestSchema, McpError } from '@modelcontextprotocol/sdk/types.js';

const require = createRequire(import.meta.url);
const allowedTools = new Map([
  ['counterpart_self_check', '检查本地 Bambu MCP 的版本和依赖，无需打印机。'],
  ['counterpart_print_progress', '读取预先配置的拓竹打印机状态和当前任务。'],
]);
const inputSchema = { type: 'object', properties: {}, additionalProperties: false };

const printerEnv = {};
for (const name of ['PRINTER_HOST', 'BAMBU_MODEL', 'BAMBU_SERIAL', 'BAMBU_TOKEN']) {
  if (process.env[name]) printerEnv[name] = process.env[name];
}

const upstream = new Client({ name: 'qq-bambu-upstream', version: '0.1.0' });
await upstream.connect(new StdioClientTransport({
  command: process.execPath,
  args: [require.resolve('bambu-printer-mcp')],
  env: printerEnv,
}));

const server = new Server(
  { name: 'qq-bambu-readonly', version: '0.1.0' },
  { capabilities: { tools: {} } },
);
server.onclose = () => void upstream.close();

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: Array.from(allowedTools, ([name, description]) => ({
    name,
    description,
    inputSchema,
    annotations: { readOnlyHint: true, destructiveHint: false },
  })),
}));

server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
  if (!allowedTools.has(params.name) || Object.keys(params.arguments ?? {}).length > 0) {
    throw new McpError(ErrorCode.InvalidParams, '此 MCP 只接受无参数的已授权查询工具。');
  }
  if (params.name === 'counterpart_self_check') {
    return upstream.callTool({ name: params.name, arguments: {} });
  }
  if (Object.keys(printerEnv).length !== 4) {
    throw new McpError(ErrorCode.InvalidParams, '缺少本机打印机设置，请先配置型号、IP、序列号和 LAN 访问码。');
  }
  return upstream.callTool({
    name: params.name,
    arguments: {
      host: printerEnv.PRINTER_HOST,
      bambu_model: printerEnv.BAMBU_MODEL,
      bambu_serial: printerEnv.BAMBU_SERIAL,
      bambu_token: printerEnv.BAMBU_TOKEN,
    },
  });
});

await server.connect(new StdioServerTransport());
