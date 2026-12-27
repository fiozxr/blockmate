import { useState } from 'react';
import { Plus, Trash2, CheckCircle2, PlugZap, Star } from 'lucide-react';
import type { AIProviderConfig, AIProviderStatus } from '../lib/types';
import { apiRequest } from '../lib/api';

export function ProvidersPage({ providers }: { providers: AIProviderConfig[] }) {
  const [name, setName] = useState('');
  const [type, setType] = useState<'ollama' | 'openai-compatible'>('ollama');
  const [baseUrl, setBaseUrl] = useState('http://localhost:11434');
  const [model, setModel] = useState('qwen2.5:7b');
  const [apiKey, setApiKey] = useState('');
  const [temperature, setTemperature] = useState(0.4);
  const [toolCalling, setToolCalling] = useState(true);
  const [structuredOutput, setStructuredOutput] = useState(true);
  const [testResults, setTestResults] = useState<Record<string, AIProviderStatus>>({});
  const [testingId, setTestingId] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const onTypeChange = (next: 'ollama' | 'openai-compatible') => {
    setType(next);
    setBaseUrl(next === 'ollama' ? 'http://localhost:11434' : 'https://api.openai.com/v1');
    setModel(next === 'ollama' ? 'qwen2.5:7b' : 'gpt-4o-mini');
  };

  const add = async () => {
    setErr(null);
    try {
      await apiRequest('/api/providers', {
        method: 'POST',
        body: JSON.stringify({
          name: name.trim() || (type === 'ollama' ? 'Ollama Provider' : 'OpenAI-Compatible'),
          type,
          baseUrl: baseUrl.trim(),
          model: model.trim(),
          apiKey: apiKey.trim() || undefined,
          temperature,
          capabilities: { streaming: true, toolCalling, structuredOutput },
        }),
      });
      setName('');
      setApiKey('');
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  };

  const test = async (id: string) => {
    setTestingId(id);
    try {
      const status = await apiRequest<AIProviderStatus>(`/api/providers/${id}/test`, { method: 'POST' });
      setTestResults((prev) => ({ ...prev, [id]: status }));
    } finally {
      setTestingId(null);
    }
  };

  const activate = async (id: string) => {
    await apiRequest(`/api/providers/${id}/activate`, { method: 'POST' });
  };

  const remove = async (id: string) => {
    await apiRequest(`/api/providers/${id}`, { method: 'DELETE' });
  };

  const toggleCapability = async (
    p: AIProviderConfig,
    cap: 'toolCalling' | 'structuredOutput',
  ) => {
    setErr(null);
    try {
      await apiRequest(`/api/providers/${p.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          capabilities: {
            ...p.capabilities,
            [cap]: !p.capabilities[cap],
          },
        }),
      });
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold tracking-tight">AI Providers</h1>
        <p className="text-sm text-zinc-500 dark:text-zinc-400">
          Use free local models via Ollama or connect any OpenAI-compatible API. Keys are encrypted at rest and never exposed here.
        </p>
      </div>

      <div className="grid gap-4">
        {providers.map((p) => {
          const st = testResults[p.id] ?? p.status;
          return (
            <div key={p.id} className="card p-5">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div>
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-semibold">{p.name}</span>
                    <span className="rounded bg-zinc-200 px-1.5 py-0.5 font-mono text-[10px] uppercase dark:bg-zinc-800">
                      {p.type}
                    </span>
                    {p.isActive && (
                      <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2 py-0.5 text-[11px] font-medium text-emerald-500">
                        <CheckCircle2 className="h-3 w-3" />
                        Active
                      </span>
                    )}
                    {p.hasApiKey && (
                      <span className="rounded-full bg-zinc-200 px-2 py-0.5 text-[10px] dark:bg-zinc-800">
                        API Key Saved
                      </span>
                    )}
                  </div>
                  <div className="mt-1 font-mono text-xs text-zinc-500">
                    {p.baseUrl} · model: {p.model} · temp: {p.temperature}
                  </div>
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    <button
                      onClick={() => toggleCapability(p, 'toolCalling')}
                      className={`rounded-full border px-2 py-0.5 text-[10px] font-medium transition ${
                        p.capabilities.toolCalling
                          ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-500'
                          : 'border-amber-500/40 bg-amber-500/10 text-amber-500'
                      }`}
                      title="Click to toggle native OpenAI/Ollama tool calling"
                    >
                      Tools: {p.capabilities.toolCalling ? 'ON' : 'OFF'}
                    </button>
                    <button
                      onClick={() => toggleCapability(p, 'structuredOutput')}
                      className={`rounded-full border px-2 py-0.5 text-[10px] font-medium transition ${
                        p.capabilities.structuredOutput
                          ? 'border-sky-500/40 bg-sky-500/15 text-sky-400'
                          : 'border-zinc-500/30 bg-zinc-500/10 text-zinc-400'
                      }`}
                      title="Click to toggle JSON mode fallback when tools are disabled"
                    >
                      JSON: {p.capabilities.structuredOutput ? 'ON' : 'OFF'}
                    </button>
                  </div>
                  {st && (
                    <div className={`mt-2 text-xs ${st.reachable ? 'text-emerald-500' : 'text-rose-400'}`}>
                      {st.reachable
                        ? `Reachable (${st.latencyMs ?? '?'}ms)${st.availableModels.length > 0 ? ` — ${st.availableModels.length} model(s): ${st.availableModels.slice(0, 5).join(', ')}` : ''}`
                        : `Unreachable: ${st.error ?? 'connection failed'}`}
                    </div>
                  )}
                </div>
                <div className="flex flex-wrap gap-2">
                  <button onClick={() => test(p.id)} disabled={testingId === p.id} className="btn-secondary">
                    <PlugZap className="h-3.5 w-3.5" />
                    {testingId === p.id ? 'Testing...' : 'Test'}
                  </button>
                  {!p.isActive && (
                    <button onClick={() => activate(p.id)} className="btn-primary">
                      <Star className="h-3.5 w-3.5" />
                      Set Active
                    </button>
                  )}
                  <button onClick={() => remove(p.id)} className="btn-secondary text-rose-500 hover:bg-rose-500/10">
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            </div>
          );
        })}
      </div>

      <div className="card p-5 space-y-4">
        <div className="flex items-center gap-2 text-sm font-semibold">
          <Plus className="h-4 w-4 text-emerald-500" />
          Add Provider
        </div>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <div>
            <label className="mb-1 block text-xs text-zinc-500">Provider Type</label>
            <select
              className="input"
              value={type}
              onChange={(e) => onTypeChange(e.target.value as 'ollama' | 'openai-compatible')}
            >
              <option value="ollama">Ollama (Local)</option>
              <option value="openai-compatible">OpenAI-Compatible API</option>
            </select>
          </div>
          <div>
            <label className="mb-1 block text-xs text-zinc-500">Display Name</label>
            <input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="My Local Qwen" />
          </div>
          <div>
            <label className="mb-1 block text-xs text-zinc-500">Base URL</label>
            <input className="input font-mono" value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} />
          </div>
          <div>
            <label className="mb-1 block text-xs text-zinc-500">Model</label>
            <input className="input font-mono" value={model} onChange={(e) => setModel(e.target.value)} />
          </div>
          <div>
            <label className="mb-1 block text-xs text-zinc-500">Temperature</label>
            <input
              type="number"
              step="0.1"
              min="0"
              max="2"
              className="input font-mono"
              value={temperature}
              onChange={(e) => setTemperature(Number(e.target.value))}
            />
          </div>
          {type === 'openai-compatible' && (
            <div>
              <label className="mb-1 block text-xs text-zinc-500">API Key (encrypted at rest)</label>
              <input
                type="password"
                className="input font-mono"
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
                placeholder="sk-..."
              />
            </div>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-4 text-xs text-zinc-500">
          <label className="inline-flex cursor-pointer items-center gap-2">
            <input
              type="checkbox"
              checked={toolCalling}
              onChange={(e) => setToolCalling(e.target.checked)}
              className="accent-emerald-500"
            />
            Native Tool Calling (recommended for OpenAI-compatible APIs)
          </label>
          <label className="inline-flex cursor-pointer items-center gap-2">
            <input
              type="checkbox"
              checked={structuredOutput}
              onChange={(e) => setStructuredOutput(e.target.checked)}
              className="accent-emerald-500"
            />
            JSON Mode Fallback
          </label>
        </div>
        {err && <div className="text-xs text-rose-400">{err}</div>}
        <button onClick={add} className="btn-primary">
          <Plus className="h-4 w-4" />
          Save Provider
        </button>
      </div>
    </div>
  );
}
