import { Heart, Drumstick, MapPin, Cpu, HardDrive, Activity, Bot, Globe } from 'lucide-react';
import type { DashboardSnapshot } from '../lib/types';
import { formatDuration } from '../lib/api';
import { ConnectionBadge } from '../components/StatusBadge';
import { AuthCard } from '../components/AuthCard';

export function OverviewPage({
  snapshot,
  onNavigate,
}: {
  snapshot: DashboardSnapshot;
  onNavigate: (tab: string) => void;
}) {
  const { connection, world, companion, auth } = snapshot;
  const pos = world.position;

  const stats = [
    {
      label: 'Health',
      value: `${world.health.toFixed(0)} / ${world.maxHealth.toFixed(0)}`,
      icon: Heart,
      accent: 'text-rose-500',
    },
    {
      label: 'Hunger',
      value: `${world.hunger.toFixed(0)} / ${world.maxHunger.toFixed(0)}`,
      icon: Drumstick,
      accent: 'text-amber-500',
    },
    {
      label: 'Position',
      value: world.connected ? `${pos.x.toFixed(0)}, ${pos.y.toFixed(0)}, ${pos.z.toFixed(0)}` : '—',
      icon: MapPin,
      accent: 'text-sky-500',
    },
    {
      label: 'Uptime',
      value: formatDuration(companion.metrics.uptimeMs),
      icon: Activity,
      accent: 'text-emerald-500',
    },
    {
      label: 'Memory (RSS)',
      value: `${companion.metrics.memoryRssMb.toFixed(1)} MB`,
      icon: HardDrive,
      accent: 'text-indigo-500',
    },
    {
      label: 'CPU Usage',
      value: `${companion.metrics.cpuPercent.toFixed(1)}%`,
      icon: Cpu,
      accent: 'text-violet-500',
    },
  ];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">Overview</h1>
          <p className="text-sm text-zinc-500 dark:text-zinc-400">
            Live status of your autonomous Minecraft Bedrock companion.
          </p>
        </div>
        <div className="flex items-center gap-3">
          <ConnectionBadge state={connection.state} />
          <button onClick={() => onNavigate('connection')} className="btn-secondary">
            <Globe className="h-4 w-4" />
            Worlds
          </button>
          <button onClick={() => onNavigate('companion')} className="btn-primary">
            <Bot className="h-4 w-4" />
            Open Companion
          </button>
        </div>
      </div>

      <AuthCard auth={auth} />

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {stats.map((s) => {
          const Icon = s.icon;
          return (
            <div key={s.label} className="card p-4">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium uppercase tracking-wider text-zinc-500">{s.label}</span>
                <Icon className={`h-4 w-4 ${s.accent}`} />
              </div>
              <div className="mt-2 font-mono text-xl font-semibold">{s.value}</div>
            </div>
          );
        })}
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <div className="card p-5 space-y-3">
          <h3 className="text-sm font-semibold">World & Connection</h3>
          <div className="grid grid-cols-2 gap-3 text-sm">
            <div>
              <div className="text-xs text-zinc-500">Target World</div>
              <div className="mt-0.5 font-medium">
                {connection.target ? connection.target.name ?? `${connection.target.host}:${connection.target.port}` : 'None'}
              </div>
            </div>
            <div>
              <div className="text-xs text-zinc-500">Transport</div>
              <div className="mt-0.5 font-mono text-xs">{connection.transport ?? '—'}</div>
            </div>
            <div>
              <div className="text-xs text-zinc-500">Protocol Version</div>
              <div className="mt-0.5 font-mono text-xs">{connection.protocolVersion ?? 'auto'}</div>
            </div>
            <div>
              <div className="text-xs text-zinc-500">Movement Authority</div>
              <div className="mt-0.5 font-mono text-xs">{connection.movementAuthority}</div>
            </div>
          </div>
          {connection.error && (
            <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-400">
              {connection.error.code}: {connection.error.message}
            </div>
          )}
        </div>

        <div className="card p-5 space-y-3">
          <h3 className="text-sm font-semibold">AI & Agent Runtime</h3>
          <div className="grid grid-cols-2 gap-3 text-sm">
            <div>
              <div className="text-xs text-zinc-500">Active Provider</div>
              <div className="mt-0.5 font-medium">{companion.activeProviderName ?? 'None'}</div>
            </div>
            <div>
              <div className="text-xs text-zinc-500">Active Model</div>
              <div className="mt-0.5 font-mono text-xs">{companion.activeModel ?? '—'}</div>
            </div>
            <div>
              <div className="text-xs text-zinc-500">Current Task</div>
              <div className="mt-0.5 truncate font-medium">{companion.activeTask?.title ?? 'Idle'}</div>
            </div>
            <div>
              <div className="text-xs text-zinc-500">LLM Requests / Avg Latency</div>
              <div className="mt-0.5 font-mono text-xs">
                {companion.metrics.llmRequestsTotal} ({companion.metrics.llmAvgLatencyMs} ms)
              </div>
            </div>
          </div>
          {!companion.aiAvailable && companion.aiPausedReason && (
            <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-400">
              AI paused: {companion.aiPausedReason}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
