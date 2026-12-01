import http from 'node:http';
import path from 'node:path';
import express from 'express';
import { createServer as createVite } from 'vite';
import { HOST, PORT, ROOT } from './config.js';
import { api } from './routes.js';
import { mark, recentActivity } from './diag.js';

if (process.env.ANTHROPIC_API_KEY) {
  const bar = '!'.repeat(72);
  console.warn(`\n${bar}\n  WARNING: ANTHROPIC_API_KEY is set in your environment.\n` +
    `  This app never uses it: it is removed from every agent subprocess so all\n` +
    `  calls go through your Claude Code login. Unset it if you didn't mean to.\n${bar}\n`);
}

const app = express();
const server = http.createServer(app);

// Only answer requests addressed to this machine (blocks DNS-rebinding from web pages).
app.use((req, res, next) => {
  const host = (req.headers.host || '').split(':')[0];
  if (host !== '127.0.0.1' && host !== 'localhost') return res.status(403).send('Local only');
  next();
});
app.use((req, _res, next) => { mark(`${req.method} ${req.url.slice(0, 80)}`); next(); });
app.use(express.json({ limit: '5mb' }));
app.use('/api', api);

const vite = await createVite({
  root: path.join(ROOT, 'client'),
  configFile: path.join(ROOT, 'vite.config.ts'),
  server: { middlewareMode: true, hmr: { server } },
  appType: 'spa',
});
app.use(vite.middlewares);

// Diagnostics: report event-loop stalls so a frozen UI can be traced.
let lastTick = Date.now();
setInterval(() => {
  const gap = Date.now() - lastTick - 1000;
  if (gap > 500) console.warn(`[diag] event loop stalled ${gap} ms at ${new Date().toISOString()}; recent activity:\n    ${recentActivity()}`);
  lastTick = Date.now();
}, 1000).unref();

server.listen(PORT, HOST, () => {
  console.log(`\n  Learn is running at http://${HOST}:${PORT}  (local only)\n`);
});
