import { Heart, Drumstick, MapPin, Cpu, HardDrive, Activity, Bot, Globe, CheckCircle2, Circle, ArrowRight } from 'lucide-react';
import type { DashboardSnapshot } from '../lib/types';
import { formatDuration } from '../lib/api';
import { ConnectionBadge } from '../components/StatusBadge';
import { AuthCard } from '../components/AuthCard';

export function OverviewPage({
  snapshot,
  onNavigate,
  onAuthUpdate,
}: {
  snapshot: DashboardSnapshot;
  onNavigate: (tab: string) => void;
  onAuthUpdate?: (auth: DashboardSnapshot['auth']) => void;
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

      <AuthCard auth={auth} onAuthUpdate={onAuthUpdate} />

      {/* Live End-User Setup Checklist */}
      <div className="card p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold">Quick Setup Checklist — Get BLOCKMATE Into Your World</h3>
            <p className="text-xs text-zinc-500 dark:text-zinc-400">
              Follow these steps in order. Your original world stays on your device — no server migration needed.
            </p>
          </div>
          <a
            href="https://github.com/fiozxr/blockmate/blob/main/docs/getting-started.md"
            target="_blank"
            rel="noopener noreferrer"
            className="text-xs font-medium text-emerald-500 hover:underline"
          >
            Full User Guide ↗
          </a>
        </div>
        <div className="mt-4 grid gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
          {[
            {
              done: auth.status === 'authenticated',
              title: '1. Sign in Bot Account',
              desc: 'Use a separate Microsoft/Xbox account above (device code).',
              action: 'Overview',
              tab: 'overview',
            },
            {
              done: snapshot.providers.some((p) => p.isActive),
              title: '2. Configure AI (Optional)',
              desc: 'Run Ollama locally or add an OpenAI-compatible API.',
              action: 'AI Providers',
              tab: 'providers',
            },
            {
              done: connection.state === 'CONNECTED',
              title: '3. Join Your World',
              desc: 'Enable LAN/Multiplayer in Bedrock, then pick your world.',
              action: 'World Connection',
              tab: 'connection',
            },
            {
              done: snapshot.recentChat.length > 0,
              title: '4. Talk Naturally',
              desc: 'Say "Hey, follow me!" in Minecraft chat or Companion.',
              action: 'Companion',
              tab: 'companion',
            },
          ].map((step) => (
            <button
              key={step.title}
              onClick={() => onNavigate(step.tab)}
              className={`group flex flex-col justify-between rounded-lg border p-3 text-left transition ${
                step.done
                  ? 'border-emerald-500/30 bg-emerald-500/5'
                  : 'border-zinc-200 hover:border-emerald-500/50 dark:border-zinc-800'
              }`}
            >
              <div>
                <div className="flex items-center gap-2 text-xs font-semibold">
                  {step.done ? (
                    <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-500" />
                  ) : (
                    <Circle className="h-4 w-4 shrink-0 text-zinc-400" />
                  )}
                  <span>{step.title}</span>
                </div>
                <p className="mt-1.5 text-[11px] text-zinc-500 dark:text-zinc-400">{step.desc}</p>
              </div>
              <span className="mt-2.5 inline-flex items-center gap-1 text-[11px] font-medium text-emerald-500">
                Open {step.action}
                <ArrowRight className="h-3 w-3 transition group-hover:translate-x-0.5" />
              </span>
            </button>
          ))}
        </div>
      </div>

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
