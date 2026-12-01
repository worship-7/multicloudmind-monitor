-- Run this SQL in your Supabase Dashboard -> SQL Editor -> New Query

create table if not exists public.cloud_resources (
  id text primary key,
  name text not null,
  provider text not null check (provider in ('AWS', 'Azure', 'GCP')),
  service text not null,
  region text not null,
  cpu integer not null check (cpu between 0 and 100),
  memory integer not null check (memory between 0 and 100),
  daily_cost numeric(10, 2) not null check (daily_cost >= 0),
  status text not null check (status in ('healthy', 'warning', 'idle')),
  updated_at timestamptz default now()
);

create table if not exists public.anomaly_alerts (
  id text primary key,
  provider text not null check (provider in ('AWS', 'Azure', 'GCP')),
  resource text not null,
  title text not null,
  detail text not null,
  severity text not null check (severity in ('high', 'medium', 'low')),
  time text not null,
  created_at timestamptz default now()
);

create table if not exists public.cost_recommendations (
  id text primary key,
  provider text not null check (provider in ('AWS', 'Azure', 'GCP')),
  resource text not null,
  issue text not null,
  action text not null,
  monthly_savings integer not null,
  impact text not null,
  updated_at timestamptz default now()
);

-- Security: these tables are exposed through Supabase's public REST API. Enable Row Level
-- Security with NO policies so the public anon key cannot read or write them. The backend
-- uses the service-role key, which bypasses RLS, so it keeps working.
alter table public.cloud_resources enable row level security;
alter table public.anomaly_alerts enable row level security;
alter table public.cost_recommendations enable row level security;
