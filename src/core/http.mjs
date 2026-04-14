import { createServer } from 'node:http';

function writeJson(res, statusCode, body) {
  res.writeHead(statusCode, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

async function readBody(req) {
  let body = '';
  for await (const chunk of req) {
    body += chunk;
  }
  return body;
}

export function startLocalHttpServer({ port, adapter }) {
  const server = createServer(async (req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'POST, GET, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    if (req.method === 'GET' && req.url === '/health') {
      try {
        const health = await adapter.health();
        writeJson(res, 200, {
          ok: true,
          adapter: adapter.id,
          ...health,
        });
      } catch (err) {
        writeJson(res, 500, {
          ok: false,
          adapter: adapter.id,
          error: err?.message || 'health check failed',
        });
      }
      return;
    }

    writeJson(res, 404, { error: 'not found' });
  });

  server.listen(port, () => {
    console.log(`[relay] HTTP server listening on :${port}`);
    console.log(`[relay]   adapter: ${adapter.id}`);
    console.log('[relay]   GET  /health   - daemon status check');
  });

  return server;
}
