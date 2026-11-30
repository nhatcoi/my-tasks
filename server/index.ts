import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { serve } from '@hono/node-server';
import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { closeDb, getDb, getProjectRoot, getUploadsDir } from './db.js';
import { handleMcpHttpRequest } from './mcp/http.js';
import { createApiRouter } from './routes/api.js';
import { getInternalSettings } from './services/settings.js';
import { startTaskAgentRuntime, stopTaskAgentRuntime } from './services/task-agents.js';
import { startTelegramBot, stopTelegramBot } from './services/telegram-bot.js';

const PORT = Number(process.env.PORT || 3456);
const HOST = process.env.HOST || '127.0.0.1';

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
  '.ogg': 'audio/ogg',
  '.oga': 'audio/ogg',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.wav': 'audio/wav',
  '.webm': 'audio/webm',
};

export function createApp(port: number = PORT): Hono {
  getDb();

  const app = new Hono();

  app.use(
    '/api/*',
    cors({
      origin: (origin) => origin || '*',
      allowMethods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
      allowHeaders: ['Content-Type', 'Authorization'],
    })
  );

  // Mount REST API
  app.route('/api', createApiRouter(port));

  // Mount Streamable HTTP MCP Server
  app.all('/mcp', handleMcpHttpRequest);

  // Serve local uploaded media (Telegram voice notes / screenshots / web voice captures)
  app.get('/uploads/:filename', (c) => {
    const safeName = path.basename(c.req.param('filename'));
    const filePath = path.join(getUploadsDir(), safeName);
    if (!fs.existsSync(filePath)) {
      return c.text('Not Found', 404);
    }
    const ext = path.extname(safeName).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';
    const data = fs.readFileSync(filePath);
    return new Response(data, {
      status: 200,
      headers: {
        'Content-Type': contentType,
        'Cache-Control': 'private, max-age=3600',
      },
    });
  });

  // Serve built frontend bundle when available (production / `pnpm start`)
  const distDir = path.join(getProjectRoot(), 'dist');
  app.get('*', (c) => {
    if (!fs.existsSync(distDir)) {
      return c.html(
        `<!doctype html><html lang="en"><body style="font-family:system-ui;padding:2rem;">
        <h1>My Tasks API & MCP Server is running</h1>
        <p>Dev mode: open the Web UI at <a href="http://localhost:5173">http://localhost:5173</a>.</p>
        <p>Or run <code>pnpm build && pnpm start</code> to serve directly on port ${port}.</p>
        <p>MCP Endpoint: <code>http://127.0.0.1:${port}/mcp</code></p>
        </body></html>`
      );
    }

    const reqPath = c.req.path === '/' ? '/index.html' : c.req.path;
    const resolved = path.resolve(distDir, '.' + reqPath);
    const targetFile =
      resolved.startsWith(distDir) && fs.existsSync(resolved) && fs.statSync(resolved).isFile()
        ? resolved
        : path.join(distDir, 'index.html');

    const ext = path.extname(targetFile).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';
    const content = fs.readFileSync(targetFile);
    return new Response(content, {
      status: 200,
      headers: { 'Content-Type': contentType },
    });
  });

  return app;
}

// Start server when run directly
const isDirectRun =
  process.argv[1] &&
  (process.argv[1].endsWith('server/index.ts') || process.argv[1].endsWith('server/index.js'));

if (isDirectRun) {
  const app = createApp(PORT);

  const server = serve(
    {
      fetch: app.fetch,
      port: PORT,
      hostname: HOST,
    },
    async () => {
      console.log(`[My Tasks] Server listening on http://${HOST}:${PORT}`);
      console.log(`[My Tasks] MCP HTTP endpoint:  http://${HOST}:${PORT}/mcp`);
      const settings = getInternalSettings();
      if (settings.telegramBotToken.trim()) {
        await startTelegramBot();
      }
      startTaskAgentRuntime(PORT);
    }
  );

  const shutdown = async () => {
    console.log('\n[My Tasks] Shutting down...');
    stopTaskAgentRuntime();
    await stopTelegramBot();
    server.close();
    closeDb();
    process.exit(0);
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
