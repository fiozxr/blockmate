import { useEffect, useState } from 'react';
import { Brain, Plus, Search, Trash2, MapPin } from 'lucide-react';
import type { MemoryCategory, MemoryEntry } from '../lib/types';
import { apiRequest } from '../lib/api';

const CATEGORIES: Array<MemoryCategory | 'all'> = ['all', 'world', 'user', 'project', 'episodic'];

export function MemoryPage({ refreshKey }: { refreshKey: number }) {
  const [entries, setEntries] = useState<MemoryEntry[]>([]);
  const [category, setCategory] = useState<MemoryCategory | 'all'>('all');
  const [search, setSearch] = useState('');
  const [newCat, setNewCat] = useState<MemoryCategory>('world');
  const [newTitle, setNewTitle] = useState('');
  const [newContent, setNewContent] = useState('');
  const [locX, setLocX] = useState('');
  const [locY, setLocY] = useState('');
  const [locZ, setLocZ] = useState('');

  const load = async () => {
    const qs = new URLSearchParams();
    if (category !== 'all') qs.set('category', category);
    if (search.trim()) qs.set('search', search.trim());
    const data = await apiRequest<MemoryEntry[]>(`/api/memory?${qs.toString()}`);
    setEntries(data);
  };

  useEffect(() => {
    void load();
  }, [category, search, refreshKey]);

  const add = async () => {
    if (!newTitle.trim() || !newContent.trim()) return;
    const hasLoc = locX !== '' && locY !== '' && locZ !== '';
    await apiRequest('/api/memory', {
      method: 'POST',
      body: JSON.stringify({
        category: newCat,
        key: newTitle.trim().toLowerCase().replace(/\s+/g, '_'),
        title: newTitle.trim(),
        content: newContent.trim(),
        location: hasLoc ? { x: Number(locX), y: Number(locY), z: Number(locZ) } : undefined,
        importance: 7,
      }),
    });
    setNewTitle('');
    setNewContent('');
    setLocX('');
    setLocY('');
    setLocZ('');
    await load();
  };

  const remove = async (id: string) => {
    await apiRequest(`/api/memory/${id}`, { method: 'DELETE' });
    await load();
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold tracking-tight">Memory</h1>
        <p className="text-sm text-zinc-500 dark:text-zinc-400">
          Persistent SQLite memory across restarts — locations, preferences, projects, and events.
        </p>
      </div>

      <div className="card p-5 space-y-3">
        <div className="flex items-center gap-2 text-sm font-semibold">
          <Plus className="h-4 w-4 text-emerald-500" />
          Add Memory
        </div>
        <div className="grid gap-3 sm:grid-cols-3">
          <select className="input" value={newCat} onChange={(e) => setNewCat(e.target.value as MemoryCategory)}>
            <option value="world">World / Location</option>
            <option value="user">User Preference</option>
            <option value="project">Project</option>
            <option value="episodic">Episodic Note</option>
          </select>
          <input className="input" value={newTitle} onChange={(e) => setNewTitle(e.target.value)} placeholder="Title (e.g. Home Base)" />
          <div className="flex gap-2">
            <input className="input font-mono" value={locX} onChange={(e) => setLocX(e.target.value)} placeholder="X" />
            <input className="input font-mono" value={locY} onChange={(e) => setLocY(e.target.value)} placeholder="Y" />
            <input className="input font-mono" value={locZ} onChange={(e) => setLocZ(e.target.value)} placeholder="Z" />
          </div>
        </div>
        <input className="input" value={newContent} onChange={(e) => setNewContent(e.target.value)} placeholder="Details to remember..." />
        <button onClick={add} disabled={!newTitle.trim() || !newContent.trim()} className="btn-primary">
          Save Memory
        </button>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-1.5">
          {CATEGORIES.map((c) => (
            <button
              key={c}
              onClick={() => setCategory(c)}
              className={`rounded-lg px-3 py-1.5 text-xs font-medium capitalize transition ${
                category === c
                  ? 'bg-emerald-600 text-white'
                  : 'border border-zinc-300 text-zinc-600 dark:border-zinc-700 dark:text-zinc-300'
              }`}
            >
              {c}
            </button>
          ))}
        </div>
        <div className="relative w-64">
          <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-zinc-500" />
          <input className="input pl-8" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search memory..." />
        </div>
      </div>

      <div className="grid gap-3 md:grid-cols-2">
        {entries.length === 0 ? (
          <div className="card p-6 text-sm text-zinc-500 md:col-span-2">
            No matching memories stored yet.
          </div>
        ) : (
          entries.map((m) => (
            <div key={m.id} className="card flex items-start justify-between gap-3 p-4">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <Brain className="h-4 w-4 shrink-0 text-emerald-500" />
                  <span className="truncate text-sm font-semibold">{m.title}</span>
                  <span className="rounded bg-zinc-200 px-1.5 py-0.5 text-[10px] uppercase dark:bg-zinc-800">
                    {m.category}
                  </span>
                </div>
                <p className="mt-1.5 text-xs text-zinc-600 dark:text-zinc-300">{m.content}</p>
                {m.location && (
                  <div className="mt-2 inline-flex items-center gap-1 font-mono text-[11px] text-sky-500">
                    <MapPin className="h-3 w-3" />
                    {m.location.x.toFixed(0)}, {m.location.y.toFixed(0)}, {m.location.z.toFixed(0)}
                  </div>
                )}
              </div>
              <button onClick={() => remove(m.id)} className="rounded-md p-1.5 text-zinc-400 hover:bg-rose-500/10 hover:text-rose-500">
                <Trash2 className="h-4 w-4" />
              </button>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
