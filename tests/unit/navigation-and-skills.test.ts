import { describe, it, expect } from 'vitest';
import { BedrockPathfinder } from '../../packages/navigation/src/index.js';
import { PerceptionStore } from '../../packages/perception/src/index.js';
import { createDefaultSkillRegistry } from '../../packages/skills/src/index.js';
import { BlockmateDatabase } from '../../packages/storage/src/index.js';
import { MemoryStore } from '../../packages/memory/src/index.js';
import type { MinecraftAdapter } from '../../packages/minecraft/src/index.js';

function createStubAdapter(connected = true): MinecraftAdapter {
  let pos = { x: 0, y: 64, z: 0 };
  let yaw = 0;
  let pitch = 0;
  return {
    transport: 'raknet',
    capabilities: {
      chat: true,
      movement: true,
      look: true,
      jump: true,
      sneak: true,
      sprint: true,
      attackEntity: true,
      swingArm: true,
      placeBlock: true,
      breakBlock: true,
      interactBlock: true,
      equipSlot: true,
      dropItem: false,
      crafting: false,
      containerAccess: false,
      chunkBlockDecoding: false,
    },
    on: () => () => undefined,
    getStatus: () => ({
      state: connected ? 'CONNECTED' : 'DISCONNECTED',
      target: null,
      transport: 'raknet',
      connectedSince: connected ? Date.now() : null,
      reconnectAttempt: 0,
      latencyMs: null,
      error: null,
      spawnConfirmed: connected,
      protocolVersion: '1.26.70',
      movementAuthority: 'server',
    }),
    getWorldSnapshot: () => ({
      connected,
      dimension: 'overworld',
      timeOfDay: 0,
      isNight: false,
      gameMode: 'survival',
      position: { ...pos },
      yaw,
      pitch,
      onGround: true,
      health: 20,
      maxHealth: 20,
      hunger: 20,
      maxHunger: 20,
      oxygen: 300,
      selectedSlot: 0,
      inventory: [],
      nearbyPlayers: [],
      nearbyEntities: [],
      trackedBlockCount: 0,
      updatedAt: Date.now(),
    }),
    connect: async () => undefined,
    disconnect: async () => undefined,
    sendChat: async () => undefined,
    setMovement: (input) => {
      if (input.forward) pos = { ...pos, z: pos.z + 0.5 };
    },
    setPosition: (p, y, pt) => {
      pos = { ...p };
      yaw = y;
      pitch = pt;
    },
    lookAt: () => undefined,
    stopMovement: () => undefined,
    swingArm: async () => undefined,
    attackEntity: async () => true,
    breakBlock: async () => true,
    placeBlock: async () => true,
    interactBlock: async () => true,
    selectHotbarSlot: async () => true,
  };
}

describe('3D Pathfinder & Skill Registry', () => {
  it('routes around solid walls and avoids lava hazards', () => {
    const perception = new PerceptionStore();
    const pf = new BedrockPathfinder();

    // Solid ground y=63 with air space at y=64..66
    for (let x = -4; x <= 4; x++) {
      for (let z = -1; z <= 6; z++) {
        perception.recordBlock({ x, y: 63, z }, 'minecraft:stone');
        perception.recordBlock({ x, y: 64, z }, 'minecraft:air');
        perception.recordBlock({ x, y: 65, z }, 'minecraft:air');
        perception.recordBlock({ x, y: 66, z }, 'minecraft:air');
      }
    }
    // Wall blocking direct path at z=2 from x=-1 to x=1
    for (const x of [-1, 0, 1]) {
      perception.recordBlock({ x, y: 64, z: 2 }, 'minecraft:cobblestone');
      perception.recordBlock({ x, y: 65, z: 2 }, 'minecraft:cobblestone');
    }
    // Lava hazard on left flank
    perception.recordBlock({ x: -2, y: 63, z: 2 }, 'minecraft:lava');

    const res = pf.findPath({ x: 0, y: 64, z: 0 }, { x: 0, y: 64, z: 4 }, perception, {
      goalRadius: 0.8,
      allowUnknownAsWalkable: false,
    });

    expect(res.found).toBe(true);
    expect(res.path.length).toBeGreaterThan(4);
    // Must not step onto lava at x=-2, z=2 or through wall at (-1..1, z=2)
    for (const step of res.path) {
      const bx = Math.floor(step.x);
      const bz = Math.floor(step.z);
      if (bz === 2) {
        expect(bx).toBeGreaterThanOrEqual(2);
      }
    }
  });

  it('rejects unsupported skills and hides them from the AI list', async () => {
    const reg = createDefaultSkillRegistry();
    const aiList = reg.list(true);
    expect(aiList.some((s) => s.id === 'craft_item')).toBe(false);
    expect(aiList.some((s) => s.id === 'follow_player')).toBe(true);

    const db = new BlockmateDatabase({ path: ':memory:' });
    const res = await reg.execute(
      'craft_item',
      { item: 'wooden_pickaxe', count: 1 },
      {
        adapter: createStubAdapter(true),
        perception: new PerceptionStore(),
        memory: new MemoryStore(db),
        pathfinder: new BedrockPathfinder(),
        signal: new AbortController().signal,
      },
    );
    expect(res.success).toBe(false);
    expect(res.error?.code).toBe('SKILL_UNSUPPORTED');
    db.close();
  });

  it('validates parameters, preconditions, and executes implemented skills honestly', async () => {
    const reg = createDefaultSkillRegistry();
    const db = new BlockmateDatabase({ path: ':memory:' });

    // Precondition failure when disconnected
    const discRes = await reg.execute(
      'jump',
      {},
      {
        adapter: createStubAdapter(false),
        perception: new PerceptionStore(),
        memory: new MemoryStore(db),
        pathfinder: new BedrockPathfinder(),
        signal: new AbortController().signal,
      },
    );
    expect(discRes.success).toBe(false);
    expect(discRes.error?.code).toBe('SKILL_PRECONDITION_FAILED');

    // Parameter validation failure
    const badRes = await reg.execute(
      'equip_slot',
      { slot: 99 },
      {
        adapter: createStubAdapter(true),
        perception: new PerceptionStore(),
        memory: new MemoryStore(db),
        pathfinder: new BedrockPathfinder(),
        signal: new AbortController().signal,
      },
    );
    expect(badRes.success).toBe(false);
    expect(badRes.error?.code).toBe('SKILL_VALIDATION_FAILED');

    // Real execution with verified result
    const okRes = await reg.execute(
      'move_forward',
      { durationMs: 150, sprint: false },
      {
        adapter: createStubAdapter(true),
        perception: new PerceptionStore(),
        memory: new MemoryStore(db),
        pathfinder: new BedrockPathfinder(),
        signal: new AbortController().signal,
      },
    );
    expect(okRes.success).toBe(true);
    expect(okRes.verified).toBe(true);
    db.close();
  });
});
