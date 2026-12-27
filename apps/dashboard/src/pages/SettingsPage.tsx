import { useEffect, useState } from 'react';
import { Save, Sun, Moon } from 'lucide-react';
import type { AppConfig, AuthState } from '../lib/types';
import { apiRequest } from '../lib/api';
import { AuthCard } from '../components/AuthCard';

export function SettingsPage({
  config,
  auth,
  onThemeChange,
  onAuthUpdate,
}: {
  config: AppConfig;
  auth: AuthState;
  onThemeChange: (theme: 'dark' | 'light') => void;
  onAuthUpdate?: (auth: AuthState) => void;
}) {
  const [draft, setDraft] = useState<AppConfig>(config);
  const [saved, setSaved] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    setDraft(config);
  }, [config]);

  const save = async () => {
    setSaved(false);
    setErr(null);
    try {
      await apiRequest('/api/config', {
        method: 'PATCH',
        body: JSON.stringify(draft),
      });
      onThemeChange(draft.application.theme);
      setSaved(true);
      setTimeout(() => setSaved(false), 2000);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">Settings</h1>
          <p className="text-sm text-zinc-500 dark:text-zinc-400">
            Configure companion behavior, performance budgets, appearance, and account security.
          </p>
        </div>
        <button onClick={save} className="btn-primary">
          <Save className="h-4 w-4" />
          {saved ? 'Saved!' : 'Save Changes'}
        </button>
      </div>

      <AuthCard auth={auth} onAuthUpdate={onAuthUpdate} />

      <div className="grid gap-4 lg:grid-cols-2">
        <div className="card p-5 space-y-4">
          <h3 className="text-sm font-semibold">Appearance &amp; Networking</h3>
          <div className="flex items-center justify-between">
            <span className="text-sm">Theme</span>
            <div className="inline-flex rounded-lg border border-zinc-300 p-0.5 dark:border-zinc-700">
              <button
                onClick={() => {
                  setDraft({ ...draft, application: { ...draft.application, theme: 'dark' } });
                  onThemeChange('dark');
                }}
                className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1 text-xs ${draft.application.theme === 'dark' ? 'bg-emerald-600 text-white' : 'text-zinc-500'}`}
              >
                <Moon className="h-3.5 w-3.5" /> Dark
              </button>
              <button
                onClick={() => {
                  setDraft({ ...draft, application: { ...draft.application, theme: 'light' } });
                  onThemeChange('light');
                }}
                className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1 text-xs ${draft.application.theme === 'light' ? 'bg-emerald-600 text-white' : 'text-zinc-500'}`}
              >
                <Sun className="h-3.5 w-3.5" /> Light
              </button>
            </div>
          </div>

          <label className="flex items-center justify-between text-sm">
            <span>Auto-reconnect on disconnect</span>
            <input
              type="checkbox"
              checked={draft.minecraft.autoReconnect}
              onChange={(e) => setDraft({ ...draft, minecraft: { ...draft.minecraft, autoReconnect: e.target.checked } })}
              className="h-4 w-4 accent-emerald-600"
            />
          </label>

          <label className="flex items-center justify-between text-sm">
            <span>Enable LAN discovery</span>
            <input
              type="checkbox"
              checked={draft.minecraft.discoveryEnabled}
              onChange={(e) => setDraft({ ...draft, minecraft: { ...draft.minecraft, discoveryEnabled: e.target.checked } })}
              className="h-4 w-4 accent-emerald-600"
            />
          </label>

          <label className="flex items-center justify-between text-sm">
            <span>Debug logging</span>
            <input
              type="checkbox"
              checked={draft.performance.enableDebugLogging}
              onChange={(e) => setDraft({ ...draft, performance: { ...draft.performance, enableDebugLogging: e.target.checked } })}
              className="h-4 w-4 accent-emerald-600"
            />
          </label>
        </div>

        <div className="card p-5 space-y-4">
          <h3 className="text-sm font-semibold">Companion Behavior</h3>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-1 block text-xs text-zinc-500">Follow Distance (blocks)</label>
              <input
                type="number"
                step="0.5"
                min="1.5"
                max="16"
                className="input font-mono"
                value={draft.agent.followDistance}
                onChange={(e) => setDraft({ ...draft, agent: { ...draft.agent, followDistance: Number(e.target.value) } })}
              />
            </div>
            <div>
              <label className="mb-1 block text-xs text-zinc-500">Chat Frequency</label>
              <select
                className="input"
                value={draft.agent.chatFrequency}
                onChange={(e) =>
                  setDraft({ ...draft, agent: { ...draft.agent, chatFrequency: e.target.value as 'quiet' | 'normal' | 'talkative' } })
                }
              >
                <option value="quiet">Quiet</option>
                <option value="normal">Normal</option>
                <option value="talkative">Talkative</option>
              </select>
            </div>
          </div>

          <div>
            <label className="mb-1 block text-xs text-zinc-500">Owner Gamertag (preferred follow target)</label>
            <input
              className="input"
              value={draft.agent.ownerUsername}
              onChange={(e) => setDraft({ ...draft, agent: { ...draft.agent, ownerUsername: e.target.value } })}
              placeholder="Optional"
            />
          </div>

          <div>
            <label className="mb-1 block text-xs text-zinc-500">Personality Prompt</label>
            <textarea
              rows={2}
              className="input"
              value={draft.agent.personality}
              onChange={(e) => setDraft({ ...draft, agent: { ...draft.agent, personality: e.target.value } })}
            />
          </div>

          <label className="flex items-center justify-between text-sm">
            <span>Survival autonomy (retreat when low HP)</span>
            <input
              type="checkbox"
              checked={draft.agent.survivalEnabled}
              onChange={(e) => setDraft({ ...draft, agent: { ...draft.agent, survivalEnabled: e.target.checked } })}
              className="h-4 w-4 accent-emerald-600"
            />
          </label>
        </div>

        <div className="card p-5 space-y-4 lg:col-span-2">
          <h3 className="text-sm font-semibold">Performance &amp; AI Budgets</h3>
          <div className="grid gap-3 sm:grid-cols-3">
            <div>
              <label className="mb-1 block text-xs text-zinc-500">Observation Interval (ms)</label>
              <input
                type="number"
                className="input font-mono"
                value={draft.performance.observationInterval}
                onChange={(e) =>
                  setDraft({ ...draft, performance: { ...draft.performance, observationInterval: Number(e.target.value) } })
                }
              />
            </div>
            <div>
              <label className="mb-1 block text-xs text-zinc-500">Max Concurrent LLM Requests</label>
              <input
                type="number"
                min="1"
                max="8"
                className="input font-mono"
                value={draft.ai.maxConcurrentRequests}
                onChange={(e) => setDraft({ ...draft, ai: { ...draft.ai, maxConcurrentRequests: Number(e.target.value) } })}
              />
            </div>
            <div>
              <label className="mb-1 block text-xs text-zinc-500">LLM Request Timeout (ms)</label>
              <input
                type="number"
                className="input font-mono"
                value={draft.ai.requestTimeout}
                onChange={(e) => setDraft({ ...draft, ai: { ...draft.ai, requestTimeout: Number(e.target.value) } })}
              />
            </div>
          </div>
        </div>
      </div>

      {err && <div className="text-sm text-rose-400">{err}</div>}
    </div>
  );
}
