import { fetchAwsResources } from './awsService.js';
import { normalizeCloudPayload } from './cloudNormalizer.js';
import { saveAnomalies, saveRecommendations, saveResources } from './store.js';

function jitter(base, variance, min = 0, max = 98) {
  const delta = Math.round((Math.random() - 0.5) * 2 * variance);
  return Math.max(min, Math.min(max, base + delta));
}

function getRawAwsPayloads() {
  return [
    {
      InstanceId: 'i-0a9f23bc81e',
      Tags: { Name: 'api-gateway-prod' },
      ServiceLabel: 'EC2 (t3.large)',
      Region: 'ap-south-1',
      CPUUtilization: jitter(72, 6, 15, 95),
      MemoryUtilization: jitter(68, 4, 20, 92),
      BlendedCostUSD: 14.8,
    },
    {
      InstanceId: 'i-04d819fa22c',
      Tags: { Name: 'analytics-worker-02' },
      ServiceLabel: 'EC2 (m5.xlarge)',
      Region: 'us-east-1',
      CPUUtilization: jitter(6, 2, 1, 11),
      MemoryUtilization: jitter(18, 3, 8, 24),
      BlendedCostUSD: 22.4,
    },
    {
      InstanceId: 'rds-orders-db',
      Tags: { Name: 'orders-postgres-main' },
      ServiceLabel: 'RDS PostgreSQL',
      Region: 'ap-south-1',
      CPUUtilization: jitter(88, 4, 75, 96),
      MemoryUtilization: jitter(84, 3, 70, 94),
      BlendedCostUSD: 28.5,
    },
  ];
}

function getRawAzurePayloads() {
  return [
    {
      resourceId: 'vm-auth-service',
      vmName: 'auth-identity-vm',
      skuName: 'Virtual Machine (D4s_v3)',
      location: 'Central India',
      'Percentage CPU': jitter(10, 2, 3, 12),
      'Memory Percentage': jitter(22, 2, 12, 25),
      costInBillingCurrency: 19.2,
    },
    {
      resourceId: 'aks-cluster-core',
      vmName: 'aks-microservices-node',
      skuName: 'AKS Kubernetes',
      location: 'Central India',
      'Percentage CPU': jitter(64, 5, 25, 88),
      'Memory Percentage': jitter(71, 4, 30, 88),
      costInBillingCurrency: 24.6,
    },
    {
      resourceId: 'sql-billing-az',
      vmName: 'billing-ledger-sql',
      skuName: 'Azure SQL DB',
      location: 'East US',
      'Percentage CPU': jitter(53, 5, 20, 80),
      'Memory Percentage': jitter(60, 4, 25, 82),
      costInBillingCurrency: 15.1,
    },
  ];
}

function getRawGcpPayloads() {
  return [
    {
      instance_id: 'gce-ml-inference',
      resource_name: 'ml-forecast-runner',
      machine_type: 'Compute Engine (n2-standard-4)',
      zone: 'asia-south1',
      'compute.googleapis.com/instance/cpu/utilization': jitter(78, 5, 30, 92) / 100,
      'agent.googleapis.com/memory/percent_used': jitter(75, 4, 30, 90),
      net_cost_usd: 18.9,
    },
    {
      instance_id: 'gke-batch-jobs',
      resource_name: 'nightly-etl-cluster',
      machine_type: 'GKE Autopilot',
      zone: 'asia-south1',
      'compute.googleapis.com/instance/cpu/utilization': jitter(92, 4, 82, 98) / 100,
      'agent.googleapis.com/memory/percent_used': jitter(88, 3, 75, 96),
      net_cost_usd: 21.3,
    },
    {
      instance_id: 'disk-unused-gcp',
      resource_name: 'legacy-backup-pd-ssd',
      machine_type: 'Persistent Disk (500 GB)',
      zone: 'us-central1',
      'compute.googleapis.com/instance/cpu/utilization': 0,
      'agent.googleapis.com/memory/percent_used': 0,
      net_cost_usd: 8.5,
    },
  ];
}

const DEFAULT_ANOMALIES = [
  {
    id: 'anom-1',
    provider: 'GCP',
    resource: 'nightly-etl-cluster',
    title: 'Sudden CPU & Cost Spike Detected',
    detail:
      'CPU jumped above 90% baseline; daily spend +42% above moving average threshold.',
    severity: 'high',
    time: 'Live Check',
  },
  {
    id: 'anom-2',
    provider: 'AWS',
    resource: 'orders-postgres-main',
    title: 'High IOPS & Memory Saturation Warning',
    detail: 'Memory usage crossed 84% with sustained query queue growth.',
    severity: 'medium',
    time: 'Live Check',
  },
  {
    id: 'anom-3',
    provider: 'Azure',
    resource: 'central-india-egress',
    title: 'Unusual Outbound Data Transfer',
    detail: 'Cross-region egress traffic surged 2.8x compared to 7-day average.',
    severity: 'low',
    time: '4 hrs ago',
  },
];

function buildRecommendations(resources) {
  const recs = [];
  for (const r of resources) {
    if (r.status === 'idle') {
      const monthlySavings = Math.round(r.dailyCost * 30 * 0.65);
      if (monthlySavings <= 0) continue; // nothing to save (e.g. stopped instance)
      recs.push({
        id: `rec-${r.id}`,
        provider: r.provider,
        resource: `${r.name} (${r.service})`,
        issue: `Underutilized / Idle Resource (CPU ${r.cpu}%, RAM ${r.memory}%)`,
        action:
          r.cpu === 0
            ? 'Snapshot data to cold archive storage and delete unattached volume.'
            : 'Downsize to a smaller burstable tier or enable off-hours auto-stop.',
        monthlySavings,
        impact: monthlySavings >= 300 ? 'High Savings' : 'Quick Win',
      });
    }
  }
  return recs;
}

export async function collectAndNormalizeCloudData() {
  const useMock = process.env.USE_MOCK_CLOUD !== 'false';

  // ---- AWS: Try real CloudWatch first, fallback to mock ----
  // fetchAwsResources() returns null on failure (-> mock) and [] for an account with
  // no instances (-> show that truthfully instead of padding with fake instances).
  let awsResources;
  if (!useMock) {
    const realAws = await fetchAwsResources();
    if (realAws) {
      awsResources = realAws; // Already normalized by awsService
      console.log(`[Collector] Using REAL AWS data: ${awsResources.length} instances`);
    } else {
      console.log('[Collector] AWS unavailable, using mock AWS data.');
      awsResources = getRawAwsPayloads().map((item) => normalizeCloudPayload('AWS', item));
    }
  } else {
    awsResources = getRawAwsPayloads().map((item) => normalizeCloudPayload('AWS', item));
  }

  const azureResources = getRawAzurePayloads().map((item) => normalizeCloudPayload('Azure', item));
  const gcpResources = getRawGcpPayloads().map((item) => normalizeCloudPayload('GCP', item));

  const normalized = [...awsResources, ...azureResources, ...gcpResources];

  const recommendations = buildRecommendations(normalized);

  await saveResources(normalized);
  await saveAnomalies(DEFAULT_ANOMALIES);
  await saveRecommendations(recommendations);

  return normalized;
}
