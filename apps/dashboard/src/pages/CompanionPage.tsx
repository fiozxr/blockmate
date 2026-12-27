import { useRef, useEffect, useState } from 'react';
import { Send, OctagonX, Activity, ListTodo } from 'lucide-react';
import type { AutonomyMode, ChatMessage, CompanionActivity, CompanionStatus } from '../lib/types';
import { apiRequest, formatTime } from '../lib/api';

const AUTONOMY_MODES: AutonomyMode[] = ['manual', 'assistant', 'companion', 'autonomous'];

export function CompanionPage({
  companion,
  chat,
  activities,
}: {
  companion: CompanionStatus;
  chat: ChatMessage[];
  activities: CompanionActivity[];
}) {
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [chat.length]);

  const send = async () => {
    const text = input.trim();
    if (!text || sending) return;
    setInput('');
    setSending(true);
    try {
      await apiRequest('/api/companion/chat', {
        method: 'POST',
        body: JSON.stringify({ message: text }),
      });
    } finally {
      setSending(false);
    }
  };

  const stopAll = async () => {
    await apiRequest('/api/companion/interrupt', { method: 'POST' });
  };

  const setAutonomy = async (mode: AutonomyMode) => {
    await apiRequest('/api/companion/autonomy', {
      method: 'POST',
      body: JSON.stringify({ mode }),
    });
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">Companion</h1>
          <p className="text-sm text-zinc-500 dark:text-zinc-400">
            Talk naturally — no slash commands required.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-lg border border-zinc-300 p-0.5 dark:border-zinc-700">
            {AUTONOMY_MODES.map((m) => (
              <button
                key={m}
                onClick={() => setAutonomy(m)}
                className={`rounded-md px-2.5 py-1 text-xs font-medium capitalize transition ${
                  companion.autonomyMode === m
                    ? 'bg-emerald-600 text-white'
                    : 'text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100'
                }`}
              >
                {m}
              </button>
            ))}
          </div>
          <button onClick={stopAll} className="btn-danger">
            <OctagonX className="h-4 w-4" />
            STOP
          </button>
        </div>
      </div>

      <div className="grid gap-4 lg:grid-cols-3">
        {/* Chat Column */}
        <div className="card flex h-[580px] flex-col lg:col-span-2">
          <div className="flex-1 space-y-3 overflow-y-auto p-4">
            {chat.length === 0 && (
              <div className="flex h-full flex-col items-center justify-center text-center text-sm text-zinc-500">
                <p>Say something natural to BLOCKMATE:</p>
                <div className="mt-3 flex flex-wrap justify-center gap-2">
                  {['Hey, follow me', 'Status', 'Remember this as home', 'Go back to home'].map((ex) => (
                    <button
                      key={ex}
                      onClick={() => setInput(ex)}
                      className="rounded-full border border-zinc-300 px-3 py-1 text-xs hover:border-emerald-500 dark:border-zinc-700"
                    >
                      &ldquo;{ex}&rdquo;
                    </button>
                  ))}
                </div>
              </div>
            )}

            {chat.map((m) => (
              <div
                key={m.id}
                className={`flex ${m.role === 'user' ? 'justify-end' : 'justify-start'}`}
              >
                <div
                  className={`max-w-[82%] rounded-2xl px-4 py-2.5 text-sm ${
                    m.role === 'user'
                      ? 'bg-emerald-600 text-white'
                      : 'bg-zinc-100 text-zinc-900 dark:bg-zinc-800 dark:text-zinc-100'
                  }`}
                >
                  <div className="whitespace-pre-wrap">{m.content}</div>
                  <div
                    className={`mt-1 flex items-center gap-2 text-[10px] ${
                      m.role === 'user' ? 'text-emerald-100/80' : 'text-zinc-500'
                    }`}
                  >
                    <span>{formatTime(m.timestamp)}</span>
                    {m.source === 'minecraft' && <span>in-game</span>}
                    {m.metadata?.model && <span className="font-mono">{m.metadata.model}</span>}
                    {m.metadata?.latencyMs !== undefined && <span>{m.metadata.latencyMs}ms</span>}
                    {m.metadata?.intent && <span>fast:{m.metadata.intent}</span>}
                  </div>
                </div>
              </div>
            ))}
            <div ref={endRef} />
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              void send();
            }}
            className="flex gap-2 border-t border-zinc-200 p-3 dark:border-zinc-800"
          >
            <input
              className="input flex-1"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder="Ask BLOCKMATE to follow, inspect, navigate, remember a place..."
            />
            <button type="submit" disabled={sending || !input.trim()} className="btn-primary">
              <Send className="h-4 w-4" />
              Send
            </button>
          </form>
        </div>

        {/* Task & Activity Column */}
        <div className="space-y-4">
          <div className="card p-4">
            <div className="flex items-center gap-2 text-sm font-semibold">
              <ListTodo className="h-4 w-4 text-emerald-500" />
              Current Task
            </div>
            {companion.activeTask ? (
              <div className="mt-3 space-y-2">
                <div className="text-sm font-medium">{companion.activeTask.title}</div>
                <div className="h-1.5 overflow-hidden rounded-full bg-zinc-200 dark:bg-zinc-800">
                  <div
                    className="h-full bg-emerald-500 transition-all"
                    style={{ width: `${Math.max(8, Math.round(companion.activeTask.progress * 100))}%` }}
                  />
                </div>
                {companion.activeTask.message && (
                  <div className="text-xs text-zinc-500">{companion.activeTask.message}</div>
                )}
              </div>
            ) : (
              <p className="mt-2 text-xs text-zinc-500">Idle — waiting for instructions.</p>
            )}
            {companion.queuedTasks.length > 0 && (
              <div className="mt-3 border-t border-zinc-200 pt-2 dark:border-zinc-800">
                <div className="text-[11px] uppercase tracking-wider text-zinc-500">
                  Queued ({companion.queuedTasks.length})
                </div>
                <ul className="mt-1 space-y-1 text-xs text-zinc-600 dark:text-zinc-300">
                  {companion.queuedTasks.map((t) => (
                    <li key={t.id} className="truncate">• {t.title}</li>
                  ))}
                </ul>
              </div>
            )}
          </div>

          <div className="card p-4">
            <div className="flex items-center gap-2 text-sm font-semibold">
              <Activity className="h-4 w-4 text-sky-500" />
              Recent Activity
            </div>
            <div className="mt-3 max-h-[340px] space-y-2.5 overflow-y-auto pr-1">
              {activities.length === 0 ? (
                <p className="text-xs text-zinc-500">No activity recorded yet.</p>
              ) : (
                [...activities].reverse().slice(0, 20).map((a) => (
                  <div key={a.id} className="text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <span
                        className={`font-medium ${
                          a.status === 'success'
                            ? 'text-emerald-500'
                            : a.status === 'warning'
                              ? 'text-amber-500'
                              : a.status === 'error'
                                ? 'text-rose-500'
                                : 'text-zinc-700 dark:text-zinc-200'
                        }`}
                      >
                        {a.summary}
                      </span>
                      <span className="shrink-0 font-mono text-[10px] text-zinc-500">{formatTime(a.timestamp)}</span>
                    </div>
                    {a.detail && <div className="mt-0.5 text-zinc-500">{a.detail}</div>}
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
