import 'dotenv/config';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { getDb } from '../db.js';
import { createMyTasksMcpServer } from './server.js';

async function main() {
  // Initialize SQLite database before accepting MCP requests
  getDb();
  const server = createMyTasksMcpServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error('[my-tasks MCP] stdio server ready');
}

main().catch((err) => {
  console.error('[my-tasks MCP] fatal error:', err);
  process.exit(1);
});
