import axios from 'axios';
import {
  MOCK_ANOMALIES,
  MOCK_COST_FORECAST,
  MOCK_RECOMMENDATIONS,
  MOCK_RESOURCES,
  MOCK_UTILIZATION_SERIES,
} from '../data/mockCloudData';

const API_BASE_URL = import.meta.env.VITE_API_BASE_URL || 'http://localhost:5000/api';

const isLocalApi =
  API_BASE_URL.includes('localhost') || API_BASE_URL.includes('127.0.0.1');

const apiClient = axios.create({
  baseURL: API_BASE_URL,
  timeout: isLocalApi ? 2500 : 45000,
});

/**
 * Fetches dashboard data from the Node.js/Express backend if running.
 * Automatically falls back to realistic multi-cloud demo data so the
 * frontend works standalone for development and synopsis demos.
 */
export async function fetchDashboardData(providerFilter = 'ALL', timeRange = '7D') {
  try {
    const [summaryRes, metricsRes, predictionsRes, recsRes] = await Promise.all([
      apiClient.get('/dashboard/summary', { params: { provider: providerFilter, range: timeRange } }),
      apiClient.get('/metrics', { params: { provider: providerFilter, range: timeRange } }),
      apiClient.get('/predictions', { params: { provider: providerFilter } }),
      apiClient.get('/recommendations', { params: { provider: providerFilter } }),
    ]);

    return {
      mode: 'live',
      resources: summaryRes.data.resources || MOCK_RESOURCES,
      utilizationSeries: metricsRes.data.utilizationSeries || MOCK_UTILIZATION_SERIES,
      costForecast: predictionsRes.data.costForecast || MOCK_COST_FORECAST,
      anomalies: predictionsRes.data.anomalies || MOCK_ANOMALIES,
      recommendations: recsRes.data.recommendations || MOCK_RECOMMENDATIONS,
    };
  } catch {
    const filterByProvider = (items) =>
      providerFilter === 'ALL'
        ? items
        : items.filter((item) => item.provider === providerFilter);

    const multiplier = timeRange === '24H' ? 0.92 : timeRange === '30D' ? 1.08 : 1;

    return {
      mode: 'demo',
      resources: filterByProvider(MOCK_RESOURCES),
      utilizationSeries: MOCK_UTILIZATION_SERIES.map((point) => ({
        ...point,
        AWS: Math.min(98, Math.round(point.AWS * multiplier)),
        Azure: Math.min(98, Math.round(point.Azure * multiplier)),
        GCP: Math.min(98, Math.round(point.GCP * multiplier)),
      })),
      costForecast: MOCK_COST_FORECAST,
      anomalies: filterByProvider(MOCK_ANOMALIES),
      recommendations: filterByProvider(MOCK_RECOMMENDATIONS),
    };
  }
}
