import type { ConnectionState } from '../lib/types';

export function ConnectionBadge({ state }: { state: ConnectionState }) {
  const map: Record<ConnectionState, string> = {
    CONNECTED: 'bg-emerald-500/15 text-emerald-500 border-emerald-500/30',
    DISCONNECTED: 'bg-zinc-500/15 text-zinc-400 border-zinc-500/30',
    DISCOVERING: 'bg-sky-500/15 text-sky-400 border-sky-500/30',
    SERVER_SELECTED: 'bg-sky-500/15 text-sky-400 border-sky-500/30',
    AUTHENTICATING: 'bg-amber-500/15 text-amber-400 border-amber-500/30',
    CONNECTING: 'bg-amber-500/15 text-amber-400 border-amber-500/30',
    SPAWNING: 'bg-indigo-500/15 text-indigo-400 border-indigo-500/30',
    INITIALIZING: 'bg-indigo-500/15 text-indigo-400 border-indigo-500/30',
    RECONNECTING: 'bg-amber-500/15 text-amber-400 border-amber-500/30',
    FAILED: 'bg-rose-500/15 text-rose-400 border-rose-500/30',
  };

  const dot = state === 'CONNECTED' ? 'bg-emerald-500 animate-pulse' : state === 'FAILED' ? 'bg-rose-500' : 'bg-current';

  return (
    <span className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-medium tracking-wide ${map[state]}`}>
      <span className={`h-1.5 w-1.5 rounded-full ${dot}`} />
      {state}
    </span>
  );
}
