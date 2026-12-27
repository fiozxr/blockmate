import { useState } from 'react';
import { ShieldCheck, ExternalLink, LogOut, RefreshCw, Copy, Check } from 'lucide-react';
import type { AuthState } from '../lib/types';
import { apiRequest } from '../lib/api';

export function AuthCard({ auth, onAuthUpdate }: { auth: AuthState; onAuthUpdate?: (state: AuthState) => void }) {
  const [busy, setBusy] = useState(false);
  const [checking, setChecking] = useState(false);
  const [copied, setCopied] = useState(false);
  const [statusNote, setStatusNote] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const checkStatus = async () => {
    setChecking(true);
    setErr(null);
    setStatusNote(null);
    try {
      const fresh = await apiRequest<AuthState>('/api/auth/validate', { method: 'POST' });
      onAuthUpdate?.(fresh);
      if (fresh.status === 'authenticated' && fresh.profile) {
        setStatusNote(`Authorized as ${fresh.profile.gamertag} (XUID: ${fresh.profile.xuid}).`);
      } else if (fresh.status === 'awaiting_device_code' && fresh.deviceCode) {
        setStatusNote(`Still waiting for Microsoft approval — enter code ${fresh.deviceCode.userCode} at ${fresh.deviceCode.verificationUri}.`);
      } else if (fresh.status === 'authenticating') {
        setStatusNote('Authorization in progress with Microsoft / Xbox Live…');
      } else if (fresh.status === 'expired') {
        setStatusNote('Session expired — please click Refresh / Switch Account to sign in again.');
      } else if (fresh.status === 'error') {
        setErr(fresh.error?.message ?? 'Authentication error.');
      } else {
        setStatusNote('Not signed in yet. Click "Sign in with Microsoft" to get a device code.');
      }
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setChecking(false);
    }
  };

  const startLogin = async (forceRefresh = false) => {
    setBusy(true);
    setErr(null);
    setStatusNote(null);
    try {
      await apiRequest('/api/auth/signin', {
        method: 'POST',
        body: JSON.stringify({ forceRefresh }),
      });
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const logout = async () => {
    setBusy(true);
    setErr(null);
    setStatusNote(null);
    try {
      const fresh = await apiRequest<AuthState>('/api/auth/logout', { method: 'POST' });
      onAuthUpdate?.(fresh);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const copyCode = async (code: string) => {
    await navigator.clipboard.writeText(code).catch(() => undefined);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  return (
    <div className="card p-5">
      <div className="flex items-start justify-between gap-4">
        <div className="flex items-center gap-2.5">
          <div className="rounded-lg bg-emerald-500/10 p-2 text-emerald-500">
            <ShieldCheck className="h-5 w-5" />
          </div>
          <div>
            <h3 className="text-sm font-semibold">Bot Microsoft / Xbox Identity</h3>
            <p className="text-xs text-zinc-500 dark:text-zinc-400">
              Separate account for BLOCKMATE — uses official device code authorization.
            </p>
          </div>
        </div>
        <span className="rounded-full border border-zinc-300 px-2.5 py-0.5 text-[11px] font-medium uppercase tracking-wide text-zinc-600 dark:border-zinc-700 dark:text-zinc-300">
          {auth.status.replace(/_/g, ' ')}
        </span>
      </div>

      {auth.status === 'awaiting_device_code' && auth.deviceCode && (
        <div className="mt-4 rounded-lg border border-emerald-500/30 bg-emerald-500/5 p-4">
          <p className="text-xs text-zinc-600 dark:text-zinc-300">
            Open the official Microsoft verification page and enter this code:
          </p>
          <div className="mt-3 flex flex-wrap items-center gap-3">
            <code className="rounded-lg border border-emerald-500/40 bg-zinc-950 px-4 py-2 font-mono text-xl font-bold tracking-widest text-emerald-400">
              {auth.deviceCode.userCode}
            </code>
            <button onClick={() => copyCode(auth.deviceCode!.userCode)} className="btn-secondary">
              {copied ? <Check className="h-4 w-4 text-emerald-500" /> : <Copy className="h-4 w-4" />}
              {copied ? 'Copied' : 'Copy Code'}
            </button>
            <a
              href={auth.deviceCode.verificationUri}
              target="_blank"
              rel="noreferrer"
              className="btn-primary"
            >
              Open Microsoft Link
              <ExternalLink className="h-4 w-4" />
            </a>
          </div>
        </div>
      )}

      {auth.profile && (
        <div className="mt-4 grid gap-3 sm:grid-cols-3">
          <div className="rounded-lg bg-zinc-100 p-3 dark:bg-zinc-950/60">
            <div className="text-[11px] uppercase tracking-wider text-zinc-500">Gamertag</div>
            <div className="mt-1 text-sm font-semibold">{auth.profile.gamertag}</div>
          </div>
          <div className="rounded-lg bg-zinc-100 p-3 dark:bg-zinc-950/60">
            <div className="text-[11px] uppercase tracking-wider text-zinc-500">XUID</div>
            <div className="mt-1 font-mono text-xs">{auth.profile.xuid}</div>
          </div>
          <div className="rounded-lg bg-zinc-100 p-3 dark:bg-zinc-950/60">
            <div className="text-[11px] uppercase tracking-wider text-zinc-500">Bedrock Token</div>
            <div className={`mt-1 text-xs font-medium ${auth.profile.entitlementVerified ? 'text-emerald-500' : 'text-amber-500'}`}>
              {auth.profile.entitlementVerified ? 'Verified' : 'Unverified'}
            </div>
          </div>
        </div>
      )}

      {statusNote && (
        <div
          className={`mt-3 rounded-lg border p-3 text-xs ${
            auth.status === 'authenticated'
              ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-400'
              : 'border-sky-500/30 bg-sky-500/10 text-sky-400'
          }`}
        >
          {statusNote}
        </div>
      )}

      {(err || auth.error) && (
        <div className="mt-3 rounded-lg border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-400">
          {err ?? auth.error?.message}
        </div>
      )}

      <div className="mt-4 flex flex-wrap gap-2">
        {!auth.profile && (
          <button onClick={() => startLogin(false)} disabled={busy} className="btn-primary">
            Sign in with Microsoft
          </button>
        )}
        <button onClick={checkStatus} disabled={checking || busy} className="btn-secondary">
          <RefreshCw className={`h-4 w-4 ${checking ? 'animate-spin' : ''}`} />
          {checking ? 'Checking…' : 'Refresh Status'}
        </button>
        {auth.profile && (
          <>
            <button onClick={() => startLogin(true)} disabled={busy} className="btn-secondary">
              <RefreshCw className="h-4 w-4" />
              Switch Account
            </button>
            <button onClick={logout} disabled={busy} className="btn-danger">
              <LogOut className="h-4 w-4" />
              Sign Out
            </button>
          </>
        )}
      </div>

      {auth.profile && (
        <p className="mt-2.5 text-[11px] text-zinc-500">
          Storage backend: <span className="font-mono">{auth.profile.storageBackend}</span> (AES-256-GCM; tokens are never logged or sent to the browser).
        </p>
      )}
    </div>
  );
}
