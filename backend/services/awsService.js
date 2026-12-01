import {
  CloudWatchClient,
  GetMetricStatisticsCommand,
} from '@aws-sdk/client-cloudwatch';
import { EC2Client, paginateDescribeInstances } from '@aws-sdk/client-ec2';

// Clients are created lazily so they pick up env vars loaded by dotenv
// (module-level construction ran before .env was read).
let clients = null;
function getClients() {
  if (!clients) {
    const region = process.env.AWS_REGION || 'ap-southeast-2';
    clients = {
      region,
      ec2: new EC2Client({ region }),
      cw: new CloudWatchClient({ region }),
    };
  }
  return clients;
}

// On-demand Linux hourly USD rates (approximate). Unknown types fall back to DEFAULT_HOURLY_RATE.
const HOURLY_RATES = {
  't2.micro': 0.014,
  't2.small': 0.028,
  't2.medium': 0.056,
  't3.micro': 0.012,
  't3.small': 0.026,
  't3.medium': 0.052,
  't3.large': 0.104,
};
const DEFAULT_HOURLY_RATE = 0.05;

/**
 * Returns the latest 5-minute average of an EC2 metric, or `null` when CloudWatch
 * has no datapoints / the call failed. (Previously both cases returned 0, which made
 * API failures look like 0% CPU and triggered false "idle resource" recommendations.)
 */
async function getInstanceMetric(instanceId, metricName) {
  const { cw } = getClients();
  const endTime = new Date();
  // Basic EC2 monitoring publishes every 5 min; a 1-hour window with a 1-hour period
  // is not aligned to those buckets and frequently returns nothing.
  const startTime = new Date(endTime.getTime() - 30 * 60 * 1000);

  try {
    const response = await cw.send(
      new GetMetricStatisticsCommand({
        Namespace: 'AWS/EC2',
        MetricName: metricName,
        Dimensions: [{ Name: 'InstanceId', Value: instanceId }],
        StartTime: startTime,
        EndTime: endTime,
        Period: 300,
        Statistics: ['Average'],
      })
    );
    const datapoints = response.Datapoints || [];
    if (datapoints.length === 0) return null;
    const latest = [...datapoints].sort((a, b) => b.Timestamp - a.Timestamp)[0];
    return latest.Average ?? null;
  } catch (error) {
    console.warn(`[AWS] CloudWatch ${metricName} failed for ${instanceId}:`, error.message);
    return null;
  }
}

async function describeInstance(instance) {
  const nameTag = instance.Tags?.find((t) => t.Key === 'Name');
  const instanceId = instance.InstanceId;
  const instanceType = instance.InstanceType || 't2.micro';
  const state = instance.State?.Name || 'unknown';
  const running = state === 'running';

  // Stopped instances publish no metrics; don't spend API calls on them.
  const cpuRaw = running ? await getInstanceMetric(instanceId, 'CPUUtilization') : null;
  const metricsAvailable = cpuRaw !== null;
  const cpu = metricsAvailable ? Math.round(cpuRaw) : 0;

  // Memory needs the CloudWatch agent, so it is only an estimate (derived from CPU).
  const memory = metricsAvailable && cpu > 0 ? Math.min(95, cpu + Math.round(Math.random() * 15 + 10)) : 0;

  let status = 'healthy';
  if (!running) status = 'idle';
  else if (metricsAvailable && cpu <= 5) status = 'idle';
  else if (metricsAvailable && cpu >= 85) status = 'warning';
  // Running with no metrics (new instance / API error) stays 'healthy' rather than 'idle'.

  // Stopped instances do not incur compute charges.
  const hourly = HOURLY_RATES[instanceType] ?? DEFAULT_HOURLY_RATE;
  const dailyCost = running ? Number((hourly * 24).toFixed(2)) : 0;

  return {
    id: instanceId,
    name: nameTag?.Value || instanceId,
    provider: 'AWS',
    service: `EC2 (${instanceType})`,
    region: instance.Placement?.AvailabilityZone || getClients().region,
    cpu,
    memory,
    dailyCost,
    status,
  };
}

/**
 * Returns an array of normalized AWS resources (possibly empty when the account has
 * no instances), or `null` when AWS could not be reached (caller falls back to mock).
 */
export async function fetchAwsResources() {
  const { ec2, region } = getClients();
  try {
    const rawInstances = [];
    const pages = paginateDescribeInstances(
      { client: ec2 },
      { Filters: [{ Name: 'instance-state-name', Values: ['running', 'stopped'] }] }
    );
    for await (const page of pages) {
      for (const reservation of page.Reservations || []) {
        rawInstances.push(...(reservation.Instances || []));
      }
    }

    // Query CloudWatch for all instances concurrently instead of one-by-one.
    const instances = await Promise.all(rawInstances.map(describeInstance));

    console.log(`[AWS] Fetched ${instances.length} real EC2 instances from ${region}.`);
    return instances;
  } catch (error) {
    console.warn('[AWS] EC2 fetch failed, using simulated data:', error.message);
    return null; // null = fallback to mock
  }
}
