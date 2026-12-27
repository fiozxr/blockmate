import { useEffect, useState } from 'react';
import { Radar, Plug, Unplug, RefreshCw, Server, Clock, HelpCircle, CheckCircle2, Loader2 } from 'lucide-react';
import type { ConnectionHistoryEntry, ConnectionState, ConnectionStatus, DiscoveredServer, TransportType } from '../lib/types';
import { apiRequest, formatDuration, formatTime } from '../lib/api';
import { ConnectionBadge } from '../components/StatusBadge';

const CONNECT_STAGES: Array<{ state: ConnectionState; label: string; pct: number }> = [
  { state: 'SERVER_SELECTED', label: 'Selected', pct: 16 },
  { state: 'AUTHENTICATING', label: 'Auth', pct: 34 },
  { state: 'CONNECTING', label: 'Connecting', pct: 54 },
  { state: 'SPAWNING', label: 'Spawning', pct: 74 },
  { state: 'INITIALIZING', label: 'Initializing', pct: 90 },
  { state: 'CONNECTED', label: 'Connected', pct: 100 },
];

const IN_PROGRESS_STATES = new Set<ConnectionState>([
  'SERVER_SELECTED',
  'AUTHENTICATING',
  'CONNECTING',
  'SPAWNING',
  'INITIALIZING',
  'RECONNECTING',
]);

function matchesConnectedTarget(srv: DiscoveredServer, target: ConnectionStatus['target']): boolean {
  if (!target) return false;
  if (srv.networkId && target.host && srv.host === target.host && srv.port === target.port) return true;
  if (srv.host === target.host && srv.port === target.port) return true;
  if (target.name && srv.name === target.name && srv.host === target.host) return true;
  return false;
}

export function ConnectionPage({
  connection,
  servers,
  onServersUpdate,
}: {
  connection: ConnectionStatus;
  servers: DiscoveredServer[];
  onServersUpdate?: (servers: DiscoveredServer[]) => void;
}) {
  const [host, setHost] = useState('127.0.0.1');
  const [port, setPort] = useState(19132);
  const [name, setName] = useState('');
  const [transport, setTransport] = useState<TransportType>('auto');
  const [version, setVersion] = useState('');
  const [offline, setOffline] = useState(false);
  const [username, setUsername] = useState('BlockmateBot');
  const [history, setHistory] = useState<ConnectionHistoryEntry[]>([]);
  const [pingResult, setPingResult] = useState<string | null>(null);
  const [scanStatus, setScanStatus] = useState<string | null>(null);
  const [scanning, setScanning] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const loadHistory = async () => {
    try {
      setHistory(await apiRequest<ConnectionHistoryEntry[]>('/api/connection/history'));
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    void loadHistory();
  }, [connection.state]);

  const rescan = async () => {
    setErr(null);
    setScanStatus(null);
    setScanning(true);
    try {
      const res = await apiRequest<{
        ok: boolean;
        servers: DiscoveredServer[];
        scannedAt: number;
        broadcastAddresses: string[];
        raknetActive: boolean;
        nethernetActive: boolean;
      }>('/api/discovery/scan', { method: 'POST' });
      onServersUpdate?.(res.servers);
      setScanStatus(
        `Scanned ${res.broadcastAddresses.length} address(es) at ${formatTime(res.scannedAt)} — found ${res.servers.length} world(s) (RakNet: ${res.raknetActive ? 'on' : 'off'}, NetherNet: ${res.nethernetActive ? 'on' : 'off'}).`,
      );
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setScanning(false);
    }
  };

  const pingManual = async () => {
    setBusy(true);
    setPingResult(null);
    setErr(null);
    try {
      const res = await apiRequest<{ reachable: boolean; server: DiscoveredServer | null }>('/api/discovery/ping', {
        method: 'POST',
        body: JSON.stringify({ host, port }),
      });
      if (res.reachable && res.server) {
        setPingResult(`Reachable: ${res.server.name} (${res.server.version ?? 'unknown version'}, ${res.server.latencyMs ?? '?'}ms)`);
      } else {
        setPingResult('No RakNet response. Note: modern NetherNet worlds or firewalled hosts may not reply to UDP 19132.');
      }
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const connect = async (target: {
    name?: string;
    host: string;
    port: number;
    transport?: TransportType;
    version?: string;
    networkId?: string;
    offline?: boolean;
    username?: string;
  }) => {
    setBusy(true);
    setErr(null);
    try {
      await apiRequest('/api/connection/connect', {
        method: 'POST',
        body: JSON.stringify(target),
      });
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const disconnect = async () => {
    setBusy(true);
    try {
      await apiRequest('/api/connection/disconnect', { method: 'POST' });
    } finally {
      setBusy(false);
    }
  };

  const isConnecting = IN_PROGRESS_STATES.has(connection.state);
  const isConnected = connection.state === 'CONNECTED';
  const activeStageIdx =
    connection.state === 'RECONNECTING'
      ? 2
      : CONNECT_STAGES.findIndex((s) => s.state === connection.state);
  const progressPct =
    connection.state === 'RECONNECTING'
      ? 45
      : activeStageIdx >= 0
        ? CONNECT_STAGES[activeStageIdx]!.pct
        : 0;

  // Move the currently connected or connecting world out of Discovered LAN Worlds
  const availableServers =
    (isConnected || isConnecting) && connection.target
      ? servers.filter((srv) => !matchesConnectedTarget(srv, connection.target))
      : servers;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">World Connection</h1>
          <p className="text-sm text-zinc-500 dark:text-zinc-400">
            Discover Bedrock LAN worlds (RakNet &amp; NetherNet) or connect manually by address.
          </p>
        </div>
        <div className="flex items-center gap-3">
          <ConnectionBadge state={connection.state} />
          <button onClick={rescan} disabled={scanning} className="btn-secondary">
            <RefreshCw className={`h-4 w-4 ${scanning ? 'animate-spin' : ''}`} />
            {scanning ? 'Scanning…' : 'Rescan LAN'}
          </button>
          {connection.state !== 'DISCONNECTED' && connection.state !== 'FAILED' && (
            <button onClick={disconnect} disabled={busy} className="btn-danger">
              <Unplug className="h-4 w-4" />
              Disconnect
            </button>
          )}
        </div>
      </div>

      {scanStatus && (
        <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-3 text-xs text-emerald-400">
          {scanStatus}
        </div>
      )}

      {err && (
        <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-400">
          {err}
        </div>
      )}

      {connection.error && (
        <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 p-3 text-sm text-rose-400">
          <strong>{connection.error.code}:</strong> {connection.error.message}
        </div>
      )}

      {/* Visual Connection Progress Bar */}
      {isConnecting && (
        <div className="card border-emerald-500/30 bg-emerald-500/5 p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2.5 text-sm font-semibold">
              <Loader2 className="h-4 w-4 animate-spin text-emerald-500" />
              <span>
                {connection.state === 'RECONNECTING'
                  ? `Reconnecting (attempt ${connection.reconnectAttempt})…`
                  : `Connecting to ${connection.target?.name ?? `${connection.target?.host}:${connection.target?.port}`}…`}
              </span>
            </div>
            <span className="font-mono text-xs font-semibold text-emerald-500">{progressPct}%</span>
          </div>

          <div className="h-2.5 w-full overflow-hidden rounded-full bg-zinc-200 dark:bg-zinc-800">
            <div
              className="h-full rounded-full bg-gradient-to-r from-emerald-600 via-emerald-400 to-teal-400 transition-all duration-500 ease-out"
              style={{ width: `${progressPct}%` }}
            />
          </div>

          <div className="grid grid-cols-3 gap-2 sm:grid-cols-6">
            {CONNECT_STAGES.map((stage, idx) => {
              const done = activeStageIdx > idx;
              const current = activeStageIdx === idx;
              return (
                <div key={stage.state} className="flex items-center gap-1.5 text-[11px]">
                  <span
                    className={`flex h-4 w-4 shrink-0 items-center justify-center rounded-full border text-[9px] ${
                      done
                        ? 'border-emerald-500 bg-emerald-500 text-zinc-950'
                        : current
                          ? 'border-emerald-400 bg-emerald-500/20 text-emerald-400 animate-pulse'
                          : 'border-zinc-400/40 text-zinc-500'
                    }`}
                  >
                    {done ? '✓' : idx + 1}
                  </span>
                  <span className={done || current ? 'font-medium text-emerald-400' : 'text-zinc-500'}>
                    {stage.label}
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Connected World Section */}
      {isConnected && connection.target && (
        <div className="card border-emerald-500/40 bg-emerald-500/5 p-5">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="min-w-0">
              <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-emerald-500">
                <CheckCircle2 className="h-4 w-4" />
                Connected World
              </div>
              <div className="mt-1.5 flex flex-wrap items-center gap-2">
                <span className="truncate text-lg font-semibold">
                  {connection.target.name ?? `${connection.target.host}:${connection.target.port}`}
                </span>
                {connection.transport && (
                  <span className="rounded bg-emerald-500/20 px-2 py-0.5 font-mono text-[10px] uppercase text-emerald-400">
                    {connection.transport}
                  </span>
                )}
              </div>
              <div className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1 text-xs text-zinc-500 dark:text-zinc-300">
                <span className="font-mono">{connection.target.host}:{connection.target.port}</span>
                {connection.protocolVersion && <span>v{connection.protocolVersion}</span>}
                <span>Authority: <code className="font-mono">{connection.movementAuthority}</code></span>
                {connection.connectedSince && (
                  <span>Uptime: {formatDuration(Date.now() - connection.connectedSince)}</span>
                )}
              </div>
            </div>
            <button onClick={disconnect} disabled={busy} className="btn-danger shrink-0">
              <Unplug className="h-4 w-4" />
              Disconnect
            </button>
          </div>
        </div>
      )}

      {/* Step-by-step World Connection Guide */}
      <details className="card p-5" open={availableServers.length === 0 && connection.state === 'DISCONNECTED'}>
        <summary className="flex cursor-pointer list-none items-center justify-between gap-2 text-sm font-semibold">
          <span className="flex items-center gap-2">
            <HelpCircle className="h-4 w-4 text-emerald-500" />
            How to Get the Bot Into Your Minecraft Bedrock World
          </span>
          <span className="text-xs font-normal text-zinc-500">Click to expand / collapse</span>
        </summary>
        <div className="mt-4 grid gap-3 text-xs text-zinc-600 dark:text-zinc-300 md:grid-cols-3">
          <div className="rounded-lg border border-zinc-200 p-3 dark:border-zinc-800">
            <div className="font-semibold text-zinc-900 dark:text-zinc-100">Windows / PC / Android / iOS</div>
            <ol className="mt-2 list-decimal space-y-1 pl-4">
              <li>Open your world in Minecraft Bedrock.</li>
              <li>Pause → <strong>Settings → Multiplayer</strong>.</li>
              <li>Turn ON <strong>Multiplayer Game</strong> &amp; <strong>Visible to LAN Players</strong>.</li>
              <li>Stay on the same Wi-Fi/LAN as BLOCKMATE and click <strong>Rescan LAN</strong>.</li>
              <li>Not listed? Enter your device&apos;s IPv4 address &amp; port <code className="font-mono">19132</code> manually below.</li>
            </ol>
          </div>
          <div className="rounded-lg border border-zinc-200 p-3 dark:border-zinc-800">
            <div className="font-semibold text-zinc-900 dark:text-zinc-100">Bedrock Dedicated Server (BDS)</div>
            <ol className="mt-2 list-decimal space-y-1 pl-4">
              <li>Enter the server IP/hostname and port (<code className="font-mono">19132</code>).</li>
              <li>Leave <strong>Version</strong> blank to auto-detect.</li>
              <li>If <code className="font-mono">online-mode=true</code> (default), sign in with the bot&apos;s separate Xbox account first.</li>
              <li>If <code className="font-mono">online-mode=false</code> (local test server), check <strong>Offline test server mode</strong>.</li>
            </ol>
          </div>
          <div className="rounded-lg border border-zinc-200 p-3 dark:border-zinc-800">
            <div className="font-semibold text-zinc-900 dark:text-zinc-100">Xbox Privacy &amp; Firewall Tips</div>
            <ul className="mt-2 list-disc space-y-1 pl-4">
              <li>The bot account needs an Xbox Gamertag &amp; multiplayer allowed in <strong>Xbox Online Safety</strong>.</li>
              <li>Allow UDP ports <code className="font-mono">19132</code> (RakNet) &amp; <code className="font-mono">7551</code> (NetherNet) through your firewall.</li>
              <li>Avoid guest Wi-Fi (client isolation blocks LAN broadcasts).</li>
              <li>Full walkthrough:{' '}
                <a
                  href="https://github.com/fiozxr/blockmate/blob/main/docs/getting-started.md"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-emerald-500 hover:underline"
                >
                  getting-started.md ↗
                </a>
              </li>
            </ul>
          </div>
        </div>
      </details>

      {/* Discovered Worlds */}
      <div className="card p-5">
        <div className="flex items-center gap-2 text-sm font-semibold">
          <Radar className="h-4 w-4 text-emerald-500" />
          Discovered LAN Worlds ({availableServers.length})
        </div>
        {availableServers.length === 0 ? (
          <p className="mt-3 text-sm text-zinc-500">
            {isConnected || isConnecting
              ? 'Your active world has been moved above. No other LAN worlds discovered.'
              : 'No worlds discovered yet. Make sure the Bedrock world has Multiplayer / LAN enabled on the same subnet, or connect manually below.'}
          </p>
        ) : (
          <div className="mt-4 grid gap-3 md:grid-cols-2">
            {availableServers.map((srv) => (
              <div
                key={srv.id}
                className="flex items-center justify-between gap-3 rounded-lg border border-zinc-200 p-3.5 dark:border-zinc-800"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <Server className="h-4 w-4 shrink-0 text-emerald-500" />
                    <span className="truncate text-sm font-semibold">{srv.name}</span>
                    <span className="rounded bg-zinc-200 px-1.5 py-0.5 font-mono text-[10px] uppercase dark:bg-zinc-800">
                      {srv.transport}
                    </span>
                  </div>
                  <div className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-zinc-500">
                    <span className="font-mono">{srv.host}:{srv.port}</span>
                    {srv.version && <span>v{srv.version}</span>}
                    {srv.playerCount !== undefined && (
                      <span>{srv.playerCount}/{srv.maxPlayers ?? '?'} players</span>
                    )}
                    {srv.latencyMs !== undefined && <span>{srv.latencyMs}ms</span>}
                  </div>
                </div>
                <button
                  onClick={() =>
                    connect({
                      name: srv.name,
                      host: srv.host,
                      port: srv.port,
                      transport: srv.transport,
                      version: srv.version,
                      networkId: srv.networkId,
                      offline,
                      username,
                    })
                  }
                  disabled={busy}
                  className="btn-primary shrink-0"
                >
                  <Plug className="h-3.5 w-3.5" />
                  Connect
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Manual Connection */}
      <div className="card p-5 space-y-4">
        <h3 className="text-sm font-semibold">Manual Server / World Connection</h3>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div>
            <label className="mb-1 block text-xs text-zinc-500">Host / IP</label>
            <input className="input font-mono" value={host} onChange={(e) => setHost(e.target.value)} placeholder="192.168.1.42" />
          </div>
          <div>
            <label className="mb-1 block text-xs text-zinc-500">Port</label>
            <input
              type="number"
              className="input font-mono"
              value={port}
              onChange={(e) => setPort(Number(e.target.value) || 19132)}
            />
          </div>
          <div>
            <label className="mb-1 block text-xs text-zinc-500">Transport</label>
            <select className="input" value={transport} onChange={(e) => setTransport(e.target.value as TransportType)}>
              <option value="auto">Auto (RakNet / NetherNet)</option>
              <option value="raknet">RakNet (UDP 19132)</option>
              <option value="nethernet">NetherNet (WebRTC / LAN)</option>
            </select>
          </div>
          <div>
            <label className="mb-1 block text-xs text-zinc-500">Version (optional)</label>
            <input className="input font-mono" value={version} onChange={(e) => setVersion(e.target.value)} placeholder="auto-detect" />
          </div>
        </div>

        <div className="grid gap-3 sm:grid-cols-3">
          <div>
            <label className="mb-1 block text-xs text-zinc-500">World Label (optional)</label>
            <input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="Survival World" />
          </div>
          <div>
            <label className="mb-1 block text-xs text-zinc-500">Bot Username (offline mode)</label>
            <input className="input" value={username} onChange={(e) => setUsername(e.target.value)} />
          </div>
          <div className="flex items-end pb-2">
            <label className="flex cursor-pointer items-center gap-2 text-xs text-zinc-600 dark:text-zinc-300">
              <input
                type="checkbox"
                checked={offline}
                onChange={(e) => setOffline(e.target.checked)}
                className="h-4 w-4 rounded border-zinc-400 accent-emerald-600"
              />
              Offline / unauthenticated test server mode
            </label>
          </div>
        </div>

        {pingResult && <div className="text-xs text-zinc-500 dark:text-zinc-300">{pingResult}</div>}
        {err && <div className="text-xs text-rose-400">{err}</div>}

        <div className="flex flex-wrap gap-2">
          <button
            onClick={() =>
              connect({
                name: name || undefined,
                host,
                port,
                transport,
                version: version || undefined,
                offline,
                username,
              })
            }
            disabled={busy || !host.trim()}
            className="btn-primary"
          >
            <Plug className="h-4 w-4" />
            Connect to World
          </button>
          <button onClick={pingManual} disabled={busy || !host.trim()} className="btn-secondary">
            Ping Server
          </button>
        </div>
      </div>

      {/* History */}
      {history.length > 0 && (
        <div className="card p-5">
          <div className="flex items-center gap-2 text-sm font-semibold">
            <Clock className="h-4 w-4 text-zinc-400" />
            Connection History
          </div>
          <div className="mt-3 divide-y divide-zinc-200 dark:divide-zinc-800">
            {history.map((h) => (
              <div key={h.id} className="flex items-center justify-between py-2.5 text-sm">
                <div>
                  <div className="font-medium">{h.name}</div>
                  <div className="text-xs text-zinc-500 font-mono">
                    {h.host}:{h.port} · {h.transport} · {h.offline ? 'offline' : 'xbox-auth'} · {formatTime(h.lastConnectedAt)}
                  </div>
                </div>
                <button
                  onClick={() =>
                    connect({
                      name: h.name,
                      host: h.host,
                      port: h.port,
                      transport: h.transport,
                      version: h.version,
                      offline: h.offline,
                      username,
                    })
                  }
                  className="btn-secondary"
                >
                  Reconnect
                </button>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
