import { getDatabaseMode, getSupabaseClient } from '../config/db.js';
import { AnomalyAlert } from '../models/AnomalyAlert.js';
import { CloudResource } from '../models/CloudResource.js';
import { CostRecommendation } from '../models/CostRecommendation.js';

const memoryStore = {
  resources: [],
  anomalies: [],
  recommendations: [],
  utilizationSeries: [
    { label: 'Mon', AWS: 54, Azure: 42, GCP: 48 },
    { label: 'Tue', AWS: 59, Azure: 46, GCP: 52 },
    { label: 'Wed', AWS: 67, Azure: 51, GCP: 60 },
    { label: 'Thu', AWS: 63, Azure: 49, GCP: 58 },
    { label: 'Fri', AWS: 76, Azure: 58, GCP: 71 },
    { label: 'Sat', AWS: 48, Azure: 39, GCP: 45 },
    { label: 'Sun', AWS: 55, Azure: 44, GCP: 51 },
  ],
  costForecast: [
    { day: 'Day 1', actual: 152, predicted: null },
    { day: 'Day 3', actual: 158, predicted: null },
    { day: 'Day 5', actual: 164, predicted: null },
    { day: 'Day 7', actual: 161, predicted: null },
    { day: 'Day 9', actual: 173, predicted: null },
    { day: 'Day 11', actual: 219, predicted: null, anomaly: true },
    { day: 'Day 13', actual: 170, predicted: 170 },
    { day: 'Day 15 (AI)', actual: null, predicted: 176 },
    { day: 'Day 17 (AI)', actual: null, predicted: 182 },
    { day: 'Day 19 (AI)', actual: null, predicted: 188 },
    { day: 'Day 21 (AI)', actual: null, predicted: 194 },
  ],
};

function sortByProviderAndId(items) {
  return [...items].sort((a, b) => {
    const providerCmp = String(a.provider).localeCompare(String(b.provider));
    if (providerCmp !== 0) return providerCmp;
    return String(a.id).localeCompare(String(b.id));
  });
}

function filterProvider(items, provider) {
  const filtered = !provider || provider === 'ALL' ? items : items.filter((item) => item.provider === provider);
  return sortByProviderAndId(filtered);
}

async function syncSupabaseTable(supabase, tableName, rows) {
  if (rows.length > 0) {
    const { error: upsertError } = await supabase.from(tableName).upsert(rows, { onConflict: 'id' });
    if (upsertError) {
      console.error(`[Supabase] Failed to upsert ${tableName}:`, upsertError.message);
      return;
    }
  }

  const { data: existingRows, error: selectError } = await supabase.from(tableName).select('id');
  if (selectError) {
    console.error(`[Supabase] Failed to inspect stale rows in ${tableName}:`, selectError.message);
    return;
  }

  const activeIds = new Set(rows.map((r) => r.id));
  const staleIds = (existingRows || []).map((r) => r.id).filter((id) => !activeIds.has(id));
  if (staleIds.length > 0) {
    const { error: deleteError } = await supabase.from(tableName).delete().in('id', staleIds);
    if (deleteError) {
      console.error(`[Supabase] Failed to delete stale rows in ${tableName}:`, deleteError.message);
    }
  }
}

async function syncMongoCollection(Model, docs) {
  if (docs.length > 0) {
    await Model.bulkWrite(
      docs.map((doc) => ({
        updateOne: {
          filter: { id: doc.id },
          update: { $set: doc },
          upsert: true,
        },
      }))
    );
  }
  const activeIds = docs.map((d) => d.id);
  await Model.deleteMany(activeIds.length > 0 ? { id: { $nin: activeIds } } : {});
}

export async function saveResources(normalizedResources) {
  // Always keep in-memory fallback updated even when external DB is active
  memoryStore.resources = sortByProviderAndId(normalizedResources);

  const mode = getDatabaseMode();

  if (mode === 'supabase') {
    const supabase = getSupabaseClient();
    const rows = normalizedResources.map((r) => ({
      id: r.id,
      name: r.name,
      provider: r.provider,
      service: r.service,
      region: r.region,
      cpu: r.cpu,
      memory: r.memory,
      daily_cost: r.dailyCost,
      status: r.status,
      updated_at: new Date().toISOString(),
    }));
    await syncSupabaseTable(supabase, 'cloud_resources', rows);
    return;
  }

  if (mode === 'mongodb') {
    await syncMongoCollection(CloudResource, normalizedResources);
  }
}

export async function saveAnomalies(anomalies) {
  memoryStore.anomalies = sortByProviderAndId(anomalies);

  const mode = getDatabaseMode();

  if (mode === 'supabase') {
    const supabase = getSupabaseClient();
    await syncSupabaseTable(supabase, 'anomaly_alerts', anomalies);
    return;
  }

  if (mode === 'mongodb') {
    await syncMongoCollection(AnomalyAlert, anomalies);
  }
}

export async function saveRecommendations(recommendations) {
  memoryStore.recommendations = sortByProviderAndId(recommendations);

  const mode = getDatabaseMode();

  if (mode === 'supabase') {
    const supabase = getSupabaseClient();
    const rows = recommendations.map((rec) => ({
      id: rec.id,
      provider: rec.provider,
      resource: rec.resource,
      issue: rec.issue,
      action: rec.action,
      monthly_savings: rec.monthlySavings,
      impact: rec.impact,
      updated_at: new Date().toISOString(),
    }));
    await syncSupabaseTable(supabase, 'cost_recommendations', rows);
    return;
  }

  if (mode === 'mongodb') {
    await syncMongoCollection(CostRecommendation, recommendations);
  }
}

export async function getResources(provider = 'ALL') {
  const mode = getDatabaseMode();

  if (mode === 'supabase') {
    const supabase = getSupabaseClient();
    let query = supabase
      .from('cloud_resources')
      .select('id, name, provider, service, region, cpu, memory, daily_cost, status')
      .order('provider', { ascending: true })
      .order('id', { ascending: true });
    if (provider && provider !== 'ALL') {
      query = query.eq('provider', provider);
    }
    const { data, error } = await query;
    if (error) {
      console.error('[Supabase] Read error cloud_resources:', error.message);
      return filterProvider(memoryStore.resources, provider);
    }
    return data.map((row) => ({
      id: row.id,
      name: row.name,
      provider: row.provider,
      service: row.service,
      region: row.region,
      cpu: row.cpu,
      memory: row.memory,
      dailyCost: Number(row.daily_cost),
      status: row.status,
    }));
  }

  if (mode === 'mongodb') {
    const query = provider && provider !== 'ALL' ? { provider } : {};
    return CloudResource.find(query)
      .select('-_id -__v -createdAt -updatedAt')
      .sort({ provider: 1, id: 1 })
      .lean();
  }

  return filterProvider(memoryStore.resources, provider);
}

export async function getAnomalies(provider = 'ALL') {
  const mode = getDatabaseMode();

  if (mode === 'supabase') {
    const supabase = getSupabaseClient();
    let query = supabase
      .from('anomaly_alerts')
      .select('id, provider, resource, title, detail, severity, time')
      .order('provider', { ascending: true })
      .order('id', { ascending: true });
    if (provider && provider !== 'ALL') {
      query = query.eq('provider', provider);
    }
    const { data, error } = await query;
    if (error) {
      console.error('[Supabase] Read error anomaly_alerts:', error.message);
      return filterProvider(memoryStore.anomalies, provider);
    }
    return data;
  }

  if (mode === 'mongodb') {
    const query = provider && provider !== 'ALL' ? { provider } : {};
    return AnomalyAlert.find(query)
      .select('-_id -__v -createdAt -updatedAt')
      .sort({ provider: 1, id: 1 })
      .lean();
  }

  return filterProvider(memoryStore.anomalies, provider);
}

export async function getRecommendations(provider = 'ALL') {
  const mode = getDatabaseMode();

  if (mode === 'supabase') {
    const supabase = getSupabaseClient();
    let query = supabase
      .from('cost_recommendations')
      .select('id, provider, resource, issue, action, monthly_savings, impact')
      .order('provider', { ascending: true })
      .order('id', { ascending: true });
    if (provider && provider !== 'ALL') {
      query = query.eq('provider', provider);
    }
    const { data, error } = await query;
    if (error) {
      console.error('[Supabase] Read error cost_recommendations:', error.message);
      return filterProvider(memoryStore.recommendations, provider);
    }
    return data.map((row) => ({
      id: row.id,
      provider: row.provider,
      resource: row.resource,
      issue: row.issue,
      action: row.action,
      monthlySavings: row.monthly_savings,
      impact: row.impact,
    }));
  }

  if (mode === 'mongodb') {
    const query = provider && provider !== 'ALL' ? { provider } : {};
    return CostRecommendation.find(query)
      .select('-_id -__v -createdAt -updatedAt')
      .sort({ provider: 1, id: 1 })
      .lean();
  }

  return filterProvider(memoryStore.recommendations, provider);
}

export function saveAwsUtilizationHistory(awsHistoryByDay) {
  if (!awsHistoryByDay || typeof awsHistoryByDay !== 'object') return;
  memoryStore.utilizationSeries = memoryStore.utilizationSeries.map((point) => {
    const liveAwsVal = awsHistoryByDay[point.label];
    return typeof liveAwsVal === 'number' && Number.isFinite(liveAwsVal)
      ? { ...point, AWS: liveAwsVal }
      : point;
  });
}

export function getUtilizationSeries(range = '7D') {
  const multiplier = range === '24H' ? 0.94 : range === '30D' ? 1.07 : 1;
  return memoryStore.utilizationSeries.map((point) => ({
    ...point,
    AWS: Math.min(98, Math.round(point.AWS * multiplier)),
    Azure: Math.min(98, Math.round(point.Azure * multiplier)),
    GCP: Math.min(98, Math.round(point.GCP * multiplier)),
  }));
}

export function getCostForecast() {
  return memoryStore.costForecast;
}
