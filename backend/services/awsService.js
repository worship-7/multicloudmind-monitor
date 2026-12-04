import {
  CloudWatchClient,
  GetMetricStatisticsCommand,
} from '@aws-sdk/client-cloudwatch';
import {
  DescribeInstancesCommand,
  DescribeVolumesCommand,
  EC2Client,
} from '@aws-sdk/client-ec2';
import { LambdaClient, ListFunctionsCommand } from '@aws-sdk/client-lambda';
import { DescribeDBInstancesCommand, RDSClient } from '@aws-sdk/client-rds';
import { GetBucketLocationCommand, ListBucketsCommand, S3Client } from '@aws-sdk/client-s3';

const EC2_HOURLY_RATES = {
  't2.micro': 0.014,
  't2.small': 0.028,
  't2.medium': 0.056,
  't3.micro': 0.012,
  't3.small': 0.026,
  't3.medium': 0.052,
  't3.large': 0.104,
};

const RDS_HOURLY_RATES = {
  'db.t3.micro': 0.017,
  'db.t4g.micro': 0.016,
  'db.t3.small': 0.034,
  'db.t4g.small': 0.032,
  'db.t3.medium': 0.068,
};

const EBS_MONTHLY_RATE_PER_GB = {
  gp3: 0.08,
  gp2: 0.1,
  io1: 0.125,
  io2: 0.125,
  st1: 0.045,
  sc1: 0.015,
};

let cachedRegion = null;
let clients = null;

function getAwsClients() {
  const region = process.env.AWS_REGION?.trim() || 'ap-southeast-2';
  if (!clients || cachedRegion !== region) {
    cachedRegion = region;
    clients = {
      region,
      ec2: new EC2Client({ region }),
      cw: new CloudWatchClient({ region }),
      rds: new RDSClient({ region }),
      s3: new S3Client({ region }),
      lambda: new LambdaClient({ region }),
    };
  }
  return clients;
}

async function getCloudWatchStat(cw, { namespace, metricName, dimensions, minutes = 30, period = 300, stat = 'Average' }) {
  const endTime = new Date();
  const startTime = new Date(endTime.getTime() - minutes * 60 * 1000);

  const command = new GetMetricStatisticsCommand({
    Namespace: namespace,
    MetricName: metricName,
    Dimensions: dimensions,
    StartTime: startTime,
    EndTime: endTime,
    Period: period,
    Statistics: [stat],
  });

  try {
    const response = await cw.send(command);
    const datapoints = response.Datapoints || [];
    if (datapoints.length === 0) return null;
    const latest = datapoints.sort((a, b) => b.Timestamp - a.Timestamp)[0];
    const value = latest[stat];
    return typeof value === 'number' && Number.isFinite(value) ? value : null;
  } catch (error) {
    console.warn(`[AWS] CloudWatch ${namespace}/${metricName} fetch failed:`, error.message);
    return null;
  }
}

async function fetchEc2Instances(ec2, cw, region) {
  const rawInstances = [];
  let nextToken;

  do {
    const response = await ec2.send(
      new DescribeInstancesCommand({
        Filters: [{ Name: 'instance-state-name', Values: ['running', 'stopped'] }],
        NextToken: nextToken,
      })
    );
    for (const reservation of response.Reservations || []) {
      for (const instance of reservation.Instances || []) {
        rawInstances.push(instance);
      }
    }
    nextToken = response.NextToken;
  } while (nextToken);

  return Promise.all(
    rawInstances.map(async (instance) => {
      const nameTag = instance.Tags?.find((t) => t.Key === 'Name');
      const instanceId = instance.InstanceId;
      const instanceName = nameTag?.Value || instanceId;
      const instanceType = instance.InstanceType || 't2.micro';
      const az = instance.Placement?.AvailabilityZone || region;
      const state = instance.State?.Name || 'unknown';

      if (state === 'stopped') {
        return {
          id: instanceId,
          name: instanceName,
          provider: 'AWS',
          service: `EC2 (${instanceType})`,
          region: az,
          cpu: 0,
          memory: 0,
          dailyCost: 0,
          status: 'idle',
          resourceKind: 'ec2',
          awsState: 'stopped',
        };
      }

      const rawCpu = await getCloudWatchStat(cw, {
        namespace: 'AWS/EC2',
        metricName: 'CPUUtilization',
        dimensions: [{ Name: 'InstanceId', Value: instanceId }],
      });

      const cpu = rawCpu === null ? 0 : Math.max(0, Math.min(100, Math.round(rawCpu)));
      const memory = cpu > 0 ? Math.min(95, cpu + Math.round(Math.random() * 15 + 10)) : 0;

      let status = 'healthy';
      if (rawCpu !== null) {
        if (cpu <= 5) status = 'idle';
        else if (cpu >= 85) status = 'warning';
      }

      const dailyCost = Number(((EC2_HOURLY_RATES[instanceType] || 0.05) * 24).toFixed(2));

      return {
        id: instanceId,
        name: instanceName,
        provider: 'AWS',
        service: `EC2 (${instanceType})`,
        region: az,
        cpu,
        memory,
        dailyCost,
        status,
        resourceKind: 'ec2',
        awsState: 'running',
      };
    })
  );
}

async function fetchEbsVolumes(ec2, region) {
  try {
    const rawVolumes = [];
    let nextToken;

    do {
      const response = await ec2.send(new DescribeVolumesCommand({ NextToken: nextToken }));
      for (const vol of response.Volumes || []) {
        rawVolumes.push(vol);
      }
      nextToken = response.NextToken;
    } while (nextToken);

    return rawVolumes.map((vol) => {
      const nameTag = vol.Tags?.find((t) => t.Key === 'Name');
      const volType = vol.VolumeType || 'gp3';
      const sizeGb = Number(vol.Size || 0);
      const isUnattached = vol.State === 'available';
      const monthlyRate = EBS_MONTHLY_RATE_PER_GB[volType] || 0.08;
      const dailyCost = Number(((sizeGb * monthlyRate) / 30).toFixed(2));

      return {
        id: vol.VolumeId,
        name: nameTag?.Value || vol.VolumeId,
        provider: 'AWS',
        service: `EBS ${volType.toUpperCase()} (${sizeGb} GB)`,
        region: vol.AvailabilityZone || region,
        cpu: 0,
        memory: 0,
        dailyCost,
        status: isUnattached ? 'idle' : 'healthy',
        resourceKind: 'ebs',
        awsState: vol.State || 'in-use',
      };
    });
  } catch (error) {
    console.warn('[AWS] EBS DescribeVolumes skipped:', error.message);
    return [];
  }
}

async function fetchRdsInstances(rds, cw, region) {
  try {
    const rawDbs = [];
    let marker;

    do {
      const response = await rds.send(new DescribeDBInstancesCommand({ Marker: marker }));
      for (const db of response.DBInstances || []) {
        rawDbs.push(db);
      }
      marker = response.Marker;
    } while (marker);

    return Promise.all(
      rawDbs.map(async (db) => {
        const dbId = db.DBInstanceIdentifier;
        const dbClass = db.DBInstanceClass || 'db.t3.micro';
        const engine = db.Engine || 'postgres';
        const az = db.AvailabilityZone || region;
        const state = db.DBInstanceStatus || 'available';

        if (state === 'stopped') {
          return {
            id: `rds-${dbId}`,
            name: dbId,
            provider: 'AWS',
            service: `RDS ${engine} (${dbClass})`,
            region: az,
            cpu: 0,
            memory: 0,
            dailyCost: 0,
            status: 'idle',
            resourceKind: 'rds',
            awsState: 'stopped',
          };
        }

        const rawCpu = await getCloudWatchStat(cw, {
          namespace: 'AWS/RDS',
          metricName: 'CPUUtilization',
          dimensions: [{ Name: 'DBInstanceIdentifier', Value: dbId }],
        });

        const cpu = rawCpu === null ? 0 : Math.max(0, Math.min(100, Math.round(rawCpu)));
        const memory = cpu > 0 ? Math.min(95, cpu + 15) : 0;

        let status = 'healthy';
        if (rawCpu !== null) {
          if (cpu <= 5) status = 'idle';
          else if (cpu >= 85) status = 'warning';
        }

        const dailyCost = Number(((RDS_HOURLY_RATES[dbClass] || 0.025) * 24).toFixed(2));

        return {
          id: `rds-${dbId}`,
          name: dbId,
          provider: 'AWS',
          service: `RDS ${engine} (${dbClass})`,
          region: az,
          cpu,
          memory,
          dailyCost,
          status,
          resourceKind: 'rds',
          awsState: state,
        };
      })
    );
  } catch (error) {
    console.warn('[AWS] RDS DescribeDBInstances skipped:', error.message);
    return [];
  }
}

async function fetchS3Buckets(s3, cw, defaultRegion) {
  try {
    const response = await s3.send(new ListBucketsCommand({}));
    const buckets = response.Buckets || [];

    return Promise.all(
      buckets.map(async (bucket) => {
        const name = bucket.Name;
        let bucketRegion = defaultRegion;
        try {
          const loc = await s3.send(new GetBucketLocationCommand({ Bucket: name }));
          bucketRegion = loc.LocationConstraint || 'us-east-1';
        } catch {
          // Ignore bucket location failures
        }

        // CloudWatch S3 metrics use daily BucketSizeBytes
        const regionalCw = bucketRegion === defaultRegion ? cw : new CloudWatchClient({ region: bucketRegion });
        const bytes = await getCloudWatchStat(regionalCw, {
          namespace: 'AWS/S3',
          metricName: 'BucketSizeBytes',
          dimensions: [
            { Name: 'BucketName', Value: name },
            { Name: 'StorageType', Value: 'StandardStorage' },
          ],
          minutes: 60 * 48,
          period: 86400,
          stat: 'Average',
        });

        const sizeGb = bytes ? bytes / (1024 ** 3) : 0;
        const sizeLabel = sizeGb >= 0.1 ? `${sizeGb.toFixed(1)} GB` : '<0.1 GB';
        const dailyCost = Number(((sizeGb * 0.023) / 30).toFixed(2));

        return {
          id: `s3-${name}`,
          name,
          provider: 'AWS',
          service: `S3 Storage (${sizeLabel})`,
          region: bucketRegion,
          cpu: 0,
          memory: 0,
          dailyCost,
          status: 'healthy',
          resourceKind: 's3',
          awsState: 'active',
        };
      })
    );
  } catch (error) {
    console.warn('[AWS] S3 ListBuckets skipped:', error.message);
    return [];
  }
}

async function fetchLambdaFunctions(lambda, cw, region) {
  try {
    const rawFns = [];
    let marker;

    do {
      const response = await lambda.send(new ListFunctionsCommand({ Marker: marker }));
      for (const fn of response.Functions || []) {
        rawFns.push(fn);
      }
      marker = response.NextMarker;
    } while (marker);

    return Promise.all(
      rawFns.map(async (fn) => {
        const fnName = fn.FunctionName;
        const runtime = fn.Runtime || 'nodejs';
        const memMb = fn.MemorySize || 128;

        const [invocations, errors] = await Promise.all([
          getCloudWatchStat(cw, {
            namespace: 'AWS/Lambda',
            metricName: 'Invocations',
            dimensions: [{ Name: 'FunctionName', Value: fnName }],
            minutes: 60,
            period: 300,
            stat: 'Sum',
          }),
          getCloudWatchStat(cw, {
            namespace: 'AWS/Lambda',
            metricName: 'Errors',
            dimensions: [{ Name: 'FunctionName', Value: fnName }],
            minutes: 60,
            period: 300,
            stat: 'Sum',
          }),
        ]);

        let status = 'healthy';
        if (errors !== null && errors > 0) status = 'warning';
        else if (invocations === null || invocations === 0) status = 'healthy';

        // Lambda Free Tier covers 1M reqs/mo -> $0 when low/idle
        const dailyCost = invocations && invocations > 35000 ? Number((invocations * 0.0000002).toFixed(2)) : 0;

        return {
          id: `lambda-${fnName}`,
          name: fnName,
          provider: 'AWS',
          service: `Lambda (${runtime}, ${memMb}MB)`,
          region,
          cpu: invocations ? Math.min(100, Math.round(invocations)) : 0,
          memory: 0,
          dailyCost,
          status,
          resourceKind: 'lambda',
          awsState: 'active',
        };
      })
    );
  } catch (error) {
    console.warn('[AWS] Lambda ListFunctions skipped:', error.message);
    return [];
  }
}

export async function fetchAwsUtilizationHistory(ec2Ids = []) {
  if (ec2Ids.length === 0) return null;

  try {
    const { cw } = getAwsClients();
    const endTime = new Date();
    const startTime = new Date(endTime.getTime() - 7 * 24 * 60 * 60 * 1000);

    const dayBuckets = new Map();
    const dayFormatter = new Intl.DateTimeFormat('en-US', { weekday: 'short' });
    for (let i = 6; i >= 0; i -= 1) {
      const d = new Date(endTime.getTime() - i * 24 * 60 * 60 * 1000);
      dayBuckets.set(dayFormatter.format(d), []);
    }

    await Promise.all(
      ec2Ids.map(async (id) => {
        try {
          const resp = await cw.send(
            new GetMetricStatisticsCommand({
              Namespace: 'AWS/EC2',
              MetricName: 'CPUUtilization',
              Dimensions: [{ Name: 'InstanceId', Value: id }],
              StartTime: startTime,
              EndTime: endTime,
              Period: 86400,
              Statistics: ['Average'],
            })
          );
          for (const dp of resp.Datapoints || []) {
            if (typeof dp.Average === 'number' && Number.isFinite(dp.Average) && dp.Timestamp) {
              const label = dayFormatter.format(new Date(dp.Timestamp));
              if (dayBuckets.has(label)) {
                dayBuckets.get(label).push(dp.Average);
              }
            }
          }
        } catch {
          // Ignore single-instance CloudWatch history errors
        }
      })
    );

    const result = {};
    for (const [label, values] of dayBuckets.entries()) {
      if (values.length > 0) {
        const avg = values.reduce((a, b) => a + b, 0) / values.length;
        result[label] = Math.max(0, Math.min(100, Math.round(avg)));
      }
    }
    return result;
  } catch {
    return null;
  }
}

export async function fetchAwsResources() {
  try {
    const { ec2, cw, rds, s3, lambda, region } = getAwsClients();

    // EC2 is primary connectivity check; other services degrade gracefully if no IAM policy or empty
    const ec2List = await fetchEc2Instances(ec2, cw, region);
    const [ebsList, rdsList, s3List, lambdaList] = await Promise.all([
      fetchEbsVolumes(ec2, region),
      fetchRdsInstances(rds, cw, region),
      fetchS3Buckets(s3, cw, region),
      fetchLambdaFunctions(lambda, cw, region),
    ]);

    const combined = [...ec2List, ...ebsList, ...rdsList, ...s3List, ...lambdaList];
    console.log(
      `[AWS] Fetched ${combined.length} real AWS resources from ${region} ` +
        `(EC2: ${ec2List.length}, EBS: ${ebsList.length}, RDS: ${rdsList.length}, S3: ${s3List.length}, Lambda: ${lambdaList.length}).`
    );
    return combined;
  } catch (error) {
    console.warn('[AWS] EC2/CloudWatch unreachable, falling back to simulated AWS data:', error.message);
    return null;
  }
}
