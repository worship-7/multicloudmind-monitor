/**
 * Normalizes provider-specific monitoring and billing payloads
 * (AWS CloudWatch, Azure Monitor, GCP Cloud Monitoring)
 * into one unified schema for the database (Supabase/MongoDB) and the React dashboard.
 */

/** Rounds to an integer percentage clamped to 0-100; missing/NaN values become 0. */
function toPercent(value) {
  const n = Math.round(Number(value));
  return Number.isFinite(n) ? Math.max(0, Math.min(100, n)) : 0;
}

/** Formats a cost to 2 decimals; missing/NaN values become 0. */
function toCost(value) {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? Number(n.toFixed(2)) : 0;
}

function deriveStatus(cpu, memory) {
  if (cpu <= 12 && memory <= 25) return 'idle';
  if (cpu >= 85 || memory >= 85) return 'warning';
  return 'healthy';
}

export function normalizeAwsMetric(raw) {
  const cpu = toPercent(raw.CPUUtilization);
  const memory = toPercent(raw.MemoryUtilization);
  return {
    id: raw.InstanceId,
    name: raw.Tags?.Name || raw.InstanceId,
    provider: 'AWS',
    service: raw.ServiceLabel,
    region: raw.Region,
    cpu,
    memory,
    dailyCost: toCost(raw.BlendedCostUSD),
    status: deriveStatus(cpu, memory),
  };
}

export function normalizeAzureMetric(raw) {
  const cpu = toPercent(raw['Percentage CPU']);
  const memory = toPercent(raw['Memory Percentage']);
  return {
    id: raw.resourceId,
    name: raw.vmName,
    provider: 'Azure',
    service: raw.skuName,
    region: raw.location,
    cpu,
    memory,
    dailyCost: toCost(raw.costInBillingCurrency),
    status: deriveStatus(cpu, memory),
  };
}

export function normalizeGcpMetric(raw) {
  const cpu = toPercent(raw['compute.googleapis.com/instance/cpu/utilization'] * 100);
  const memory = toPercent(raw['agent.googleapis.com/memory/percent_used']);
  return {
    id: raw.instance_id,
    name: raw.resource_name,
    provider: 'GCP',
    service: raw.machine_type,
    region: raw.zone,
    cpu,
    memory,
    dailyCost: toCost(raw.net_cost_usd),
    status: deriveStatus(cpu, memory),
  };
}

export function normalizeCloudPayload(provider, rawRecord) {
  switch (provider) {
    case 'AWS':
      return normalizeAwsMetric(rawRecord);
    case 'Azure':
      return normalizeAzureMetric(rawRecord);
    case 'GCP':
      return normalizeGcpMetric(rawRecord);
    default:
      throw new Error(`Unsupported cloud provider: ${provider}`);
  }
}
