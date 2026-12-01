import 'dotenv/config';
import cors from 'cors';
import express from 'express';
import mongoose from 'mongoose';
import { connectDatabase } from './config/db.js';
import apiRouter from './routes/api.js';
import { collectAndNormalizeCloudData } from './services/cloudCollector.js';

const app = express();
const PORT = process.env.PORT || 5000;

const rawFrontendUrl = process.env.FRONTEND_URL?.trim() || '*';
const parsedOrigins =
  rawFrontendUrl === '*'
    ? '*'
    : rawFrontendUrl
        .split(',')
        .map((u) => u.trim().replace(/\/+$/, ''))
        .filter(Boolean);

const corsOrigin = parsedOrigins === '*' || parsedOrigins.length === 0 ? '*' : parsedOrigins;

app.use(
  cors({
    origin: corsOrigin,
  })
);
app.use(express.json());

app.get('/', (_req, res) => {
  res.json({ message: 'MultiCloudMind Monitor Backend API is running.' });
});

app.use('/api', apiRouter);

app.use((req, res) => {
  res.status(404).json({ error: `Route not found: ${req.method} ${req.originalUrl}` });
});

app.use((err, _req, res, _next) => {
  console.error('[Server] Unhandled error:', err);
  res.status(err.status || 500).json({ error: err.message || 'Internal server error' });
});

let isCollecting = false;
let collectTimer = null;
let server = null;

async function runCollectionSafely() {
  if (isCollecting) {
    console.log('[Collector] Previous collection cycle still running, skipping.');
    return;
  }
  isCollecting = true;
  try {
    await collectAndNormalizeCloudData();
  } catch (error) {
    console.error('[Collector] Collection failed:', error.message);
  } finally {
    isCollecting = false;
  }
}

function getCollectIntervalMs() {
  const configured = Number(process.env.COLLECT_INTERVAL_SECONDS);
  if (Number.isFinite(configured) && configured > 0) {
    return Math.round(configured * 1000);
  }
  const defaultSeconds = process.env.USE_MOCK_CLOUD === 'false' ? 300 : 30;
  return defaultSeconds * 1000;
}

async function shutdown(signal) {
  console.log(`[Server] ${signal} received, shutting down gracefully...`);
  if (collectTimer) {
    clearInterval(collectTimer);
    collectTimer = null;
  }
  if (server) {
    await new Promise((resolve) => server.close(resolve));
  }
  if (mongoose.connection.readyState !== 0) {
    await mongoose.disconnect().catch(() => {});
  }
  process.exit(0);
}

process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('unhandledRejection', (reason) => {
  console.error('[Server] Unhandled Promise Rejection:', reason);
});

async function startServer() {
  server = app.listen(PORT, () => {
    console.log(`[Server] MultiCloudMind Backend listening on http://localhost:${PORT}`);
  });

  await connectDatabase();
  await runCollectionSafely();

  const intervalMs = getCollectIntervalMs();
  console.log(`[Collector] Polling interval set to ${intervalMs / 1000}s`);
  collectTimer = setInterval(() => {
    void runCollectionSafely();
  }, intervalMs);
}

startServer();
