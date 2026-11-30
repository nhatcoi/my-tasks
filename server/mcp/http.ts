import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import type { Context } from 'hono';
import { createMyTasksMcpServer } from './server.js';

/**
 * Stateless Streamable HTTP MCP endpoint mounted at /mcp.
 * Works cleanly with Claude Code, Codex, Antigravity, Cursor, and any HTTP MCP client.
 */
export async function handleMcpHttpRequest(c: Context): Promise<Response> {
  const server = createMyTasksMcpServer();
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });

  try {
    await server.connect(transport);
    return await transport.handleRequest(c.req.raw);
  } catch (err) {
    console.error('[MCP HTTP error]', err);
    return c.json(
      {
        jsonrpc: '2.0',
        error: {
          code: -32603,
          message: err instanceof Error ? err.message : 'Internal MCP error',
        },
        id: null,
      },
      500
    );
  }
}
