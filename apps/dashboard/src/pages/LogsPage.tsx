import { useMemo, useState } from 'react';
import { Download, Trash2, Search } from 'lucide-react';
import type { LogEntry, LogLevel } from '../lib/types';
import { apiRequest, formatTime } from '../lib/api';

const LEVELS: Array<LogLevel | 'all'> = ['all', 'debug', 'info', 'warn', 'error'];

export function LogsPage({ logs, onClear }: { logs: LogEntry[]; onClear: () => void }) {
  const [level, setLevel] = useState<LogLevel | 'all'>('all');
  const [subsystem, setSubsystem] = useState('all');
  const [query, setQuery] = useState('');

  const subsystems = useMemo(() => {
    const s = new Set(logs.map((l) => l.subsystem));
    return ['all', ...[...s].sort()];
  }, [logs]);

  const filtered = useMemo(() => {
    return logs.filter((l) => {
      if (level !== 'all' && l.level !== level) return false;
      if (subsystem !== 'all' && l.subsystem !== subsystem) return false;
      if (query.trim()) {
        const q = query.trim().toLowerCase();
        if (!l.message.toLowerCase().includes(q) && !l.subsystem.toLowerCase().includes(q)) {
          return false;
        }
      }
      return true;
    });
  }, [logs, level, subsystem, query]);

  const exportJson = () => {
    const blob = new Blob([JSON.stringify(filtered, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `blockmate-logs-${Date.now()}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const clearLogs = async () => {
    await apiRequest('/api/logs', { method: 'DELETE' });
    onClear();
  };

  const levelColor: Record<LogLevel, string> = {
    debug: 'text-zinc-400',
    info: 'text-emerald-500',
    warn: 'text-amber-500',
    error: 'text-rose-500',
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">Live Logs</h1>
          <p className="text-sm text-zinc-500 dark:text-zinc-400">
            Real-time structured events with automatic secret &amp; token redaction.
          </p>
        </div>
        <div className="flex gap-2">
          <button onClick={exportJson} className="btn-secondary">
            <Download className="h-4 w-4" />
            Export JSON
          </button>
          <button onClick={clearLogs} className="btn-secondary text-rose-500">
            <Trash2 className="h-4 w-4" />
            Clear
          </button>
        </div>
      </div>

      <div className="flex flex-wrap gap-3">
        <select className="input w-36" value={level} onChange={(e) => setLevel(e.target.value as LogLevel | 'all')}>
          {LEVELS.map((l) => (
            <option key={l} value={l}>{l.toUpperCase()}</option>
          ))}
        </select>
        <select className="input w-40" value={subsystem} onChange={(e) => setSubsystem(e.target.value)}>
          {subsystems.map((s) => (
            <option key={s} value={s}>{s}</option>
          ))}
        </select>
        <div className="relative flex-1 min-w-[200px]">
          <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-zinc-500" />
          <input className="input pl-8" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Filter logs..." />
        </div>
      </div>

      <div className="card h-[560px] overflow-y-auto bg-zinc-950 p-3 font-mono text-xs text-zinc-200">
        {filtered.length === 0 ? (
          <div className="p-4 text-zinc-500">No logs matching current filters.</div>
        ) : (
          [...filtered].reverse().map((entry) => (
            <div key={entry.id} className="border-b border-zinc-900 py-1.5 leading-relaxed">
              <span className="text-zinc-500">{formatTime(entry.timestamp)}</span>{' '}
              <span className={`font-semibold uppercase ${levelColor[entry.level]}`}>[{entry.level}]</span>{' '}
              <span className="text-sky-400">[{entry.subsystem}]</span>{' '}
              <span>{entry.message}</span>
              {entry.context && (
                <span className="ml-2 text-zinc-500">{JSON.stringify(entry.context)}</span>
              )}
            </div>
          ))
        )}
      </div>
    </div>
  );
}
