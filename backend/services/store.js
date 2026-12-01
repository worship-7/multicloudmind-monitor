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

function filterProvider(items, provider) {
  if (!provider || provider === 'ALL') return items;
  return items.filter((item) => item.provider === provider);
}

/** Drops Mongo internals (_id, __v, timestamps) so every DB mode returns the same shape. */
function stripMongoFields(docs) {
  return docs.map(({ _id, __v, createdAt, updatedAt, ...rest }) => rest);
}

/** Upserts `docs` into a Mongo model in one round trip and removes docs no longer present. */
async function syncMongo(Model, docs) {
  const ids = docs.map((d) => d.id);
  if (docs.length > 0) {
    await Model.bulkWrite(
      docs.map((doc) => ({
        updateOne: { filter: { id: doc.id }, update: { $set: doc }, upsert: true },
      }))
    );
  }
  await Model.deleteMany({ id: { $nin: ids } });
}

/** Removes Supabase rows whose id is not in `ids` (resources that no longer exist). */
async function pruneSupabase(supabase, table, ids) {
  let query = supabase.from(table).delete();
  if (ids.length === 0) {
    query = query.not('id', 'is', null);
  } else {
    const list = ids.map((id) => `"${String(id).replace(/"/g, '\\"')}"`).join(',');
    query = query.not('id', 'in', `(${list})`);
  }
  const { error } = await query;
  if (error) console.error(`[Supabase] Failed to prune ${table}:`, error.message);
}

export async function saveResources(normalizedResources) {
  const mode = getDatabaseMode();
  // Always keep the in-memory copy current: it is the fallback when a DB read fails.
  memoryStore.resources = normalizedResources;

  if (mode === 'supabase') {
    const supabase = getSupabaseClient();
    const now = new Date().toISOString();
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
      updated_at: now,
    }));
    if (rows.length > 0) {
      const { error } = await supabase.from('cloud_resources').upsert(rows, { onConflict: 'id' });
      if (error) {
        console.error('[Supabase] Failed to upsert cloud_resources:', error.message);
        return;
      }
    }
    await pruneSupabase(
      supabase,
      'cloud_resources',
      rows.map((r) => r.id)
    );
    return;
  }

  if (mode === 'mongodb') {
    await syncMongo(CloudResource, normalizedResources);
  }
}

export async function saveAnomalies(anomalies) {
  const mode = getDatabaseMode();
  memoryStore.anomalies = anomalies;

  if (mode === 'supabase') {
    const supabase = getSupabaseClient();
    if (anomalies.length > 0) {
      const { error } = await supabase.from('anomaly_alerts').upsert(anomalies, { onConflict: 'id' });
      if (error) {
        console.error('[Supabase] Failed to upsert anomaly_alerts:', error.message);
        return;
      }
    }
    await pruneSupabase(
      supabase,
      'anomaly_alerts',
      anomalies.map((a) => a.id)
    );
    return;
  }

  if (mode === 'mongodb') {
    await syncMongo(AnomalyAlert, anomalies);
  }
}

export async function saveRecommendations(recommendations) {
  const mode = getDatabaseMode();
  memoryStore.recommendations = recommendations;

  if (mode === 'supabase') {
    const supabase = getSupabaseClient();
    const now = new Date().toISOString();
    const rows = recommendations.map((rec) => ({
      id: rec.id,
      provider: rec.provider,
      resource: rec.resource,
      issue: rec.issue,
      action: rec.action,
      monthly_savings: rec.monthlySavings,
      impact: rec.impact,
      updated_at: now,
    }));
    if (rows.length > 0) {
      const { error } = await supabase.from('cost_recommendations').upsert(rows, { onConflict: 'id' });
      if (error) {
        console.error('[Supabase] Failed to upsert cost_recommendations:', error.message);
        return;
      }
    }
    // Recommendations go stale as soon as a resource stops being idle -> prune them.
    await pruneSupabase(
      supabase,
      'cost_recommendations',
      rows.map((r) => r.id)
    );
    return;
  }

  if (mode === 'mongodb') {
    await syncMongo(CostRecommendation, recommendations);
  }
}

export async function getResources(provider = 'ALL') {
  const mode = getDatabaseMode();

  if (mode === 'supabase') {
    const supabase = getSupabaseClient();
    let query = supabase.from('cloud_resources').select('*').order('provider').order('name');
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
    return stripMongoFields(await CloudResource.find(query).sort({ provider: 1, name: 1 }).lean());
  }

  return filterProvider(memoryStore.resources, provider);
}

export async function getAnomalies(provider = 'ALL') {
  const mode = getDatabaseMode();

  if (mode === 'supabase') {
    const supabase = getSupabaseClient();
    let query = supabase.from('anomaly_alerts').select('*').order('id');
    if (provider && provider !== 'ALL') {
      query = query.eq('provider', provider);
    }
    const { data, error } = await query;
    if (error) {
      console.error('[Supabase] Read error anomaly_alerts:', error.message);
      return filterProvider(memoryStore.anomalies, provider);
    }
    return data.map(({ created_at, ...rest }) => rest);
  }

  if (mode === 'mongodb') {
    const query = provider && provider !== 'ALL' ? { provider } : {};
    return stripMongoFields(await AnomalyAlert.find(query).sort({ id: 1 }).lean());
  }

  return filterProvider(memoryStore.anomalies, provider);
}

export async function getRecommendations(provider = 'ALL') {
  const mode = getDatabaseMode();

  if (mode === 'supabase') {
    const supabase = getSupabaseClient();
    let query = supabase.from('cost_recommendations').select('*').order('monthly_savings', { ascending: false });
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
    return stripMongoFields(await CostRecommendation.find(query).sort({ monthlySavings: -1 }).lean());
  }

  return filterProvider(memoryStore.recommendations, provider);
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
