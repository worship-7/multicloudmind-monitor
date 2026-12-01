// Must be the FIRST import: ESM hoists imports, so env vars have to be loaded
// before any module (e.g. awsService.js) reads process.env at import time.
import 'dotenv/config';

import cors from 'cors';
import express from 'express';
import cron from 'node-cron';
import { connectDatabase } from './config/db.js';
import apiRouter from './routes/api.js';
import { collectAndNormalizeCloudData } from './services/cloudCollector.js';

const app = express();
const PORT = process.env.PORT || 5000;

// Origins are compared exactly by the browser, so strip trailing slashes
// ("https://app.vercel.app/" would otherwise never match).
const allowedOrigin = process.env.FRONTEND_URL?.trim() || '*';
app.use(
  cors({
    origin:
      allowedOrigin === '*'
        ? '*'
        : allowedOrigin
            .split(',')
            .map((u) => u.trim().replace(/\/+$/, ''))
            .filter(Boolean),
  })
);
app.use(express.json({ limit: '100kb' }));

app.get('/', (_req, res) => {
  res.json({ message: 'MultiCloudMind Monitor Backend API is running.' });
});

app.use('/api', apiRouter);

// 404 for anything unmatched
app.use((req, res) => {
  res.status(404).json({ error: `Route not found: ${req.method} ${req.originalUrl}` });
});

// Central error handler (must have 4 args). Without this, a failing DB call in an
// async route leaves the request hanging / leaks stack traces.
// eslint-disable-next-line no-unused-vars
app.use((err, _req, res, _next) => {
  console.error('[Server] Unhandled route error:', err);
  if (res.headersSent) return;
  res.status(err.status || 500).json({ error: 'Internal server error' });
});

// ---- Collector scheduling -------------------------------------------------

let collecting = false;

/** Runs one collection cycle; never throws and never overlaps with itself. */
async function runCollection() {
  if (collecting) {
    console.warn('[Collector] Previous cycle still running, skipping this tick.');
    return;
  }
  collecting = true;
  try {
    await collectAndNormalizeCloudData();
  } catch (error) {
    console.error('[Collector] Collection cycle failed:', error);
  } finally {
    collecting = false;
  }
}

function getCollectIntervalSeconds() {
  const useMock = process.env.USE_MOCK_CLOUD !== 'false';
  // Real mode calls the paid CloudWatch API, so poll far less often by default.
  const fallback = useMock ? 30 : 300;
  const configured = Number(process.env.COLLECT_INTERVAL_SECONDS);
  const seconds = Number.isFinite(configured) && configured >= 5 ? Math.floor(configured) : fallback;
  return Math.min(seconds, 59 * 60);
}

async function startServer() {
  await connectDatabase();

  // Bind the port first so hosts like Render see the service as up even if the
  // first collection is slow or fails.
  const server = app.listen(PORT, () => {
    console.log(`[Server] MultiCloudMind Backend listening on http://localhost:${PORT}`);
  });

  await runCollection();

  const seconds = getCollectIntervalSeconds();
  const expression = seconds < 60 ? `*/${seconds} * * * * *` : `0 */${Math.max(1, Math.floor(seconds / 60))} * * * *`;
  cron.schedule(expression, runCollection);
  console.log(`[Server] Cloud data refresh scheduled every ${seconds}s.`);

  const shutdown = (signal) => {
    console.log(`[Server] ${signal} received, shutting down.`);
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(1), 10_000).unref();
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

process.on('unhandledRejection', (reason) => {
  console.error('[Process] Unhandled promise rejection:', reason);
});

startServer().catch((error) => {
  console.error('[Server] Fatal startup error:', error);
  process.exit(1);
});
