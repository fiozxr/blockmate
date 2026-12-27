import { createServer, type Server } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { BlockmateDatabase } from '../../packages/storage/src/index.js';
import { ConfigManager, SecretVault } from '../../packages/core/src/index.js';
import { AIProviderManager } from '../../packages/ai-providers/src/index.js';
import { PerceptionStore } from '../../packages/perception/src/index.js';
import { MemoryStore } from '../../packages/memory/src/index.js';
import { createDefaultSkillRegistry } from '../../packages/skills/src/index.js';
import { ConversationStore } from '../../packages/conversation/src/index.js';
import { CompanionAgent } from '../../packages/agent/src/index.js';
import type { MinecraftAdapter } from '../../packages/minecraft/src/index.js';

function listenJsonServer(
  handler: (url: string, headers: Record<string, string | string[] | undefined>, body: string) => {
    status: number;
    json: unknown;
  },
): Promise<{ server: Server; url: string }> {
  return new Promise((resolve) => {
    const server = createServer((req, res) => {
      let body = '';
      req.on('data', (chunk) => (body += String(chunk)));
      req.on('end', () => {
        const out = handler(req.url ?? '/', req.headers, body);
        res.writeHead(out.status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(out.json));
      });
    });
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as { port: number };
      resolve({ server, url: `http://127.0.0.1:${addr.port}` });
    });
  });
}

function createFakeAdapter(): MinecraftAdapter {
  return {
    transport: 'raknet',
    capabilities: {
      chat: true, movement: true, look: true, jump: true, sneak: true, sprint: true,
      attackEntity: true, swingArm: true, placeBlock: true, breakBlock: true,
      interactBlock: true, equipSlot: true, dropItem: false, crafting: false,
      containerAccess: false, chunkBlockDecoding: false,
    },
    on: () => () => undefined,
    getStatus: () => ({
      state: 'DISCONNECTED', target: null, transport: null, connectedSince: null,
      reconnectAttempt: 0, latencyMs: null, error: null, spawnConfirmed: false,
      protocolVersion: null, movementAuthority: 'unknown',
    }),
    getWorldSnapshot: () => ({
      connected: false, dimension: 'overworld', timeOfDay: 0, isNight: false,
      gameMode: 'survival', position: { x: 10, y: 64, z: 20 }, yaw: 0, pitch: 0,
      onGround: true, health: 20, maxHealth: 20, hunger: 20, maxHunger: 20,
      oxygen: 300, selectedSlot: 0, inventory: [], nearbyPlayers: [],
      nearbyEntities: [], trackedBlockCount: 0, updatedAt: Date.now(),
    }),
    connect: async () => undefined,
    disconnect: async () => undefined,
    sendChat: async () => undefined,
    setMovement: () => undefined,
    setPosition: () => undefined,
    lookAt: () => undefined,
    stopMovement: () => undefined,
    swingArm: async () => undefined,
    attackEntity: async () => false,
    breakBlock: async () => false,
    placeBlock: async () => false,
    interactBlock: async () => false,
    selectHotbarSlot: async () => false,
  };
}

describe('AI Providers & Companion Agent', () => {
  let dir: string;
  let db: BlockmateDatabase;
  let servers: Server[] = [];

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'blockmate-agent-'));
    db = new BlockmateDatabase({ path: join(dir, 'agent.sqlite') });
    servers = [];
  });

  afterEach(async () => {
    for (const s of servers) {
      await new Promise<void>((r) => s.close(() => r()));
    }
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('works seamlessly with both Ollama and OpenAI-compatible HTTP providers without exposing API keys', async () => {
    const ollama = await listenJsonServer((url) => {
      if (url === '/api/tags') {
        return { status: 200, json: { models: [{ name: 'qwen2.5:7b' }] } };
      }
      if (url === '/api/show') {
        return { status: 200, json: { capabilities: ['completion'] } };
      }
      return {
        status: 200,
        json: {
          message: { content: JSON.stringify({ reply: 'Hello from Ollama!', actions: [] }) },
          prompt_eval_count: 100,
          eval_count: 12,
        },
      };
    });
    servers.push(ollama.server);

    let receivedAuth = '';
    const openai = await listenJsonServer((url, headers) => {
      receivedAuth = String(headers['authorization'] ?? '');
      if (url === '/v1/models') {
        return { status: 200, json: { data: [{ id: 'custom-model' }] } };
      }
      return {
        status: 200,
        json: {
          model: 'custom-model',
          choices: [{ message: { content: JSON.stringify({ reply: 'Hello from OpenAI-compat!', actions: [] }) } }],
          usage: { prompt_tokens: 90, completion_tokens: 10 },
        },
      };
    });
    servers.push(openai.server);

    const vault = new SecretVault(dir, db);
    const configManager = new ConfigManager(db);
    const providers = new AIProviderManager(db, vault);
    const agent = new CompanionAgent(
      db,
      configManager,
      createFakeAdapter(),
      new PerceptionStore(),
      new MemoryStore(db),
      createDefaultSkillRegistry(),
      new ConversationStore(db),
      providers,
    );

    const ollamaCfg = providers.createProvider({
      name: 'Mock Ollama',
      type: 'ollama',
      baseUrl: ollama.url,
      model: 'qwen2.5:7b',
      timeoutMs: 5000,
      temperature: 0.4,
      topP: 0.9,
      maxOutputTokens: 256,
      capabilities: { streaming: true, toolCalling: false, structuredOutput: true },
    });
    providers.setActiveProvider(ollamaCfg.id);
    const status1 = await providers.testProvider(ollamaCfg.id);
    expect(status1.reachable).toBe(true);
    expect(status1.availableModels).toContain('qwen2.5:7b');

    const reply1 = await agent.handleUserMessage('hi', 'dashboard');
    expect(reply1.content).toBe('Hello from Ollama!');
    expect(reply1.metadata?.model).toBe('qwen2.5:7b');
    expect(reply1.metadata?.fallbackUsed).toBeUndefined();

    // Now switch to OpenAI-compatible provider with encrypted API key
    const oaiCfg = providers.createProvider({
      name: 'Mock OpenAI',
      type: 'openai-compatible',
      baseUrl: `${openai.url}/v1`,
      model: 'custom-model',
      apiKey: 'sk-test-secret-value',
      timeoutMs: 5000,
      temperature: 0.4,
      topP: 0.9,
      maxOutputTokens: 256,
      capabilities: { streaming: false, toolCalling: false, structuredOutput: true },
    });
    expect(oaiCfg.hasApiKey).toBe(true);
    expect(JSON.stringify(oaiCfg)).not.toContain('sk-test-secret-value');

    providers.setActiveProvider(oaiCfg.id);
    const reply2 = await agent.handleUserMessage('Any mining tips?', 'dashboard');
    expect(reply2.content).toBe('Hello from OpenAI-compat!');
    expect(receivedAuth).toBe('Bearer sk-test-secret-value');

    agent.shutdown();
  });

  it('degrades gracefully when AI provider is unreachable without crashing', async () => {
    const vault = new SecretVault(dir, db);
    const configManager = new ConfigManager(db);
    const providers = new AIProviderManager(db, vault);
    const bad = providers.createProvider({
      name: 'Dead Endpoint',
      type: 'ollama',
      baseUrl: 'http://127.0.0.1:1',
      model: 'none',
      timeoutMs: 1000,
      temperature: 0.4,
      topP: 0.9,
      maxOutputTokens: 128,
      capabilities: { streaming: false, toolCalling: false, structuredOutput: false },
    });
    providers.setActiveProvider(bad.id);

    const agent = new CompanionAgent(
      db,
      configManager,
      createFakeAdapter(),
      new PerceptionStore(),
      new MemoryStore(db),
      createDefaultSkillRegistry(),
      new ConversationStore(db),
      providers,
    );

    const reply = await agent.handleUserMessage('Plan a castle build', 'dashboard');
    expect(reply.metadata?.fallbackUsed).toBe(true);
    expect(reply.content.toLowerCase()).toContain('offline');

    // Deterministic stop still works immediately
    const stopReply = await agent.handleUserMessage('stop', 'dashboard');
    expect(stopReply.metadata?.intent).toBe('stop');
    agent.shutdown();
  });

  it('executes native tool_calls, resolves skill aliases, and auto-retries when tools are rejected', async () => {
    let seenToolsCount = 0;
    let calls = 0;
    const toolServer = await listenJsonServer((url, _headers, body) => {
      if (url === '/api/tags') return { status: 200, json: { models: [{ name: 'qwen2.5:7b' }] } };
      calls++;
      const parsed = JSON.parse(body || '{}') as { tools?: unknown[] };
      if (calls === 1) {
        seenToolsCount = Array.isArray(parsed.tools) ? parsed.tools.length : 0;
        // Simulate model emitting native tool_call with an alias name
        return {
          status: 200,
          json: {
            message: {
              content: 'Saving this spot as camp!',
              tool_calls: [{ function: { name: 'remember', arguments: { label: 'camp', note: null } } }],
            },
          },
        };
      }
      if (calls === 2) {
        // Simulate model rejecting native `tools` (HTTP 400) -> should auto-retry in JSON mode!
        return { status: 400, json: { error: 'model does not support tools' } };
      }
      return {
        status: 200,
        json: {
          message: {
            content: JSON.stringify({
              reply: 'Saved base!',
              actions: [{ skill: 'save_location', args: { label: 'base' } }],
            }),
          },
        },
      };
    });
    servers.push(toolServer.server);

    const vault = new SecretVault(dir, db);
    const configManager = new ConfigManager(db);
    const providers = new AIProviderManager(db, vault);
    const memory = new MemoryStore(db);
    const agent = new CompanionAgent(
      db,
      configManager,
      createFakeAdapter(),
      new PerceptionStore(),
      memory,
      createDefaultSkillRegistry(),
      new ConversationStore(db),
      providers,
    );

    const cfg = providers.createProvider({
      name: 'Tool Test Ollama',
      type: 'ollama',
      baseUrl: toolServer.url,
      model: 'qwen2.5:7b',
      timeoutMs: 5000,
      temperature: 0.2,
      topP: 0.9,
      maxOutputTokens: 256,
      capabilities: { streaming: false, toolCalling: true, structuredOutput: true },
    });
    providers.setActiveProvider(cfg.id);

    // 1. Native tool_call + alias ("remember" -> "remember_location") + null param strip
    await agent.handleUserMessage('remember this spot as camp', 'dashboard');
    await new Promise((r) => setTimeout(r, 120));
    expect(seenToolsCount).toBeGreaterThan(10);
    expect(memory.findLocation('camp')).not.toBeNull();

    // 2. HTTP 400 "does not support tools" -> auto-retry in JSON mode + alias "save_location"
    await agent.handleUserMessage('save this as base', 'dashboard');
    await new Promise((r) => setTimeout(r, 120));
    expect(memory.findLocation('base')).not.toBeNull();

    agent.shutdown();
  });

  it('handles OpenAI-compatible empty-content tool_calls, closed-loop query tools, and HTTP 400 error text', async () => {
    let reqCount = 0;
    let sawToolChoice = '';
    let sawToolResultMsg = false;
    let sawJsonOnlyPrompt = false;

    const oaiServer = await listenJsonServer((url, _headers, body) => {
      if (url === '/v1/models') return { status: 200, json: { data: [{ id: 'gpt-compat' }] } };
      reqCount++;
      const parsed = JSON.parse(body || '{}') as {
        tool_choice?: string;
        messages?: Array<{ role: string; content?: string | null; tool_call_id?: string }>;
      };

      if (reqCount === 1) {
        sawToolChoice = parsed.tool_choice ?? '';
        const sys = parsed.messages?.find((m) => m.role === 'system')?.content ?? '';
        sawJsonOnlyPrompt = sys.includes('ALWAYS respond with valid JSON');
        // Standard OpenAI tool-call response with content: null
        return {
          status: 200,
          json: {
            model: 'gpt-compat',
            choices: [
              {
                message: {
                  content: null,
                  tool_calls: [
                    {
                      id: 'call_1',
                      type: 'function',
                      function: { name: 'recall_locations', arguments: '{}' },
                    },
                  ],
                },
                finish_reason: 'tool_calls',
              },
            ],
          },
        };
      }

      if (reqCount === 2) {
        sawToolResultMsg = Boolean(
          parsed.messages?.some((m) => m.role === 'tool' && m.tool_call_id === 'call_1'),
        );
        // Follow-up round: model gets real tool output and queues a physical action with empty content
        return {
          status: 200,
          json: {
            model: 'gpt-compat',
            choices: [
              {
                message: {
                  content: null,
                  tool_calls: [
                    {
                      id: 'call_2',
                      type: 'function',
                      function: { name: 'remember_location', arguments: JSON.stringify({ label: 'tower' }) },
                    },
                  ],
                },
                finish_reason: 'tool_calls',
              },
            ],
          },
        };
      }

      // Non-tool HTTP 400 error body must NOT be swallowed empty
      return { status: 400, json: { error: { message: 'bad max_tokens value' } } };
    });
    servers.push(oaiServer.server);

    const vault = new SecretVault(dir, db);
    const configManager = new ConfigManager(db);
    const providers = new AIProviderManager(db, vault);
    const memory = new MemoryStore(db);
    const agent = new CompanionAgent(
      db,
      configManager,
      createFakeAdapter(),
      new PerceptionStore(),
      memory,
      createDefaultSkillRegistry(),
      new ConversationStore(db),
      providers,
    );

    const cfg = providers.createProvider({
      name: 'OpenAI Tool Loop',
      type: 'openai-compatible',
      baseUrl: `${oaiServer.url}/v1`,
      model: 'gpt-compat',
      apiKey: 'sk-test-loop',
      timeoutMs: 5000,
      temperature: 0.2,
      topP: 0.9,
      maxOutputTokens: 256,
      capabilities: { streaming: false, toolCalling: true, structuredOutput: true },
    });
    providers.setActiveProvider(cfg.id);

    const reply = await agent.handleUserMessage('check saved spots and mark this as tower', 'dashboard');
    await new Promise((r) => setTimeout(r, 120));

    expect(sawToolChoice).toBe('auto');
    expect(sawJsonOnlyPrompt).toBe(false);
    expect(sawToolResultMsg).toBe(true);
    expect(memory.findLocation('tower')).not.toBeNull();
    expect(reply.content).not.toContain("didn't get a clear response");
    expect(reply.content.toLowerCase()).toContain('remember location');

    await expect(
      providers.generateForRole('conversation', {
        messages: [{ role: 'user', content: 'hi' }],
      }),
    ).rejects.toThrow(/bad max_tokens value/);

    agent.shutdown();
  });
});
