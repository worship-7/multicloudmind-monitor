/**
 * Normalizes provider-specific monitoring and billing payloads
 * (AWS CloudWatch, Azure Monitor, GCP Cloud Monitoring)
 * into one unified schema for the database and React dashboard.
 */

function clampPercent(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return 0;
  return Math.max(0, Math.min(100, Math.round(num)));
}

function sanitizeCost(value) {
  const num = Number(value);
  if (!Number.isFinite(num) || num < 0) return 0;
  return Number(num.toFixed(2));
}

function deriveStatus(cpu, memory) {
  if (cpu <= 12 && memory <= 25) return 'idle';
  if (cpu >= 85 || memory >= 85) return 'warning';
  return 'healthy';
}

export function normalizeAwsMetric(raw = {}) {
  const cpu = clampPercent(raw.CPUUtilization);
  const memory = clampPercent(raw.MemoryUtilization);
  return {
    id: raw.InstanceId || 'unknown-aws',
    name: raw.Tags?.Name || raw.InstanceId || 'aws-resource',
    provider: 'AWS',
    service: raw.ServiceLabel || 'AWS Resource',
    region: raw.Region || 'unknown',
    cpu,
    memory,
    dailyCost: sanitizeCost(raw.BlendedCostUSD),
    status: deriveStatus(cpu, memory),
  };
}

export function normalizeAzureMetric(raw = {}) {
  const cpu = clampPercent(raw['Percentage CPU']);
  const memory = clampPercent(raw['Memory Percentage']);
  return {
    id: raw.resourceId || 'unknown-azure',
    name: raw.vmName || raw.resourceId || 'azure-resource',
    provider: 'Azure',
    service: raw.skuName || 'Azure Resource',
    region: raw.location || 'unknown',
    cpu,
    memory,
    dailyCost: sanitizeCost(raw.costInBillingCurrency),
    status: deriveStatus(cpu, memory),
  };
}

export function normalizeGcpMetric(raw = {}) {
  const rawCpuRatio = Number(raw['compute.googleapis.com/instance/cpu/utilization']);
  const cpu = clampPercent(Number.isFinite(rawCpuRatio) ? rawCpuRatio * 100 : 0);
  const memory = clampPercent(raw['agent.googleapis.com/memory/percent_used']);
  return {
    id: raw.instance_id || 'unknown-gcp',
    name: raw.resource_name || raw.instance_id || 'gcp-resource',
    provider: 'GCP',
    service: raw.machine_type || 'GCP Resource',
    region: raw.zone || 'unknown',
    cpu,
    memory,
    dailyCost: sanitizeCost(raw.net_cost_usd),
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
