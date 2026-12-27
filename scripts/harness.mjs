#!/usr/bin/env node
/**
 * BLOCKMATE Agent & Protocol Harness
 *
 * Modes:
 *   1. Self-check (default, offline, zero API key required):
 *        node scripts/harness.mjs
 *      Verifies OpenAI-compatible native tool calling, empty-content handling,
 *      closed-loop query tools, skill execution on a recording adapter, and
 *      Bedrock 1.26.70 action packet serialization.
 *
 *   2. Live OpenAI-compatible provider probe (no Minecraft server required):
 *        node scripts/harness.mjs --base-url https://api.example.com/v1 --model my-model --api-key sk-...
 *      OR read your saved active provider directly from local SQLite:
 *        node scripts/harness.mjs --use-saved
 *
 *      NOTE: API keys are never printed to stdout or logs.
 */

import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BlockmateDatabase } from '../packages/storage/dist/index.js';
import { ConfigManager, SecretVault, resolveDataDir } from '../packages/core/dist/index.js';
import { AIProviderManager } from '../packages/ai-providers/dist/index.js';
import { PerceptionStore } from '../packages/perception/dist/index.js';
import { MemoryStore } from '../packages/memory/dist/index.js';
import { createDefaultSkillRegistry } from '../packages/skills/dist/index.js';
import { ConversationStore } from '../packages/conversation/dist/index.js';
import { CompanionAgent } from '../packages/agent/dist/index.js';

const require = createRequire(import.meta.url);

function parseArgs(argv) {
  const args = { useSaved: false, baseUrl: '', model: '', apiKey: '', type: 'openai-compatible', json: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--use-saved') args.useSaved = true;
    else if (a === '--json') args.json = true;
    else if (a === '--base-url' && argv[i + 1]) args.baseUrl = argv[++i];
    else if (a === '--model' && argv[i + 1]) args.model = argv[++i];
    else if (a === '--api-key' && argv[i + 1]) args.apiKey = argv[++i];
    else if (a === '--type' && argv[i + 1]) args.type = argv[++i];
  }
  return args;
}

function createRecordingAdapter() {
  const actions = [];
  const listeners = new Map();
  const emit = (ev, payload) => {
    for (const fn of listeners.get(ev) ?? []) fn(payload);
  };
  let position = { x: 10, y: 64, z: 20 };
  let selectedSlot = 0;
  const inventory = [
    { slot: 0, runtimeId: 1, name: 'iron_sword', count: 1 },
    { slot: 1, runtimeId: 2, name: 'cooked_beef', count: 8 },
    { slot: 2, runtimeId: 3, name: 'cobblestone', count: 32 },
  ];
  const players = [
    { runtimeId: '42', username: 'Steve', position: { x: 15, y: 64, z: 22 }, yaw: 0, pitch: 0, lastSeenAt: Date.now() },
  ];
  const entities = [
    { runtimeId: '99', type: 'minecraft:zombie', position: { x: 13, y: 64, z: 20 }, yaw: 0, pitch: 0, isHostile: true, isPlayer: false, lastSeenAt: Date.now() },
  ];

  const adapter = {
    transport: 'raknet',
    actions,
    capabilities: {
      chat: true, movement: true, look: true, jump: true, sneak: true, sprint: true,
      attackEntity: true, swingArm: true, placeBlock: true, breakBlock: true,
      interactBlock: true, equipSlot: true, dropItem: true, crafting: false,
      containerAccess: false, chunkBlockDecoding: false,
    },
    seedPerception() {
      emit('spawn', { position, dimension: 'overworld', gameMode: 'survival', runtimeEntityId: '1' });
      emit('inventory', { items: inventory, selectedSlot });
      for (const p of players) emit('playerAdd', p);
      for (const e of entities) emit('entityAdd', e);
    },
    on(ev, fn) {
      if (!listeners.has(ev)) listeners.set(ev, new Set());
      listeners.get(ev).add(fn);
      return () => listeners.get(ev)?.delete(fn);
    },
    getStatus: () => ({
      state: 'CONNECTED', target: { host: '127.0.0.1', port: 19132 }, transport: 'raknet',
      connectedSince: Date.now(), reconnectAttempt: 0, latencyMs: 5, error: null,
      spawnConfirmed: true, protocolVersion: '1.26.70', movementAuthority: 'server',
    }),
    getWorldSnapshot: () => ({
      connected: true, dimension: 'overworld', timeOfDay: 6000, isNight: false,
      gameMode: 'survival', position: { ...position }, yaw: 0, pitch: 0, onGround: true,
      health: 20, maxHealth: 20, hunger: 18, maxHunger: 20, oxygen: 300,
      selectedSlot, inventory: [...inventory], nearbyPlayers: [...players],
      nearbyEntities: [...entities], trackedBlockCount: 0, updatedAt: Date.now(),
    }),
    connect: async () => undefined,
    disconnect: async () => undefined,
    sendChat: async (msg) => { actions.push({ type: 'chat', msg }); },
    setMovement: (m) => {
      actions.push({ type: 'move', input: m });
      if (m.forward) position = { ...position, z: position.z + 0.5 };
    },
    setPosition: (pos) => { position = { ...pos }; },
    lookAt: (t) => { actions.push({ type: 'lookAt', target: t }); },
    stopMovement: () => { actions.push({ type: 'stop' }); },
    swingArm: async () => { actions.push({ type: 'swingArm' }); },
    attackEntity: async (id) => { actions.push({ type: 'attack', id }); return true; },
    breakBlock: async (pos, face) => { actions.push({ type: 'breakBlock', pos, face }); return true; },
    finishBreakBlock: async (pos, face) => { actions.push({ type: 'finishBreakBlock', pos, face }); return true; },
    placeBlock: async (pos, face) => { actions.push({ type: 'placeBlock', pos, face }); return true; },
    interactBlock: async (pos, face) => { actions.push({ type: 'interactBlock', pos, face }); return true; },
    interactEntity: async (id) => { actions.push({ type: 'interactEntity', id }); return true; },
    useHeldItem: async () => { actions.push({ type: 'useHeldItem' }); return true; },
    dropHeldItem: async (count) => { actions.push({ type: 'dropHeldItem', count }); return true; },
    selectHotbarSlot: async (slot) => { selectedSlot = slot; actions.push({ type: 'equipSlot', slot }); return true; },
  };
  return adapter;
}

function createMockOpenAIServer() {
  let step = 0;
  const stats = { requests: 0, sawToolChoice: false, sawToolResult: false, sawCleanToolsPrompt: false };
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += String(c)));
    req.on('end', () => {
      if (req.url === '/v1/models') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: [{ id: 'harness-mock' }] }));
        return;
      }
      stats.requests++;
      step++;
      const parsed = JSON.parse(body || '{}');
      if (parsed.tool_choice === 'auto') stats.sawToolChoice = true;
      const sys = (parsed.messages ?? []).find((m) => m.role === 'system')?.content ?? '';
      if (!sys.includes('ALWAYS respond with valid JSON')) stats.sawCleanToolsPrompt = true;
      if ((parsed.messages ?? []).some((m) => m.role === 'tool')) stats.sawToolResult = true;

      let response;
      if (step === 1) {
        // Round 1: query inventory with empty content (standard OpenAI behavior)
        response = {
          model: 'harness-mock',
          choices: [{
            message: {
              content: null,
              tool_calls: [{ id: 'hc_1', type: 'function', function: { name: 'inspect_inventory', arguments: '{}' } }],
            },
            finish_reason: 'tool_calls',
          }],
        };
      } else if (step === 2) {
        // Round 2: after seeing inventory, equip sword & swing arm
        response = {
          model: 'harness-mock',
          choices: [{
            message: {
              content: 'Checking my sword and waving!',
              tool_calls: [
                { id: 'hc_2', type: 'function', function: { name: 'equip_item', arguments: '{"itemName":"sword"}' } },
                { id: 'hc_3', type: 'function', function: { name: 'swing_arm', arguments: '{}' } },
              ],
            },
            finish_reason: 'tool_calls',
          }],
        };
      } else if (step === 3) {
        // Scenario 2: jump with content: null
        response = {
          model: 'harness-mock',
          choices: [{
            message: {
              content: null,
              tool_calls: [{ id: 'hc_4', type: 'function', function: { name: 'jump', arguments: '{}' } }],
            },
            finish_reason: 'tool_calls',
          }],
        };
      } else {
        response = {
          model: 'harness-mock',
          choices: [{
            message: { content: 'All set!' },
            finish_reason: 'stop',
          }],
        };
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(response));
    });
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, url: `http://127.0.0.1:${addr.port}/v1`, stats });
    });
  });
}

function checkPacketSerialization() {
  const pnpmDir = join(process.cwd(), 'node_modules/.pnpm');
  const bpEntry = existsSync(pnpmDir)
    ? readdirSync(pnpmDir).find((n) => n.startsWith('bedrock-protocol@'))
    : null;
  if (!bpEntry) return { name: 'Bedrock 1.26.70 packets', pass: false, detail: 'bedrock-protocol not found' };

  const { createSerializer } = require(
    join(pnpmDir, bpEntry, 'node_modules/bedrock-protocol/src/transforms/serializer'),
  );
  const s = createSerializer('1.26.70');
  const cases = [
    ['text(authored)', 'text', { needs_translation: false, category: 'authored', type: 'chat', source_name: 'Bot', message: 'hi', xuid: '', platform_chat_id: '', has_filtered_message: false }],
    ['player_auth_input', 'player_auth_input', { pitch: 0, yaw: 0, position: { x: 0, y: 64, z: 0 }, move_vector: { x: 0, z: 1 }, head_yaw: 0, input_data: ['up', 'block_action'], input_mode: 'mouse', play_mode: 'screen', interaction_model: 'touch', interact_rotation: { x: 0, z: 0 }, tick: 50000n, delta: { x: 0, y: 0, z: 0.21 }, block_action: [{ action: 'start_break', position: { x: 1, y: 64, z: 1 }, face: 1 }], analogue_move_vector: { x: 0, z: 1 }, camera_orientation: { x: 0, y: 0, z: 1 }, raw_move_vector: { x: 0, z: 1 } }],
    ['animate(main_hand)', 'animate', { action_id: 'swing_arm', runtime_entity_id: 1n, data: 0, has_swing_source: false, hand: 'main_hand' }],
    ['tx_place', 'inventory_transaction', { transaction: { legacy: { legacy_request_id: 0 }, transaction_type: 'item_use', actions: [], transaction_data: { action_type: 'click_block', trigger_type: 'player_input', block_position: { x: 0, y: 64, z: 0 }, face: 1, hotbar_slot: 0, hand: 'main_hand', held_item: { network_id: 0 }, player_pos: { x: 0, y: 64, z: 0 }, click_pos: { x: 0.5, y: 0.5, z: 0.5 }, block_runtime_id: 0, client_prediction: 'success', client_cooldown_state: 'off' } } }],
  ];
  const failures = [];
  for (const [label, name, params] of cases) {
    try {
      const buf = s.createPacketBuffer({ name, params });
      if (buf.length <= 0) failures.push(`${label}: empty`);
    } catch (e) {
      failures.push(`${label}: ${e.message}`);
    }
  }
  return {
    name: 'Bedrock 1.26.70 packets',
    pass: failures.length === 0,
    detail: failures.length === 0 ? `${cases.length}/${cases.length} serialized` : failures.join('; '),
  };
}

async function waitFor(ms) {
  await new Promise((r) => setTimeout(r, ms));
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const results = [];
  const isLive = Boolean(args.useSaved || (args.baseUrl && args.model));

  if (isLive) {
    // Live OpenAI-compatible / Ollama probe against recording Minecraft adapter
    const dir = args.useSaved ? resolveDataDir() : mkdtempSync(join(tmpdir(), 'blockmate-harness-'));
    const db = new BlockmateDatabase({ path: join(dir, 'blockmate.sqlite') });
    const vault = new SecretVault(dir, db);
    const configManager = new ConfigManager(db);
    const providers = new AIProviderManager(db, vault);
    const adapter = createRecordingAdapter();
    const perception = new PerceptionStore();
    const agent = new CompanionAgent(
      db, configManager, adapter, perception, new MemoryStore(db),
      createDefaultSkillRegistry(), new ConversationStore(db), providers,
    );
    agent.start();
    adapter.seedPerception();

    try {
      let target = providers.getActiveProvider();
      if (!args.useSaved) {
        const created = providers.createProvider({
          name: 'Harness Live Target',
          type: args.type === 'ollama' ? 'ollama' : 'openai-compatible',
          baseUrl: args.baseUrl,
          model: args.model,
          apiKey: args.apiKey || undefined,
          timeoutMs: 30000,
          temperature: 0.2,
          topP: 0.9,
          maxOutputTokens: 512,
          capabilities: { streaming: false, toolCalling: true, structuredOutput: true },
        });
        providers.setActiveProvider(created.id);
        target = created;
      }

      if (!target) {
        console.error('No active provider found.');
        process.exit(1);
      }

      console.log(`\nBLOCKMATE Live Harness -> ${target.name} (${target.type} / ${target.model})`);
      console.log(`Endpoint: ${target.baseUrl} | toolCalling=${target.capabilities.toolCalling} | structuredOutput=${target.capabilities.structuredOutput}\n`);

      const prompts = [
        { text: 'Check your inventory', expectActionOrMention: /sword|beef|cobblestone|inventory/i },
        { text: 'Jump and wave at me', expectActions: ['jump', 'swing_arm'] },
        { text: 'Remember this spot as harness_camp', expectActions: ['remember_location'] },
      ];

      for (const p of prompts) {
        const before = adapter.actions.length;
        const t0 = Date.now();
        const reply = await agent.handleUserMessage(p.text, 'dashboard', 'Steve');
        await waitFor(600);
        const dt = Date.now() - t0;
        const fired = adapter.actions.slice(before).filter((a) => a.type !== 'chat').map((a) => a.type);
        const ok = p.expectActions
          ? p.expectActions.some((s) => reply.content.toLowerCase().includes(s.replace('_', ' ')) || fired.length > 0)
          : p.expectActionOrMention.test(reply.content);
        results.push({
          name: `Prompt: "${p.text}"`,
          pass: ok && !reply.metadata?.fallbackUsed,
          detail: `${dt}ms | reply="${reply.content.slice(0, 120)}" | adapterActions=[${fired.join(',')}]`,
        });
      }
    } finally {
      agent.shutdown();
      db.close();
      if (!args.useSaved) rmSync(dir, { recursive: true, force: true });
    }
  } else {
    // Offline self-check harness
    const mock = await createMockOpenAIServer();
    const dir = mkdtempSync(join(tmpdir(), 'blockmate-harness-'));
    const db = new BlockmateDatabase({ path: join(dir, 'blockmate.sqlite') });
    const vault = new SecretVault(dir, db);
    const configManager = new ConfigManager(db);
    const providers = new AIProviderManager(db, vault);
    const adapter = createRecordingAdapter();
    const perception = new PerceptionStore();
    const agent = new CompanionAgent(
      db, configManager, adapter, perception, new MemoryStore(db),
      createDefaultSkillRegistry(), new ConversationStore(db), providers,
    );
    agent.start();
    adapter.seedPerception();

    try {
      const cfg = providers.createProvider({
        name: 'Harness Mock OpenAI',
        type: 'openai-compatible',
        baseUrl: mock.url,
        model: 'harness-mock',
        apiKey: 'sk-harness-dummy',
        timeoutMs: 5000,
        temperature: 0.1,
        topP: 0.9,
        maxOutputTokens: 256,
        capabilities: { streaming: false, toolCalling: true, structuredOutput: true },
      });
      providers.setActiveProvider(cfg.id);

      const reply1 = await agent.handleUserMessage('Check inventory, grab your sword, and wave', 'dashboard', 'Steve');
      await waitFor(300);
      const types1 = adapter.actions.map((a) => a.type);

      results.push({
        name: 'OpenAI tool_choice & clean tools prompt',
        pass: mock.stats.sawToolChoice && mock.stats.sawCleanToolsPrompt,
        detail: `tool_choice=auto:${mock.stats.sawToolChoice}, cleanPrompt:${mock.stats.sawCleanToolsPrompt}`,
      });
      results.push({
        name: 'Closed-loop query tool feedback',
        pass: mock.stats.sawToolResult && types1.includes('equipSlot') && types1.includes('swingArm'),
        detail: `sawToolResult:${mock.stats.sawToolResult}, actions=[${types1.join(',')}], reply="${reply1.content}"`,
      });

      const before2 = adapter.actions.length;
      const reply2 = await agent.handleUserMessage('Jump!', 'dashboard', 'Steve');
      await waitFor(500);
      const types2 = adapter.actions.slice(before2).map((a) => a.type);
      results.push({
        name: 'Empty-content tool_call (jump)',
        pass: types2.includes('move') && !reply2.content.includes("didn't get a clear response"),
        detail: `actions=[${types2.join(',')}], reply="${reply2.content}"`,
      });

      results.push(checkPacketSerialization());
    } finally {
      agent.shutdown();
      db.close();
      await new Promise((r) => mock.server.close(() => r()));
      rmSync(dir, { recursive: true, force: true });
    }
  }

  if (args.json) {
    console.log(JSON.stringify(results, null, 2));
  } else {
    console.log('\n=== BLOCKMATE Harness Scorecard ===');
    for (const r of results) {
      console.log(`${r.pass ? 'PASS' : 'FAIL'}  ${r.name}  —  ${r.detail}`);
    }
    const passed = results.filter((r) => r.pass).length;
    console.log(`\nSummary: ${passed}/${results.length} checks passed.\n`);
  }

  process.exit(results.every((r) => r.pass) ? 0 : 1);
}

main().catch((err) => {
  console.error('Harness error:', err instanceof Error ? err.message : String(err));
  process.exit(1);
});
