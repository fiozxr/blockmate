import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { redactSecrets } from '../../packages/logging/src/index.js';
import { BlockmateDatabase } from '../../packages/storage/src/index.js';
import { ConfigManager, SecretVault } from '../../packages/core/src/index.js';
import { MemoryStore } from '../../packages/memory/src/index.js';
import { classifyFastIntent } from '../../packages/conversation/src/index.js';
import { extractJsonFromText, trimMessagesToBudget } from '../../packages/ai-core/src/index.js';

describe('Core, Security & Persistence', () => {
  let dir: string;
  let db: BlockmateDatabase;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'blockmate-core-'));
    db = new BlockmateDatabase({ path: join(dir, 'test.sqlite') });
  });

  afterEach(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('redacts tokens, API keys, JWTs, and sensitive object keys in logs', () => {
    const out = redactSecrets({
      apiKey: 'sk-1234567890abcdef1234567890',
      nested: { xstsToken: 'secret-value', note: 'Bearer abcdef.12345.67890' },
      jwt: 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U',
      safe: 'hello world',
    }) as Record<string, unknown>;

    expect(out['apiKey']).toBe('[REDACTED]');
    expect((out['nested'] as Record<string, unknown>)['xstsToken']).toBe('[REDACTED]');
    expect((out['nested'] as Record<string, unknown>)['note']).toBe('[REDACTED]');
    expect(out['jwt']).toBe('[REDACTED]');
    expect(out['safe']).toBe('hello world');
  });

  it('encrypts and decrypts secrets using AES-256-GCM in SQLite', () => {
    const vault = new SecretVault(dir, db);
    vault.setSecret('openai_key', 'sk-super-secret-test-key');
    expect(vault.hasSecret('openai_key')).toBe(true);
    expect(vault.getSecret('openai_key')).toBe('sk-super-secret-test-key');

    // Verify plaintext is NOT stored in SQLite
    const raw = db.db
      .prepare('SELECT ciphertext FROM secrets WHERE key = ?')
      .get('openai_key') as { ciphertext: string };
    expect(raw.ciphertext).not.toContain('sk-super-secret-test-key');

    vault.deleteSecret('openai_key');
    expect(vault.hasSecret('openai_key')).toBe(false);
    expect(vault.getSecret('openai_key')).toBeNull();
  });

  it('validates and persists configuration updates', () => {
    const cfg = new ConfigManager(db);
    expect(cfg.get().application.name).toBe('BLOCKMATE');

    const updated = cfg.update({
      agent: { ...cfg.get().agent, autonomy: 'companion', followDistance: 5 },
    });
    expect(updated.agent.autonomy).toBe('companion');
    expect(updated.agent.followDistance).toBe(5);

    // Reload from same DB
    const cfg2 = new ConfigManager(db);
    expect(cfg2.get().agent.autonomy).toBe('companion');
  });

  it('persists, searches, finds locations, and prunes memories', () => {
    const mem = new MemoryStore(db, 3);
    mem.upsert({
      category: 'world',
      key: 'home',
      title: 'Home Base',
      content: 'Wooden starter cabin near the river',
      location: { x: 100, y: 65, z: -42 },
      dimension: 'overworld',
      tags: ['home', 'base'],
      importance: 9,
    });
    mem.upsert({
      category: 'episodic',
      key: 'e1',
      title: 'Low priority event',
      content: 'Saw a sheep',
      tags: [],
      importance: 1,
    });
    mem.upsert({
      category: 'user',
      key: 'style',
      title: 'Chat style',
      content: 'Keep replies concise',
      tags: [],
      importance: 8,
    });
    mem.upsert({
      category: 'project',
      key: 'house',
      title: 'Build House',
      content: 'Need oak logs and stone',
      tags: [],
      importance: 7,
    });

    // Limit is 3 so lowest-importance memory should be pruned
    expect(mem.list().length).toBe(3);
    const home = mem.findLocation('home');
    expect(home?.location).toEqual({ x: 100, y: 65, z: -42 });
    expect(mem.getByKey('episodic', 'e1')).toBeNull();
  });

  it('classifies fast deterministic companion intents accurately', () => {
    expect(classifyFastIntent('stop')).toEqual({ kind: 'stop' });
    expect(classifyFastIntent('Hey, follow me!')).toEqual({ kind: 'follow' });
    expect(classifyFastIntent('stay here')).toEqual({ kind: 'stay' });
    expect(classifyFastIntent('remember this location as home')).toEqual({
      kind: 'remember_location',
      label: 'home',
    });
    expect(classifyFastIntent('go back to base')).toEqual({
      kind: 'go_to_location',
      label: 'base',
    });
    expect(classifyFastIntent('can you help me design a cozy survival cottage?')).toEqual({
      kind: 'llm_needed',
    });
  });

  it('trims conversation messages to token budget and extracts fenced JSON', () => {
    const trimmed = trimMessagesToBudget(
      [
        { role: 'system', content: 'sys' },
        { role: 'user', content: 'a'.repeat(400) },
        { role: 'assistant', content: 'b'.repeat(400) },
        { role: 'user', content: 'recent' },
      ],
      60,
    );
    expect(trimmed[0]?.role).toBe('system');
    expect(trimmed[trimmed.length - 1]?.content).toBe('recent');
    expect(trimmed.length).toBeLessThan(4);

    const parsed = extractJsonFromText('Sure!\n```json\n{"reply":"ok","actions":[]}\n```') as {
      reply: string;
    };
    expect(parsed.reply).toBe('ok');
  });
});
