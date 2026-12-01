import axios from 'axios';
import express from 'express';
import { getDatabaseMode } from '../config/db.js';
import {
  getAnomalies,
  getCostForecast,
  getRecommendations,
  getResources,
  getUtilizationSeries,
} from '../services/store.js';

const router = express.Router();

const VALID_PROVIDERS = ['ALL', 'AWS', 'Azure', 'GCP'];
const VALID_RANGES = ['24H', '7D', '30D'];

/** Express 4 does not catch rejected promises; forward them to the error handler. */
const asyncHandler = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

/**
 * Query values are user input. Only accept known strings: this blocks arrays
 * (?provider=a&provider=b) and objects (?provider[$ne]=x), which would otherwise be
 * passed straight into MongoDB/Supabase filters (NoSQL injection).
 */
function parseEnum(value, allowed, fallback) {
  return typeof value === 'string' && allowed.includes(value) ? value : fallback;
}

const getProvider = (req) => parseEnum(req.query.provider, VALID_PROVIDERS, 'ALL');
const getRange = (req) => parseEnum(req.query.range, VALID_RANGES, '7D');

router.get('/health', (_req, res) => {
  res.json({
    status: 'ok',
    database: getDatabaseMode(),
    timestamp: new Date().toISOString(),
  });
});

router.get(
  '/dashboard/summary',
  asyncHandler(async (req, res) => {
    const provider = getProvider(req);
    const resources = await getResources(provider);
    const totalDailyCost = resources.reduce((sum, r) => sum + (Number(r.dailyCost) || 0), 0);

    res.json({
      provider,
      totalResources: resources.length,
      totalDailyCost: Number(totalDailyCost.toFixed(2)),
      resources,
    });
  })
);

router.get(
  '/metrics',
  asyncHandler(async (req, res) => {
    const range = getRange(req);
    res.json({
      range,
      utilizationSeries: getUtilizationSeries(range),
    });
  })
);

router.get(
  '/predictions',
  asyncHandler(async (req, res) => {
    const provider = getProvider(req);
    const anomalies = await getAnomalies(provider);
    let costForecast = getCostForecast();

    // Optional integration: if Python ML service is running, fetch live ML predictions
    const mlUrl = process.env.ML_SERVICE_URL?.trim().replace(/\/+$/, '');
    if (mlUrl) {
      try {
        const mlResponse = await axios.post(
          `${mlUrl}/predict`,
          { provider, history: costForecast },
          { timeout: 1200 }
        );
        if (Array.isArray(mlResponse.data?.costForecast)) {
          costForecast = mlResponse.data.costForecast;
        }
      } catch {
        // Python ML service not started yet -> use backend baseline forecast
      }
    }

    res.json({
      provider,
      costForecast,
      anomalies,
    });
  })
);

router.get(
  '/recommendations',
  asyncHandler(async (req, res) => {
    const provider = getProvider(req);
    const recommendations = await getRecommendations(provider);
    res.json({
      provider,
      recommendations,
    });
  })
);

export default router;
