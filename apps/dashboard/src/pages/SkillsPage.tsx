import { useState } from 'react';
import { Wrench, Play } from 'lucide-react';
import type { SkillMetadata } from '../lib/types';
import { apiRequest } from '../lib/api';

export function SkillsPage({ skills, connected }: { skills: SkillMetadata[]; connected: boolean }) {
  const [notice, setNotice] = useState<string | null>(null);

  const runSkill = async (skillId: string) => {
    setNotice(null);
    try {
      await apiRequest('/api/skills/execute', {
        method: 'POST',
        body: JSON.stringify({ skillId, parameters: {} }),
      });
      setNotice(`Queued skill "${skillId}". Check Companion activity or Logs for execution result.`);
    } catch (e) {
      setNotice(e instanceof Error ? e.message : String(e));
    }
  };

  const badge = (status: SkillMetadata['supportStatus']) => {
    if (status === 'implemented') return 'bg-emerald-500/15 text-emerald-500 border-emerald-500/30';
    if (status === 'experimental') return 'bg-amber-500/15 text-amber-500 border-amber-500/30';
    return 'bg-zinc-500/15 text-zinc-400 border-zinc-500/30';
  };

  const grouped = skills.reduce<Record<string, SkillMetadata[]>>((acc, s) => {
    (acc[s.category] ??= []).push(s);
    return acc;
  }, {});

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold tracking-tight">Skills Registry</h1>
        <p className="text-sm text-zinc-500 dark:text-zinc-400">
          Transparent capability list. Only implemented and experimental skills are exposed to the AI planner — unsupported actions are never faked.
        </p>
      </div>

      {notice && (
        <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-3 text-xs text-emerald-400">
          {notice}
        </div>
      )}

      {Object.entries(grouped).map(([category, list]) => (
        <div key={category} className="space-y-3">
          <h2 className="text-xs font-semibold uppercase tracking-wider text-zinc-500">{category}</h2>
          <div className="grid gap-3 md:grid-cols-2">
            {list.map((s) => (
              <div key={s.id} className="card p-4">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <div className="flex items-center gap-2">
                      <Wrench className="h-4 w-4 text-zinc-400" />
                      <span className="text-sm font-semibold">{s.name}</span>
                      <span className={`rounded-full border px-2 py-0.5 text-[10px] font-medium uppercase ${badge(s.supportStatus)}`}>
                        {s.supportStatus}
                      </span>
                    </div>
                    <div className="mt-0.5 font-mono text-[11px] text-zinc-500">{s.id}</div>
                  </div>
                  {s.supportStatus !== 'unsupported' && (
                    <button
                      onClick={() => runSkill(s.id)}
                      disabled={!connected}
                      className="btn-secondary shrink-0 px-2.5 py-1.5 text-xs"
                      title={connected ? 'Queue skill' : 'Connect to a world first'}
                    >
                      <Play className="h-3 w-3" />
                      Run
                    </button>
                  )}
                </div>
                <p className="mt-2 text-xs text-zinc-600 dark:text-zinc-300">{s.description}</p>
                {s.limitations && (
                  <p className="mt-1.5 text-[11px] text-amber-500/90">Note: {s.limitations}</p>
                )}
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}
