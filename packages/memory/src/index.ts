import { randomUUID } from 'node:crypto';
import type {
  MemoryCategory,
  MemoryCreateInput,
  MemoryEntry,
  Vec3,
} from '@blockmate/shared-types';
import type { BlockmateDatabase } from '@blockmate/storage';
import type { SubsystemLogger } from '@blockmate/logging';

interface MemoryRow {
  id: string;
  category: MemoryCategory;
  key: string;
  title: string;
  content: string;
  location_json: string | null;
  dimension: string | null;
  tags_json: string;
  importance: number;
  created_at: number;
  updated_at: number;
  last_accessed_at: number;
}

function rowToEntry(row: MemoryRow): MemoryEntry {
  let location: Vec3 | undefined;
  if (row.location_json) {
    try {
      location = JSON.parse(row.location_json) as Vec3;
    } catch {
      location = undefined;
    }
  }
  let tags: string[] = [];
  try {
    tags = JSON.parse(row.tags_json) as string[];
  } catch {
    tags = [];
  }
  return {
    id: row.id,
    category: row.category,
    key: row.key,
    title: row.title,
    content: row.content,
    location,
    dimension: row.dimension ?? undefined,
    tags,
    importance: row.importance,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lastAccessedAt: row.last_accessed_at,
  };
}

export class MemoryStore {
  constructor(
    private readonly db: BlockmateDatabase,
    private readonly maxEntries = 500,
    private readonly logger?: SubsystemLogger,
  ) {}

  upsert(input: MemoryCreateInput): MemoryEntry {
    const now = Date.now();
    const existing = this.db.db
      .prepare('SELECT id, created_at FROM memories WHERE category = ? AND key = ?')
      .get(input.category, input.key) as { id: string; created_at: number } | undefined;

    const id = existing?.id ?? randomUUID();
    const createdAt = existing?.created_at ?? now;

    this.db.db
      .prepare(
        `INSERT INTO memories (
          id, category, key, title, content, location_json, dimension,
          tags_json, importance, created_at, updated_at, last_accessed_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(category, key) DO UPDATE SET
          title = excluded.title,
          content = excluded.content,
          location_json = excluded.location_json,
          dimension = excluded.dimension,
          tags_json = excluded.tags_json,
          importance = excluded.importance,
          updated_at = excluded.updated_at,
          last_accessed_at = excluded.last_accessed_at`,
      )
      .run(
        id,
        input.category,
        input.key,
        input.title,
        input.content,
        input.location ? JSON.stringify(input.location) : null,
        input.dimension ?? null,
        JSON.stringify(input.tags ?? []),
        input.importance ?? 5,
        createdAt,
        now,
        now,
      );

    this.pruneIfNeeded();

    return {
      id,
      category: input.category,
      key: input.key,
      title: input.title,
      content: input.content,
      location: input.location,
      dimension: input.dimension,
      tags: input.tags ?? [],
      importance: input.importance ?? 5,
      createdAt,
      updatedAt: now,
      lastAccessedAt: now,
    };
  }

  getByKey(category: MemoryCategory, key: string): MemoryEntry | null {
    const row = this.db.db
      .prepare('SELECT * FROM memories WHERE category = ? AND key = ?')
      .get(category, key) as MemoryRow | undefined;
    if (!row) return null;
    this.db.db
      .prepare('UPDATE memories SET last_accessed_at = ? WHERE id = ?')
      .run(Date.now(), row.id);
    return rowToEntry(row);
  }

  getById(id: string): MemoryEntry | null {
    const row = this.db.db.prepare('SELECT * FROM memories WHERE id = ?').get(id) as
      | MemoryRow
      | undefined;
    return row ? rowToEntry(row) : null;
  }

  findLocation(query: string): MemoryEntry | null {
    const norm = query.trim().toLowerCase();
    const rows = this.db.db
      .prepare(
        `SELECT * FROM memories
         WHERE category = 'world' AND location_json IS NOT NULL
         ORDER BY importance DESC, updated_at DESC`,
      )
      .all() as unknown as MemoryRow[];
    for (const r of rows) {
      if (
        r.key.toLowerCase() === norm ||
        r.title.toLowerCase() === norm ||
        r.key.toLowerCase().includes(norm) ||
        r.title.toLowerCase().includes(norm)
      ) {
        return rowToEntry(r);
      }
      try {
        const tags = JSON.parse(r.tags_json) as string[];
        if (tags.some((t) => t.toLowerCase().includes(norm))) {
          return rowToEntry(r);
        }
      } catch {
        // ignore bad tags JSON
      }
    }
    return null;
  }

  list(options?: {
    category?: MemoryCategory;
    search?: string;
    limit?: number;
  }): MemoryEntry[] {
    const limit = Math.min(Math.max(options?.limit ?? 100, 1), 500);
    let sql = 'SELECT * FROM memories WHERE 1=1';
    const params: Array<string | number> = [];

    if (options?.category) {
      sql += ' AND category = ?';
      params.push(options.category);
    }
    if (options?.search && options.search.trim().length > 0) {
      sql += ' AND (title LIKE ? OR content LIKE ? OR key LIKE ? OR tags_json LIKE ?)';
      const pat = `%${options.search.trim()}%`;
      params.push(pat, pat, pat, pat);
    }
    sql += ' ORDER BY importance DESC, updated_at DESC LIMIT ?';
    params.push(limit);

    const rows = this.db.db.prepare(sql).all(...params) as unknown as MemoryRow[];
    return rows.map(rowToEntry);
  }

  delete(id: string): boolean {
    const info = this.db.db.prepare('DELETE FROM memories WHERE id = ?').run(id);
    return Number(info.changes) > 0;
  }

  clear(category?: MemoryCategory): number {
    if (category) {
      const info = this.db.db.prepare('DELETE FROM memories WHERE category = ?').run(category);
      return Number(info.changes);
    }
    const info = this.db.db.prepare('DELETE FROM memories').run();
    return Number(info.changes);
  }

  buildPromptContext(limit = 12): string {
    const entries = this.list({ limit });
    if (entries.length === 0) return 'No saved memories yet.';
    return entries
      .map((e) => {
        const loc = e.location
          ? ` @ (${Math.round(e.location.x)}, ${Math.round(e.location.y)}, ${Math.round(e.location.z)}${e.dimension ? ` in ${e.dimension}` : ''})`
          : '';
        return `- [${e.category}] ${e.title}${loc}: ${e.content}`;
      })
      .join('\n');
  }

  private pruneIfNeeded(): void {
    const countRow = this.db.db
      .prepare('SELECT COUNT(*) AS cnt FROM memories')
      .get() as { cnt: number };
    const excess = countRow.cnt - this.maxEntries;
    if (excess <= 0) return;

    this.db.db
      .prepare(
        `DELETE FROM memories WHERE id IN (
          SELECT id FROM memories
          ORDER BY importance ASC, last_accessed_at ASC
          LIMIT ?
        )`,
      )
      .run(excess);
    this.logger?.debug('Pruned old memories to stay within retention limit', { removed: excess });
  }
}
