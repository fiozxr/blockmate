import { useEffect, useState } from 'react';
import {
  LayoutDashboard,
  Globe,
  Bot,
  Cpu,
  Brain,
  Wrench,
  ScrollText,
  Settings,
  Box,
} from 'lucide-react';
import type { DashboardSnapshot } from './lib/types';
import { apiRequest } from './lib/api';
import { OverviewPage } from './pages/OverviewPage';
import { ConnectionPage } from './pages/ConnectionPage';
import { CompanionPage } from './pages/CompanionPage';
import { ProvidersPage } from './pages/ProvidersPage';
import { MemoryPage } from './pages/MemoryPage';
import { SkillsPage } from './pages/SkillsPage';
import { LogsPage } from './pages/LogsPage';
import { SettingsPage } from './pages/SettingsPage';

const NAV = [
  { id: 'overview', label: 'Overview', icon: LayoutDashboard },
  { id: 'connection', label: 'World Connection', icon: Globe },
  { id: 'companion', label: 'Companion', icon: Bot },
  { id: 'providers', label: 'AI Providers', icon: Cpu },
  { id: 'memory', label: 'Memory', icon: Brain },
  { id: 'skills', label: 'Skills', icon: Wrench },
  { id: 'logs', label: 'Logs', icon: ScrollText },
  { id: 'settings', label: 'Settings', icon: Settings },
] as const;

export default function App() {
  const [tab, setTab] = useState<string>('overview');
  const [snapshot, setSnapshot] = useState<DashboardSnapshot | null>(null);
  const [wsConnected, setWsConnected] = useState(false);
  const [memoryRefreshKey, setMemoryRefreshKey] = useState(0);

  const applyTheme = (theme: 'dark' | 'light') => {
    document.documentElement.classList.toggle('dark', theme === 'dark');
  };

  useEffect(() => {
    let ws: WebSocket | null = null;
    let reconnectTimer: number | null = null;
    let disposed = false;

    const loadInitial = async () => {
      try {
        const snap = await apiRequest<DashboardSnapshot>('/api/snapshot');
        if (!disposed) {
          setSnapshot(snap);
          applyTheme(snap.config.application.theme);
        }
      } catch {
        // retry via WS
      }
    };

    const connectWs = () => {
      if (disposed) return;
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      ws = new WebSocket(`${proto}//${window.location.host}/ws`);
      ws.onopen = () => setWsConnected(true);
      ws.onclose = () => {
        setWsConnected(false);
        if (!disposed) {
          reconnectTimer = window.setTimeout(connectWs, 2000);
        }
      };
      ws.onmessage = (ev) => {
        try {
          const msg = JSON.parse(ev.data as string) as { type: string; data: unknown };
          if (msg.type === 'snapshot') {
            const snap = msg.data as DashboardSnapshot;
            setSnapshot(snap);
            applyTheme(snap.config.application.theme);
            return;
          }
          setSnapshot((prev) => {
            if (!prev) return prev;
            switch (msg.type) {
              case 'auth.state':
                return { ...prev, auth: msg.data as DashboardSnapshot['auth'] };
              case 'discovery.servers':
                return { ...prev, discoveredServers: msg.data as DashboardSnapshot['discoveredServers'] };
              case 'connection.status':
                return { ...prev, connection: msg.data as DashboardSnapshot['connection'] };
              case 'world.state':
                return { ...prev, world: msg.data as DashboardSnapshot['world'] };
              case 'companion.status':
                return { ...prev, companion: msg.data as DashboardSnapshot['companion'] };
              case 'providers.updated':
                return { ...prev, providers: msg.data as DashboardSnapshot['providers'] };
              case 'config.updated': {
                const cfg = msg.data as DashboardSnapshot['config'];
                applyTheme(cfg.application.theme);
                return { ...prev, config: cfg };
              }
              case 'chat.message':
                return {
                  ...prev,
                  recentChat: [...prev.recentChat.slice(-99), msg.data as DashboardSnapshot['recentChat'][number]],
                };
              case 'companion.activity':
                return {
                  ...prev,
                  recentActivities: [
                    ...prev.recentActivities.slice(-99),
                    msg.data as DashboardSnapshot['recentActivities'][number],
                  ],
                };
              case 'log':
                return {
                  ...prev,
                  recentLogs: [...prev.recentLogs.slice(-499), msg.data as DashboardSnapshot['recentLogs'][number]],
                };
              case 'memory.updated':
                setMemoryRefreshKey((k) => k + 1);
                return prev;
              default:
                return prev;
            }
          });
        } catch {
          // ignore malformed WS frame
        }
      };
    };

    void loadInitial();
    connectWs();

    return () => {
      disposed = true;
      if (reconnectTimer) window.clearTimeout(reconnectTimer);
      ws?.close();
    };
  }, []);

  if (!snapshot) {
    return (
      <div className="flex h-screen items-center justify-center bg-zinc-950 text-zinc-400">
        <div className="flex items-center gap-3 text-sm">
          <Box className="h-5 w-5 animate-pulse text-emerald-500" />
          Connecting to BLOCKMATE backend...
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-h-screen bg-zinc-50 text-zinc-900 dark:bg-zinc-950 dark:text-zinc-100">
      {/* Sidebar */}
      <aside className="sticky top-0 flex h-screen w-60 shrink-0 flex-col border-r border-zinc-200 bg-white dark:border-zinc-800/80 dark:bg-zinc-950">
        <div className="flex items-center gap-2.5 px-5 py-5">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-emerald-600 text-white">
            <Box className="h-5 w-5" />
          </div>
          <div>
            <div className="text-sm font-bold tracking-wider">BLOCKMATE</div>
            <div className="text-[10px] text-zinc-500">Bedrock AI Companion</div>
          </div>
        </div>

        <nav className="flex-1 space-y-1 px-3">
          {NAV.map((item) => {
            const Icon = item.icon;
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                onClick={() => setTab(item.id)}
                className={`flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-sm font-medium transition ${
                  active
                    ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
                    : 'text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-900 dark:hover:text-zinc-100'
                }`}
              >
                <Icon className="h-4 w-4" />
                {item.label}
              </button>
            );
          })}
        </nav>

        <div className="border-t border-zinc-200 px-4 py-3 text-[11px] text-zinc-500 dark:border-zinc-800/80 space-y-2">
          <div className="flex items-center gap-2">
            <span className={`h-2 w-2 rounded-full ${wsConnected ? 'bg-emerald-500' : 'bg-rose-500'}`} />
            {wsConnected ? 'Backend Connected' : 'Reconnecting...'}
          </div>
          <div className="flex flex-wrap gap-x-3 gap-y-1 text-[10px]">
            <a href="/landing" target="_blank" rel="noreferrer" className="hover:text-emerald-500">Landing</a>
            <a href="https://github.com/fiozxr/blockmate" target="_blank" rel="noreferrer" className="hover:text-emerald-500">GitHub</a>
            <a href="https://github.com/fiozxr/blockmate/issues" target="_blank" rel="noreferrer" className="hover:text-emerald-500">Issues</a>
            <a href="mailto:fiozurrahman@gmail.com" className="hover:text-emerald-500">Support</a>
          </div>
          <div className="font-mono text-[10px] text-zinc-500">v{snapshot.version} · localhost</div>
        </div>
      </aside>

      {/* Main Content */}
      <main className="flex-1 overflow-y-auto p-6 lg:p-8">
        <div className="mx-auto max-w-6xl">
          {tab === 'overview' && (
            <OverviewPage
              snapshot={snapshot}
              onNavigate={setTab}
              onAuthUpdate={(auth) => setSnapshot((prev) => (prev ? { ...prev, auth } : prev))}
            />
          )}
          {tab === 'connection' && (
            <ConnectionPage
              connection={snapshot.connection}
              servers={snapshot.discoveredServers}
              onServersUpdate={(discoveredServers) =>
                setSnapshot((prev) => (prev ? { ...prev, discoveredServers } : prev))
              }
            />
          )}
          {tab === 'companion' && (
            <CompanionPage
              companion={snapshot.companion}
              chat={snapshot.recentChat}
              activities={snapshot.recentActivities}
            />
          )}
          {tab === 'providers' && <ProvidersPage providers={snapshot.providers} />}
          {tab === 'memory' && <MemoryPage refreshKey={memoryRefreshKey} />}
          {tab === 'skills' && (
            <SkillsPage skills={snapshot.skills} connected={snapshot.connection.state === 'CONNECTED'} />
          )}
          {tab === 'logs' && (
            <LogsPage
              logs={snapshot.recentLogs}
              onClear={() => setSnapshot((prev) => (prev ? { ...prev, recentLogs: [] } : prev))}
            />
          )}
          {tab === 'settings' && (
            <SettingsPage
              config={snapshot.config}
              auth={snapshot.auth}
              onThemeChange={applyTheme}
              onAuthUpdate={(auth) => setSnapshot((prev) => (prev ? { ...prev, auth } : prev))}
            />
          )}
        </div>
      </main>
    </div>
  );
}
