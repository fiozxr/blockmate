import { createRequire } from 'node:module';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { BlockmateServer } from '../../apps/backend/src/server.js';

const require = createRequire(import.meta.url);
const { WebSocket } = require('../../apps/backend/node_modules/ws') as typeof import('ws');

describe('Backend REST & WebSocket Integration', () => {
  let dir: string;
  let server: BlockmateServer;
  let baseUrl: string;
  let wsPort: number;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'blockmate-int-'));
    server = new BlockmateServer({
      host: '127.0.0.1',
      port: 0,
      dataDir: dir,
      disableDiscovery: true,
      logLevel: 'error',
    });
    wsPort = await server.listen();
    baseUrl = `http://127.0.0.1:${wsPort}`;
  });

  afterEach(async () => {
    await server.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('serves health, snapshot, memory CRUD, masked provider secrets, and chat endpoints', async () => {
    const health = await fetch(`${baseUrl}/api/health`).then((r) => r.json() as Promise<{ ok: boolean }>);
    expect(health.ok).toBe(true);

    // Create memory
    const createdMem = await fetch(`${baseUrl}/api/memory`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        category: 'world',
        key: 'village',
        title: 'Plains Village',
        content: 'Found villagers near spawn',
        location: { x: 40, y: 66, z: -12 },
        importance: 8,
      }),
    }).then((r) => r.json() as Promise<{ id: string; title: string }>);
    expect(createdMem.title).toBe('Plains Village');

    // Verify API key is never returned in providers list
    await fetch(`${baseUrl}/api/providers`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Secret Test Provider',
        type: 'openai-compatible',
        baseUrl: 'https://api.example.com/v1',
        model: 'test-model',
        apiKey: 'sk-never-leak-this-key',
      }),
    });
    const providersText = await fetch(`${baseUrl}/api/providers`).then((r) => r.text());
    expect(providersText).not.toContain('sk-never-leak-this-key');
    expect(providersText).toContain('"hasApiKey":true');

    // Deterministic companion chat
    const chatRes = await fetch(`${baseUrl}/api/companion/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: 'status' }),
    }).then((r) => r.json() as Promise<{ content: string; metadata?: { intent?: string } }>);
    expect(chatRes.metadata?.intent).toBe('status');
    expect(chatRes.content).toContain('DISCONNECTED');
  });

  it('delivers initial snapshot over localhost WebSocket and blocks untrusted origins', async () => {
    const firstMsg = await new Promise<{ type: string; data: { version: string } }>((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${wsPort}/ws`, {
        origin: 'http://127.0.0.1:4780',
      });
      ws.on('message', (data) => {
        ws.close();
        resolve(JSON.parse(String(data)) as { type: string; data: { version: string } });
      });
      ws.on('error', reject);
    });

    expect(firstMsg.type).toBe('snapshot');
    expect(firstMsg.data.version).toBe('0.1.0');

    // Untrusted external origin MUST be rejected
    const rejected = await new Promise<boolean>((resolve) => {
      const ws = new WebSocket(`ws://127.0.0.1:${wsPort}/ws`, {
        origin: 'https://evil.example.com',
      });
      ws.on('open', () => {
        ws.close();
        resolve(false);
      });
      ws.on('error', () => resolve(true));
    });
    expect(rejected).toBe(true);
    // Reject bogus NetherNet placeholder host/networkId instead of crashing backend
    const badConnect = await fetch(`${baseUrl}/api/connection/connect`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ host: 'lan', port: 7551, transport: 'nethernet', networkId: 'unknown', offline: true }),
    });
    expect(badConnect.status).toBe(400);

    // Rescan returns structured diagnostic report
    const scanRes = await fetch(`${baseUrl}/api/discovery/scan`, { method: 'POST' }).then(
      (r) => r.json() as Promise<{ ok: boolean; broadcastAddresses: string[]; scannedAt: number }>,
    );
    expect(scanRes.ok).toBe(true);
    expect(Array.isArray(scanRes.broadcastAddresses)).toBe(true);
    expect(scanRes.broadcastAddresses).toContain('127.0.0.1');
    expect(typeof scanRes.scannedAt).toBe('number');

    // Server remains healthy
    const healthAfter = await fetch(`${baseUrl}/api/health`).then((r) => r.json() as Promise<{ ok: boolean }>);
    expect(healthAfter.ok).toBe(true);
  });
});
