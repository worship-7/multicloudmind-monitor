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

const ALLOWED_PROVIDERS = new Set(['ALL', 'AWS', 'Azure', 'GCP']);
const ALLOWED_RANGES = new Set(['24H', '7D', '30D']);

function sanitizeProvider(value) {
  return typeof value === 'string' && ALLOWED_PROVIDERS.has(value) ? value : 'ALL';
}

function sanitizeRange(value) {
  return typeof value === 'string' && ALLOWED_RANGES.has(value) ? value : '7D';
}

function asyncHandler(handler) {
  return (req, res, next) => {
    Promise.resolve(handler(req, res, next)).catch(next);
  };
}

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
    const provider = sanitizeProvider(req.query.provider);
    const resources = await getResources(provider);
    const totalDailyCost = resources.reduce((sum, r) => sum + r.dailyCost, 0);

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
    const range = sanitizeRange(req.query.range);
    res.json({
      range,
      utilizationSeries: getUtilizationSeries(range),
    });
  })
);

router.get(
  '/predictions',
  asyncHandler(async (req, res) => {
    const provider = sanitizeProvider(req.query.provider);
    const anomalies = await getAnomalies(provider);
    let costForecast = getCostForecast();

    // Optional integration: if Python ML service is running, fetch live ML predictions
    const mlUrl = process.env.ML_SERVICE_URL?.trim();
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
    const provider = sanitizeProvider(req.query.provider);
    const recommendations = await getRecommendations(provider);
    res.json({
      provider,
      recommendations,
    });
  })
);

export default router;
