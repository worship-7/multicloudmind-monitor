import {
  Activity,
  BrainCircuit,
  Cloud,
  LayoutDashboard,
  RefreshCw,
  Server,
  TrendingDown,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import './App.css';
import AnomalyFeed from './components/AnomalyFeed';
import ChartsSection from './components/ChartsSection';
import OptimizationPanel from './components/OptimizationPanel';
import ResourceTable from './components/ResourceTable';
import SummaryCards from './components/SummaryCards';
import { fetchDashboardData } from './services/api';

const NAV_ITEMS = [
  { id: 'overview', label: 'Unified Overview', icon: LayoutDashboard },
  { id: 'predictions', label: 'AI Predictions & Alerts', icon: BrainCircuit },
  { id: 'optimize', label: 'Cost Optimization', icon: TrendingDown },
  { id: 'resources', label: 'Cloud Resources', icon: Server },
];

const PROVIDERS = ['ALL', 'AWS', 'Azure', 'GCP'];
const TIME_RANGES = ['24H', '7D', '30D'];

export default function App() {
  const [activeTab, setActiveTab] = useState('overview');
  const [providerFilter, setProviderFilter] = useState('ALL');
  const [timeRange, setTimeRange] = useState('7D');
  const [loading, setLoading] = useState(true);
  const [appliedIds, setAppliedIds] = useState([]);

  const [dashboard, setDashboard] = useState({
    mode: 'demo',
    resources: [],
    utilizationSeries: [],
    costForecast: [],
    anomalies: [],
    recommendations: [],
  });

  useEffect(() => {
    let active = true;
    fetchDashboardData(providerFilter, timeRange).then((data) => {
      if (!active) return;
      setDashboard(data);
      setLoading(false);
    });
    return () => {
      active = false;
    };
  }, [providerFilter, timeRange]);

  const handleRefresh = async () => {
    setLoading(true);
    const data = await fetchDashboardData(providerFilter, timeRange);
    setDashboard(data);
    setLoading(false);
  };

  const handleToggleApply = (id) => {
    setAppliedIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="brand">
          <div className="brand-logo">
            <Cloud size={22} />
          </div>
          <div>
            <h1>MultiCloudMind</h1>
            <span>Monitor • Predict • Optimize</span>
          </div>
        </div>

        <nav className="nav-menu">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.id}
                type="button"
                className={`nav-btn ${activeTab === item.id ? 'active' : ''}`}
                onClick={() => setActiveTab(item.id)}
              >
                <Icon size={18} />
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="sidebar-footer">
          <div className={`connection-box ${loading && dashboard.resources.length === 0 ? 'live' : dashboard.mode}`}>
            <Activity size={15} />
            <div>
              <strong>
                {loading && dashboard.resources.length === 0
                  ? 'Connecting to Cloud API...'
                  : dashboard.mode === 'live'
                    ? 'Live Backend Connected'
                    : 'Demo Mode (Mock Data)'}
              </strong>
              <p>
                {loading && dashboard.resources.length === 0
                  ? 'Waking backend & syncing AWS'
                  : dashboard.mode === 'live'
                    ? 'Streaming live AWS + cloud data'
                    : 'Backend unreachable — showing demo data'}
              </p>
            </div>
          </div>
        </div>
      </aside>

      <main className="main-content">
        <header className="topbar">
          <div>
            <h2>
              {NAV_ITEMS.find((n) => n.id === activeTab)?.label || 'MultiCloudMind Monitor'}
            </h2>
            <p className="subtitle">
              Single pane of glass across AWS, Microsoft Azure & Google Cloud Platform
            </p>
          </div>

          <div className="controls">
            <div className="filter-group" role="group" aria-label="Filter by cloud provider">
              {PROVIDERS.map((p) => (
                <button
                  key={p}
                  type="button"
                  className={`filter-btn ${providerFilter === p ? 'active' : ''}`}
                  onClick={() => setProviderFilter(p)}
                >
                  {p === 'ALL' ? 'All Clouds' : p}
                </button>
              ))}
            </div>

            <div className="filter-group" role="group" aria-label="Time range">
              {TIME_RANGES.map((range) => (
                <button
                  key={range}
                  type="button"
                  className={`filter-btn ${timeRange === range ? 'active' : ''}`}
                  onClick={() => setTimeRange(range)}
                >
                  {range}
                </button>
              ))}
            </div>

            <button
              type="button"
              className="refresh-btn"
              onClick={handleRefresh}
              disabled={loading}
              title="Refresh metrics"
            >
              <RefreshCw size={15} className={loading ? 'spin' : ''} />
              <span>Refresh</span>
            </button>
          </div>
        </header>

        <SummaryCards
          resources={dashboard.resources}
          recommendations={dashboard.recommendations}
          anomalies={dashboard.anomalies}
          appliedIds={appliedIds}
        />

        {activeTab === 'overview' && (
          <>
            <ChartsSection
              utilizationSeries={dashboard.utilizationSeries}
              costForecast={dashboard.costForecast}
              resources={dashboard.resources}
              providerFilter={providerFilter}
              showForecast
            />
            <div className="split-grid">
              <AnomalyFeed anomalies={dashboard.anomalies} />
              <OptimizationPanel
                recommendations={dashboard.recommendations}
                appliedIds={appliedIds}
                onToggleApply={handleToggleApply}
              />
            </div>
            <ResourceTable resources={dashboard.resources} />
          </>
        )}

        {activeTab === 'predictions' && (
          <>
            <ChartsSection
              utilizationSeries={dashboard.utilizationSeries}
              costForecast={dashboard.costForecast}
              resources={dashboard.resources}
              providerFilter={providerFilter}
              showForecast
            />
            <AnomalyFeed anomalies={dashboard.anomalies} />
          </>
        )}

        {activeTab === 'optimize' && (
          <OptimizationPanel
            recommendations={dashboard.recommendations}
            appliedIds={appliedIds}
            onToggleApply={handleToggleApply}
          />
        )}

        {activeTab === 'resources' && <ResourceTable resources={dashboard.resources} />}
      </main>
    </div>
  );
}
