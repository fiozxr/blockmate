import { z } from 'zod';
import type {
  SkillCategory,
  SkillMetadata,
  SkillResult,
  SupportStatus,
  Vec3,
} from '@blockmate/shared-types';
import {
  distanceVec3,
  isBuildingBlockItemName,
  isFoodItemName,
  isToolItemName,
  isWeaponItemName,
  type MinecraftAdapter,
} from '@blockmate/minecraft';
import type { PerceptionStore } from '@blockmate/perception';
import { BedrockPathfinder, followPath } from '@blockmate/navigation';
import type { MemoryStore } from '@blockmate/memory';
import type { SubsystemLogger } from '@blockmate/logging';

export interface SkillExecutionContext {
  adapter: MinecraftAdapter;
  perception: PerceptionStore;
  memory: MemoryStore;
  pathfinder: BedrockPathfinder;
  signal: AbortSignal;
  logger?: SubsystemLogger;
  onProgress?: (progress: number, message: string) => void;
}

export interface SkillDefinition<TParams = Record<string, unknown>> {
  id: string;
  name: string;
  description: string;
  category: SkillCategory;
  supportStatus: SupportStatus;
  limitations?: string;
  timeoutMs: number;
  schema: z.ZodType<TParams>;
  jsonSchema: Record<string, unknown>;
  precondition?: (ctx: SkillExecutionContext, params: TParams) => string | null;
  execute: (ctx: SkillExecutionContext, params: TParams) => Promise<{
    success: boolean;
    message: string;
    data?: unknown;
    verified: boolean;
  }>;
}

export class SkillRegistry {
  private readonly skills = new Map<string, SkillDefinition<never>>();

  register<TParams>(skill: SkillDefinition<TParams>): void {
    this.skills.set(skill.id, skill as unknown as SkillDefinition<never>);
  }

  get(id: string): SkillDefinition<never> | null {
    return this.skills.get(id) ?? null;
  }

  list(onlyAvailableForAI = false): SkillMetadata[] {
    const out: SkillMetadata[] = [];
    for (const s of this.skills.values()) {
      if (onlyAvailableForAI && s.supportStatus === 'unsupported') continue;
      out.push({
        id: s.id,
        name: s.name,
        description: s.description,
        category: s.category,
        supportStatus: s.supportStatus,
        limitations: s.limitations,
        timeoutMs: s.timeoutMs,
        parametersSchema: s.jsonSchema,
      });
    }
    return out;
  }

  async execute(
    id: string,
    rawParams: Record<string, unknown>,
    ctx: SkillExecutionContext,
  ): Promise<SkillResult> {
    const start = Date.now();
    const skill = this.skills.get(id);
    if (!skill) {
      return {
        skillId: id,
        success: false,
        message: `Unknown skill: ${id}`,
        verified: false,
        durationMs: Date.now() - start,
        error: {
          code: 'SKILL_NOT_FOUND',
          message: `Skill "${id}" is not registered`,
          recoverable: false,
          timestamp: Date.now(),
        },
      };
    }

    if (skill.supportStatus === 'unsupported') {
      return {
        skillId: id,
        success: false,
        message: skill.limitations ?? `Skill "${id}" is not supported on the current adapter.`,
        verified: false,
        durationMs: Date.now() - start,
        error: {
          code: 'SKILL_UNSUPPORTED',
          message: skill.limitations ?? 'Unsupported skill',
          recoverable: false,
          timestamp: Date.now(),
        },
      };
    }

    // Clean common LLM parameter quirks: drop null/undefined values and coerce numeric strings
    const sanitized: Record<string, unknown> = {};
    const props = (skill.jsonSchema?.['properties'] ?? {}) as Record<string, { type?: string }>;
    for (const [k, v] of Object.entries(rawParams ?? {})) {
      if (v === null || v === undefined) continue;
      const expected = props[k]?.type;
      if ((expected === 'number' || expected === 'integer') && typeof v === 'string' && v.trim() !== '') {
        const num = Number(v);
        sanitized[k] = Number.isFinite(num) ? (expected === 'integer' ? Math.round(num) : num) : v;
      } else if (expected === 'boolean' && typeof v === 'string') {
        sanitized[k] = v.toLowerCase() === 'true';
      } else {
        sanitized[k] = v;
      }
    }

    const parsed = skill.schema.safeParse(sanitized);
    if (!parsed.success) {
      return {
        skillId: id,
        success: false,
        message: `Invalid parameters for ${id}: ${parsed.error.issues.map((i) => i.message).join('; ')}`,
        verified: false,
        durationMs: Date.now() - start,
        error: {
          code: 'SKILL_VALIDATION_FAILED',
          message: parsed.error.message,
          recoverable: false,
          timestamp: Date.now(),
        },
      };
    }

    const preError = skill.precondition?.(ctx, parsed.data as never);
    if (preError) {
      return {
        skillId: id,
        success: false,
        message: preError,
        verified: false,
        durationMs: Date.now() - start,
        error: {
          code: 'SKILL_PRECONDITION_FAILED',
          message: preError,
          recoverable: true,
          timestamp: Date.now(),
        },
      };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error('Skill timeout')), skill.timeoutMs);
    const onParentAbort = () => controller.abort(ctx.signal.reason);
    ctx.signal.addEventListener('abort', onParentAbort, { once: true });

    try {
      const outcome = await skill.execute(
        { ...ctx, signal: controller.signal },
        parsed.data as never,
      );
      return {
        skillId: id,
        success: outcome.success,
        message: outcome.message,
        data: outcome.data,
        verified: outcome.verified,
        durationMs: Date.now() - start,
      };
    } catch (err) {
      ctx.adapter.stopMovement();
      const cancelled = ctx.signal.aborted;
      const timedOut = !cancelled && controller.signal.aborted;
      return {
        skillId: id,
        success: false,
        message: cancelled
          ? `Skill ${id} cancelled`
          : timedOut
            ? `Skill ${id} timed out after ${skill.timeoutMs}ms`
            : `Skill ${id} failed: ${err instanceof Error ? err.message : String(err)}`,
        verified: false,
        durationMs: Date.now() - start,
        error: {
          code: cancelled ? 'SKILL_CANCELLED' : timedOut ? 'SKILL_TIMEOUT' : 'SKILL_EXECUTION_FAILED',
          message: err instanceof Error ? err.message : String(err),
          recoverable: !cancelled,
          timestamp: Date.now(),
        },
      };
    } finally {
      clearTimeout(timer);
      ctx.signal.removeEventListener('abort', onParentAbort);
    }
  }
}

function mustBeConnected(ctx: SkillExecutionContext): string | null {
  return ctx.adapter.getStatus().state === 'CONNECTED'
    ? null
    : 'Bot is not connected to a Minecraft world.';
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(new Error('aborted'));
    const t = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(t);
      reject(new Error('aborted'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Registers BLOCKMATE's genuine, verified skill set.
 * Unimplemented/unsupported skills are explicitly marked `unsupported` and
 * NEVER exposed to the AI planner as fake callable actions.
 */
export function createDefaultSkillRegistry(): SkillRegistry {
  const reg = new SkillRegistry();

  // --- Movement ---

  reg.register({
    id: 'stop_moving',
    name: 'Stop Moving',
    description: 'Immediately stops all movement inputs.',
    category: 'movement',
    supportStatus: 'implemented',
    timeoutMs: 2000,
    schema: z.object({}),
    jsonSchema: { type: 'object', properties: {} },
    precondition: mustBeConnected,
    async execute(ctx) {
      ctx.adapter.stopMovement();
      return { success: true, message: 'Stopped moving.', verified: true };
    },
  });

  reg.register({
    id: 'move_forward',
    name: 'Move Forward',
    description: 'Moves forward for a specified duration in milliseconds.',
    category: 'movement',
    supportStatus: 'implemented',
    timeoutMs: 12000,
    schema: z.object({
      durationMs: z.number().int().min(100).max(10000).default(1000),
      sprint: z.boolean().default(false),
    }),
    jsonSchema: {
      type: 'object',
      properties: { durationMs: { type: 'integer' }, sprint: { type: 'boolean' } },
    },
    precondition: mustBeConnected,
    async execute(ctx, p) {
      const before = ctx.adapter.getWorldSnapshot().position;
      ctx.adapter.setMovement({ forward: true, sprint: p.sprint });
      await sleep(p.durationMs ?? 1000, ctx.signal);
      ctx.adapter.stopMovement();
      const after = ctx.adapter.getWorldSnapshot().position;
      const moved = distanceVec3(before, after);
      return {
        success: true,
        message: `Moved forward ${moved.toFixed(1)} blocks.`,
        data: { before, after, distance: moved },
        verified: true,
      };
    },
  });

  reg.register({
    id: 'jump',
    name: 'Jump',
    description: 'Performs a short jump.',
    category: 'movement',
    supportStatus: 'implemented',
    timeoutMs: 3000,
    schema: z.object({}),
    jsonSchema: { type: 'object', properties: {} },
    precondition: mustBeConnected,
    async execute(ctx) {
      ctx.adapter.setMovement({ jump: true });
      await sleep(350, ctx.signal);
      ctx.adapter.setMovement({ jump: false });
      return { success: true, message: 'Jumped.', verified: true };
    },
  });

  reg.register({
    id: 'crouch',
    name: 'Crouch / Sneak',
    description: 'Toggles sneaking state for safety or stealth.',
    category: 'movement',
    supportStatus: 'implemented',
    timeoutMs: 3000,
    schema: z.object({ enabled: z.boolean().default(true) }),
    jsonSchema: { type: 'object', properties: { enabled: { type: 'boolean' } } },
    precondition: mustBeConnected,
    async execute(ctx, p) {
      ctx.adapter.setMovement({ sneak: p.enabled });
      return {
        success: true,
        message: p.enabled ? 'Started crouching.' : 'Stopped crouching.',
        verified: true,
      };
    },
  });

  reg.register({
    id: 'look_at',
    name: 'Look At',
    description: 'Turns the bot head to face coordinates or a player name.',
    category: 'movement',
    supportStatus: 'implemented',
    timeoutMs: 3000,
    schema: z.object({
      playerName: z.string().optional(),
      position: z.object({ x: z.number(), y: z.number(), z: z.number() }).optional(),
    }),
    jsonSchema: {
      type: 'object',
      properties: {
        playerName: { type: 'string' },
        position: { type: 'object', properties: { x: { type: 'number' }, y: { type: 'number' }, z: { type: 'number' } } },
      },
    },
    precondition: mustBeConnected,
    async execute(ctx, p) {
      let target: Vec3 | undefined = p.position;
      if (!target && p.playerName) {
        const pl = ctx.perception.findPlayerByName(p.playerName);
        if (!pl) return { success: false, message: `Cannot see player "${p.playerName}".`, verified: true };
        target = { x: pl.position.x, y: pl.position.y + 1.6, z: pl.position.z };
      }
      if (!target) return { success: false, message: 'No target coordinates or player provided.', verified: false };
      ctx.adapter.lookAt(target);
      return { success: true, message: `Looking at (${target.x.toFixed(1)}, ${target.y.toFixed(1)}, ${target.z.toFixed(1)}).`, verified: true };
    },
  });

  reg.register({
    id: 'navigate_to',
    name: 'Navigate To',
    description: 'Pathfinds and walks to target XYZ coordinates or a remembered location label.',
    category: 'movement',
    supportStatus: 'experimental',
    limitations: 'Uses observed update_block packets for obstacles; full subchunk decoding not yet enabled.',
    timeoutMs: 45000,
    schema: z.object({
      x: z.number().optional(),
      y: z.number().optional(),
      z: z.number().optional(),
      locationName: z.string().optional(),
      radius: z.number().min(0.5).max(8).default(2),
    }),
    jsonSchema: {
      type: 'object',
      properties: {
        x: { type: 'number' },
        y: { type: 'number' },
        z: { type: 'number' },
        locationName: { type: 'string' },
        radius: { type: 'number' },
      },
    },
    precondition: mustBeConnected,
    async execute(ctx, p) {
      let goal: Vec3 | null = null;
      if (p.x !== undefined && p.y !== undefined && p.z !== undefined) {
        goal = { x: p.x, y: p.y, z: p.z };
      } else if (p.locationName) {
        const mem = ctx.memory.findLocation(p.locationName);
        if (!mem?.location) {
          return {
            success: false,
            message: `I don't remember a location called "${p.locationName}".`,
            verified: true,
          };
        }
        goal = mem.location;
      }
      if (!goal) {
        return { success: false, message: 'Provide either x,y,z or a remembered locationName.', verified: false };
      }

      const start = ctx.adapter.getWorldSnapshot().position;
      const radius = p.radius ?? 2;
      const result = ctx.pathfinder.findPath(start, goal, ctx.perception, {
        goalRadius: radius,
        allowUnknownAsWalkable: true,
      });

      if (result.path.length === 0) {
        return { success: false, message: 'Could not compute a path to the destination.', verified: true };
      }

      const walk = await followPath(ctx.adapter, result.path.slice(1), {
        signal: ctx.signal,
        arrivalRadius: Math.max(1, radius),
        sprint: distanceVec3(start, goal) > 8,
      });

      const finalPos = ctx.adapter.getWorldSnapshot().position;
      const remaining = distanceVec3(finalPos, goal);
      const ok = walk.reached && remaining <= radius + 1.5;

      return {
        success: ok,
        message: ok
          ? `Arrived near (${goal.x.toFixed(0)}, ${goal.y.toFixed(0)}, ${goal.z.toFixed(0)}).`
          : `Navigation stopped (${walk.reason}), ${remaining.toFixed(1)}m remaining.`,
        data: { goal, finalPos, remaining, reason: walk.reason },
        verified: true,
      };
    },
  });

  reg.register({
    id: 'follow_player',
    name: 'Follow Player',
    description: 'Continuously follows a player while maintaining a safe distance.',
    category: 'movement',
    supportStatus: 'experimental',
    limitations: 'Uses direct steering + obstacle avoidance over tracked blocks; full terrain decoding planned.',
    timeoutMs: 300000,
    schema: z.object({
      playerName: z.string().optional(),
      distance: z.number().min(1.5).max(12).default(3),
    }),
    jsonSchema: {
      type: 'object',
      properties: { playerName: { type: 'string' }, distance: { type: 'number' } },
    },
    precondition: mustBeConnected,
    async execute(ctx, p) {
      let lastLog = 0;
      while (!ctx.signal.aborted) {
        const target = ctx.perception.findPlayerByName(p.playerName);
        if (!target) {
          ctx.adapter.stopMovement();
          return {
            success: false,
            message: p.playerName
              ? `Lost sight of player "${p.playerName}".`
              : 'No nearby players found to follow.',
            verified: true,
          };
        }

        const snap = ctx.adapter.getWorldSnapshot();
        const dist = distanceVec3(snap.position, target.position);
        ctx.adapter.lookAt({ x: target.position.x, y: target.position.y + 1.6, z: target.position.z });

        if (dist > (p.distance ?? 3)) {
          const jump = target.position.y - snap.position.y > 0.6;
          ctx.adapter.setMovement({ forward: true, sprint: dist > 7, jump });
        } else {
          ctx.adapter.setMovement({ forward: false, sprint: false, jump: false });
        }

        if (Date.now() - lastLog > 3000) {
          lastLog = Date.now();
          ctx.onProgress?.(0.5, `Following ${target.username} (${dist.toFixed(1)}m away)`);
        }

        await sleep(200, ctx.signal);
      }

      ctx.adapter.stopMovement();
      return { success: true, message: 'Stopped following.', verified: true };
    },
  });

  // --- Perception ---

  reg.register({
    id: 'inspect_surroundings',
    name: 'Inspect Surroundings',
    description: 'Summarizes nearby players, mobs, time of day, and position.',
    category: 'perception',
    supportStatus: 'implemented',
    timeoutMs: 3000,
    schema: z.object({}),
    jsonSchema: { type: 'object', properties: {} },
    precondition: mustBeConnected,
    async execute(ctx) {
      const snap = ctx.perception.getSnapshot();
      return {
        success: true,
        message: ctx.perception.summarizeForLLM(),
        data: snap,
        verified: true,
      };
    },
  });

  reg.register({
    id: 'inspect_inventory',
    name: 'Inspect Inventory',
    description: 'Reads the bot inventory items and selected hotbar slot.',
    category: 'perception',
    supportStatus: 'implemented',
    timeoutMs: 3000,
    schema: z.object({}),
    jsonSchema: { type: 'object', properties: {} },
    precondition: mustBeConnected,
    async execute(ctx) {
      const snap = ctx.perception.getSnapshot();
      const summary =
        snap.inventory.length === 0
          ? 'Inventory is empty.'
          : snap.inventory.map((i) => `${i.name} x${i.count} (slot ${i.slot})`).join(', ');
      return { success: true, message: summary, data: snap.inventory, verified: true };
    },
  });

  reg.register({
    id: 'inspect_health',
    name: 'Inspect Health & Hunger',
    description: 'Reports current bot health, hunger, and oxygen levels.',
    category: 'perception',
    supportStatus: 'implemented',
    timeoutMs: 2000,
    schema: z.object({}),
    jsonSchema: { type: 'object', properties: {} },
    precondition: mustBeConnected,
    async execute(ctx) {
      const s = ctx.perception.getSnapshot();
      return {
        success: true,
        message: `Health: ${s.health}/${s.maxHealth}, Hunger: ${s.hunger}/${s.maxHunger}, Oxygen: ${s.oxygen}`,
        data: { health: s.health, maxHealth: s.maxHealth, hunger: s.hunger, maxHunger: s.maxHunger, oxygen: s.oxygen },
        verified: true,
      };
    },
  });

  // --- Combat & Survival ---

  reg.register({
    id: 'attack_entity',
    name: 'Attack Entity',
    description: 'Attacks a specified entity or the nearest hostile mob within reach.',
    category: 'combat',
    supportStatus: 'experimental',
    limitations: 'Sends real inventory_transaction attack packets; hit verification depends on server response.',
    timeoutMs: 15000,
    schema: z.object({
      runtimeId: z.string().optional(),
      nearestHostile: z.boolean().default(true),
    }),
    jsonSchema: {
      type: 'object',
      properties: { runtimeId: { type: 'string' }, nearestHostile: { type: 'boolean' } },
    },
    precondition: mustBeConnected,
    async execute(ctx, p) {
      let targetId = p.runtimeId;
      if (!targetId && p.nearestHostile) {
        const hostile = ctx.perception.getNearbyEntities(8, true)[0];
        targetId = hostile?.runtimeId;
      }
      if (!targetId) {
        return { success: false, message: 'No hostile entity within 8 blocks.', verified: true };
      }
      const ok = await ctx.adapter.attackEntity(targetId);
      return {
        success: ok,
        message: ok ? `Sent attack to entity ${targetId}.` : `Failed to attack entity ${targetId}.`,
        verified: ok,
      };
    },
  });

  reg.register({
    id: 'escape_danger',
    name: 'Escape Danger',
    description: 'Sprints away from the closest hostile mob to a safer distance.',
    category: 'survival',
    supportStatus: 'implemented',
    timeoutMs: 8000,
    schema: z.object({ durationMs: z.number().int().min(500).max(6000).default(2500) }),
    jsonSchema: { type: 'object', properties: { durationMs: { type: 'integer' } } },
    precondition: mustBeConnected,
    async execute(ctx, p) {
      const hostile = ctx.perception.getNearbyEntities(16, true)[0];
      const snap = ctx.adapter.getWorldSnapshot();
      if (hostile) {
        const dx = snap.position.x - hostile.position.x;
        const dz = snap.position.z - hostile.position.z;
        ctx.adapter.lookAt({ x: snap.position.x + dx * 4, y: snap.position.y + 1.5, z: snap.position.z + dz * 4 });
      }
      ctx.adapter.setMovement({ forward: true, sprint: true, jump: true });
      await sleep(p.durationMs ?? 2500, ctx.signal);
      ctx.adapter.stopMovement();
      return { success: true, message: 'Retreated from nearby danger.', verified: true };
    },
  });

  // --- Gathering & Building ---

  reg.register({
    id: 'mine_block',
    name: 'Mine Block',
    description: 'Attempts to break a block at specific coordinates.',
    category: 'gathering',
    supportStatus: 'experimental',
    limitations: 'Requires target coordinates; automated resource scanning awaits full chunk block decoding.',
    timeoutMs: 10000,
    schema: z.object({
      x: z.number(),
      y: z.number(),
      z: z.number(),
      face: z.number().int().min(0).max(5).default(1),
    }),
    jsonSchema: {
      type: 'object',
      properties: { x: { type: 'number' }, y: { type: 'number' }, z: { type: 'number' }, face: { type: 'integer' } },
      required: ['x', 'y', 'z'],
    },
    precondition: mustBeConnected,
    async execute(ctx, p) {
      const ok = await ctx.adapter.breakBlock({ x: p.x, y: p.y, z: p.z }, p.face);
      return {
        success: ok,
        message: ok ? `Sent break action for (${Math.floor(p.x)}, ${Math.floor(p.y)}, ${Math.floor(p.z)}).` : 'Failed to send break action.',
        verified: ok,
      };
    },
  });

  reg.register({
    id: 'place_block',
    name: 'Place Block',
    description: 'Attempts to place the held block against target coordinates.',
    category: 'building',
    supportStatus: 'experimental',
    limitations: 'Places held hotbar item; block-name palette selection requires full item registry mapping.',
    timeoutMs: 6000,
    schema: z.object({
      x: z.number(),
      y: z.number(),
      z: z.number(),
      face: z.number().int().min(0).max(5).default(1),
      slot: z.number().int().min(0).max(8).optional(),
    }),
    jsonSchema: {
      type: 'object',
      properties: {
        x: { type: 'number' },
        y: { type: 'number' },
        z: { type: 'number' },
        face: { type: 'integer' },
        slot: { type: 'integer' },
      },
      required: ['x', 'y', 'z'],
    },
    precondition: mustBeConnected,
    async execute(ctx, p) {
      if (p.slot !== undefined) {
        await ctx.adapter.selectHotbarSlot(p.slot);
      }
      const ok = await ctx.adapter.placeBlock({ x: p.x, y: p.y, z: p.z }, p.face);
      return {
        success: ok,
        message: ok ? `Sent place action at (${Math.floor(p.x)}, ${Math.floor(p.y)}, ${Math.floor(p.z)}).` : 'Failed to place block.',
        verified: ok,
      };
    },
  });

  reg.register({
    id: 'equip_slot',
    name: 'Equip Hotbar Slot',
    description: 'Selects hotbar slot 0-8.',
    category: 'crafting',
    supportStatus: 'implemented',
    timeoutMs: 3000,
    schema: z.object({ slot: z.number().int().min(0).max(8) }),
    jsonSchema: { type: 'object', properties: { slot: { type: 'integer', minimum: 0, maximum: 8 } }, required: ['slot'] },
    precondition: mustBeConnected,
    async execute(ctx, p) {
      const ok = await ctx.adapter.selectHotbarSlot(p.slot);
      return { success: ok, message: ok ? `Selected hotbar slot ${p.slot}.` : 'Failed to select slot.', verified: ok };
    },
  });

  reg.register({
    id: 'remember_location',
    name: 'Remember Location',
    description: 'Saves the bot current XYZ position in persistent SQLite memory under a label (e.g. home, base, mine, village).',
    category: 'perception',
    supportStatus: 'implemented',
    timeoutMs: 3000,
    schema: z.object({
      label: z.string().min(1).max(48),
      note: z.string().max(200).optional(),
    }),
    jsonSchema: {
      type: 'object',
      properties: { label: { type: 'string' }, note: { type: 'string' } },
      required: ['label'],
    },
    async execute(ctx, p) {
      const snap = ctx.perception.getSnapshot();
      const label = p.label.trim();
      ctx.memory.upsert({
        category: 'world',
        key: label.toLowerCase().replace(/\s+/g, '_'),
        title: label,
        content: p.note?.trim() || `Saved location "${label}" in ${snap.dimension}`,
        location: snap.position,
        dimension: snap.dimension,
        tags: ['location', label.toLowerCase()],
        importance: 9,
      });
      return {
        success: true,
        message: `Remembered "${label}" at (${snap.position.x.toFixed(0)}, ${snap.position.y.toFixed(0)}, ${snap.position.z.toFixed(0)}).`,
        data: { label, position: snap.position, dimension: snap.dimension },
        verified: true,
      };
    },
  });

  reg.register({
    id: 'interact_with_block',
    name: 'Interact With Block',
    description: 'Right-clicks / uses a block such as a door, lever, or button.',
    category: 'interaction',
    supportStatus: 'experimental',
    timeoutMs: 5000,
    schema: z.object({
      x: z.number(),
      y: z.number(),
      z: z.number(),
      face: z.number().int().min(0).max(5).default(1),
    }),
    jsonSchema: {
      type: 'object',
      properties: { x: { type: 'number' }, y: { type: 'number' }, z: { type: 'number' }, face: { type: 'integer' } },
      required: ['x', 'y', 'z'],
    },
    precondition: mustBeConnected,
    async execute(ctx, p) {
      const ok = await ctx.adapter.interactBlock({ x: p.x, y: p.y, z: p.z }, p.face);
      return { success: ok, message: ok ? 'Interacted with block.' : 'Failed to interact with block.', verified: ok };
    },
  });

  // --- Expanded Player Gameplay Skills ---

  reg.register({
    id: 'move_backward',
    name: 'Move Backward',
    description: 'Steps backward for a duration in milliseconds.',
    category: 'movement',
    supportStatus: 'implemented',
    timeoutMs: 8000,
    schema: z.object({ durationMs: z.number().int().min(100).max(6000).default(800) }),
    jsonSchema: { type: 'object', properties: { durationMs: { type: 'integer' } } },
    precondition: mustBeConnected,
    async execute(ctx, p) {
      ctx.adapter.setMovement({ backward: true });
      await sleep(p.durationMs ?? 800, ctx.signal);
      ctx.adapter.stopMovement();
      return { success: true, message: 'Moved backward.', verified: true };
    },
  });

  reg.register({
    id: 'wander_explore',
    name: 'Explore Nearby Area',
    description: 'Walks safely around nearby terrain within a radius to scout surroundings.',
    category: 'movement',
    supportStatus: 'experimental',
    timeoutMs: 25000,
    schema: z.object({ radius: z.number().min(4).max(32).default(12) }),
    jsonSchema: { type: 'object', properties: { radius: { type: 'number' } } },
    precondition: mustBeConnected,
    async execute(ctx, p) {
      const origin = ctx.adapter.getWorldSnapshot().position;
      const angle = Math.random() * Math.PI * 2;
      const dist = Math.max(4, Math.random() * (p.radius ?? 12));
      const goal = {
        x: origin.x + Math.cos(angle) * dist,
        y: origin.y,
        z: origin.z + Math.sin(angle) * dist,
      };
      const pathRes = ctx.pathfinder.findPath(origin, goal, ctx.perception, {
        goalRadius: 2,
        allowUnknownAsWalkable: true,
      });
      const walk = await followPath(ctx.adapter, pathRes.path.slice(1), {
        signal: ctx.signal,
        arrivalRadius: 2,
        sprint: false,
      });
      const end = ctx.adapter.getWorldSnapshot().position;
      return {
        success: true,
        message: `Scouted toward (${goal.x.toFixed(0)}, ${goal.z.toFixed(0)}); now at (${end.x.toFixed(0)}, ${end.y.toFixed(0)}, ${end.z.toFixed(0)}) (${walk.reason}).`,
        data: { end, reason: walk.reason },
        verified: true,
      };
    },
  });

  reg.register({
    id: 'return_home',
    name: 'Return Home',
    description: 'Navigates back to the saved "home" or "base" location in persistent memory.',
    category: 'survival',
    supportStatus: 'experimental',
    timeoutMs: 60000,
    schema: z.object({}),
    jsonSchema: { type: 'object', properties: {} },
    precondition: mustBeConnected,
    async execute(ctx) {
      const mem = ctx.memory.findLocation('home') ?? ctx.memory.findLocation('base');
      if (!mem?.location) {
        return { success: false, message: 'No home or base location saved yet.', verified: true };
      }
      const start = ctx.adapter.getWorldSnapshot().position;
      const pathRes = ctx.pathfinder.findPath(start, mem.location, ctx.perception, {
        goalRadius: 2,
        allowUnknownAsWalkable: true,
      });
      const walk = await followPath(ctx.adapter, pathRes.path.slice(1), {
        signal: ctx.signal,
        arrivalRadius: 2,
        sprint: distanceVec3(start, mem.location) > 10,
      });
      return {
        success: walk.reached,
        message: walk.reached
          ? `Returned to ${mem.title}!`
          : `Stopped heading to ${mem.title} (${walk.reason}).`,
        verified: true,
      };
    },
  });

  reg.register({
    id: 'find_block',
    name: 'Find Block',
    description: 'Searches observed local block updates for a block name (e.g. log, stone, ore, chest, crafting_table).',
    category: 'perception',
    supportStatus: 'implemented',
    timeoutMs: 3000,
    schema: z.object({
      name: z.string().min(1).max(64),
      maxDistance: z.number().min(4).max(64).default(32),
    }),
    jsonSchema: {
      type: 'object',
      properties: { name: { type: 'string' }, maxDistance: { type: 'number' } },
      required: ['name'],
    },
    precondition: mustBeConnected,
    async execute(ctx, p) {
      const matches = ctx.perception.findBlocks(p.name, p.maxDistance ?? 32).slice(0, 5);
      if (matches.length === 0) {
        return {
          success: false,
          message: `No observed "${p.name}" blocks in cache within ${p.maxDistance ?? 32}m (full subchunk decoding is not yet enabled).`,
          verified: true,
        };
      }
      const summary = matches.map((b) => `${b.name} @ (${b.x},${b.y},${b.z})`).join('; ');
      return { success: true, message: `Found: ${summary}`, data: matches, verified: true };
    },
  });

  reg.register({
    id: 'find_entity',
    name: 'Find Entity / Mob / Item',
    description: 'Finds nearby mobs, animals, hostiles, or dropped items.',
    category: 'perception',
    supportStatus: 'implemented',
    timeoutMs: 3000,
    schema: z.object({
      typeContains: z.string().optional(),
      onlyHostile: z.boolean().default(false),
      maxDistance: z.number().min(4).max(64).default(32),
    }),
    jsonSchema: {
      type: 'object',
      properties: {
        typeContains: { type: 'string' },
        onlyHostile: { type: 'boolean' },
        maxDistance: { type: 'number' },
      },
    },
    precondition: mustBeConnected,
    async execute(ctx, p) {
      const list = ctx.perception
        .getNearbyEntities(p.maxDistance ?? 32, p.onlyHostile)
        .filter((e) => !p.typeContains || e.type.toLowerCase().includes(p.typeContains.toLowerCase()))
        .slice(0, 6);
      if (list.length === 0) {
        return { success: false, message: 'No matching entities nearby.', verified: true };
      }
      const text = list
        .map((e) => `${e.type.replace('minecraft:', '')} id=${e.runtimeId} (${(e.distance ?? 0).toFixed(1)}m)`)
        .join(', ');
      return { success: true, message: `Nearby entities: ${text}`, data: list, verified: true };
    },
  });

  reg.register({
    id: 'inspect_player',
    name: 'Inspect Player',
    description: 'Checks the location and distance of a specific player (or nearest player).',
    category: 'perception',
    supportStatus: 'implemented',
    timeoutMs: 2000,
    schema: z.object({ playerName: z.string().optional() }),
    jsonSchema: { type: 'object', properties: { playerName: { type: 'string' } } },
    precondition: mustBeConnected,
    async execute(ctx, p) {
      const pl = ctx.perception.findPlayerByName(p.playerName);
      if (!pl) {
        return { success: false, message: p.playerName ? `Player "${p.playerName}" is not visible nearby.` : 'No players visible nearby.', verified: true };
      }
      return {
        success: true,
        message: `${pl.username} is ${(pl.distance ?? 0).toFixed(1)}m away at (${pl.position.x.toFixed(0)}, ${pl.position.y.toFixed(0)}, ${pl.position.z.toFixed(0)}).`,
        data: pl,
        verified: true,
      };
    },
  });

  reg.register({
    id: 'recall_locations',
    name: 'Recall Saved Locations',
    description: 'Lists saved world coordinates from persistent SQLite memory.',
    category: 'perception',
    supportStatus: 'implemented',
    timeoutMs: 2000,
    schema: z.object({}),
    jsonSchema: { type: 'object', properties: {} },
    async execute(ctx) {
      const list = ctx.memory.list({ category: 'world', limit: 15 }).filter((m) => Boolean(m.location));
      if (list.length === 0) {
        return { success: true, message: 'No saved locations yet.', verified: true };
      }
      const msg = list
        .map((m) => `${m.title} (${m.location!.x.toFixed(0)}, ${m.location!.y.toFixed(0)}, ${m.location!.z.toFixed(0)})`)
        .join('; ');
      return { success: true, message: `Saved locations: ${msg}`, data: list, verified: true };
    },
  });

  reg.register({
    id: 'equip_item',
    name: 'Equip Item By Name',
    description: 'Finds an item in the hotbar (slots 0-8) matching a name (e.g. sword, pickaxe, bread, cobblestone, torch) and selects it.',
    category: 'crafting',
    supportStatus: 'implemented',
    timeoutMs: 3000,
    schema: z.object({
      itemName: z.string().min(1).max(64),
    }),
    jsonSchema: {
      type: 'object',
      properties: { itemName: { type: 'string' } },
      required: ['itemName'],
    },
    precondition: mustBeConnected,
    async execute(ctx, p) {
      const needle = p.itemName.toLowerCase();
      const inv = ctx.perception.getSnapshot().inventory;
      const hotbarMatch = inv.find((i) => i.slot >= 0 && i.slot <= 8 && i.name.toLowerCase().includes(needle));
      if (!hotbarMatch) {
        const bagMatch = inv.find((i) => i.name.toLowerCase().includes(needle));
        return {
          success: false,
          message: bagMatch
            ? `${bagMatch.name} is in backpack slot ${bagMatch.slot} (move it to hotbar 0-8 to equip).`
            : `No item matching "${p.itemName}" found in inventory.`,
          verified: true,
        };
      }
      const ok = await ctx.adapter.selectHotbarSlot(hotbarMatch.slot);
      return {
        success: ok,
        message: ok ? `Equipped ${hotbarMatch.name} (slot ${hotbarMatch.slot}).` : 'Failed to equip item.',
        data: hotbarMatch,
        verified: ok,
      };
    },
  });

  reg.register({
    id: 'organize_inventory',
    name: 'Summarize Inventory Categories',
    description: 'Categorizes current inventory into food, weapons, tools, building blocks, and other items.',
    category: 'crafting',
    supportStatus: 'implemented',
    timeoutMs: 2000,
    schema: z.object({}),
    jsonSchema: { type: 'object', properties: {} },
    precondition: mustBeConnected,
    async execute(ctx) {
      const inv = ctx.perception.getSnapshot().inventory;
      if (inv.length === 0) return { success: true, message: 'Inventory is empty.', verified: true };
      const food = inv.filter((i) => isFoodItemName(i.name)).map((i) => `${i.name}x${i.count}`);
      const weapons = inv.filter((i) => isWeaponItemName(i.name)).map((i) => i.name);
      const tools = inv.filter((i) => isToolItemName(i.name)).map((i) => i.name);
      const blocks = inv.filter((i) => isBuildingBlockItemName(i.name)).map((i) => `${i.name}x${i.count}`);
      return {
        success: true,
        message: `Food: ${food.join(', ') || 'none'} | Weapons: ${weapons.join(', ') || 'none'} | Tools: ${tools.join(', ') || 'none'} | Blocks: ${blocks.slice(0, 6).join(', ') || 'none'}`,
        data: { food, weapons, tools, blocks },
        verified: true,
      };
    },
  });

  reg.register({
    id: 'drop_item',
    name: 'Drop / Give Item',
    description: 'Turns toward a nearby player and drops an item from the hotbar so they can pick it up.',
    category: 'interaction',
    supportStatus: 'experimental',
    timeoutMs: 6000,
    schema: z.object({
      itemName: z.string().optional(),
      count: z.number().int().min(1).max(64).default(1),
      playerName: z.string().optional(),
    }),
    jsonSchema: {
      type: 'object',
      properties: {
        itemName: { type: 'string' },
        count: { type: 'integer' },
        playerName: { type: 'string' },
      },
    },
    precondition: mustBeConnected,
    async execute(ctx, p) {
      if (!ctx.adapter.dropHeldItem) {
        return { success: false, message: 'dropHeldItem not supported by this adapter.', verified: false };
      }
      const snap = ctx.perception.getSnapshot();
      let slot = snap.selectedSlot;
      let droppedName = snap.inventory.find((i) => i.slot === slot)?.name ?? 'held item';
      if (p.itemName) {
        const needle = p.itemName.toLowerCase();
        const item = snap.inventory.find((i) => i.slot >= 0 && i.slot <= 8 && i.name.toLowerCase().includes(needle));
        if (!item) {
          return { success: false, message: `No "${p.itemName}" in hotbar slots 0-8 to drop.`, verified: true };
        }
        slot = item.slot;
        droppedName = item.name;
        await ctx.adapter.selectHotbarSlot(slot);
      }
      const target = ctx.perception.findPlayerByName(p.playerName);
      if (target) {
        ctx.adapter.lookAt({ x: target.position.x, y: target.position.y + 1.2, z: target.position.z });
      }
      const ok = await ctx.adapter.dropHeldItem(p.count ?? 1);
      return {
        success: ok,
        message: ok
          ? `Dropped ${p.count ?? 1}x ${droppedName}${target ? ` toward ${target.username}` : ''}.`
          : `Could not drop ${droppedName}.`,
        verified: ok,
      };
    },
  });

  reg.register({
    id: 'eat_food',
    name: 'Eat Food',
    description: 'Selects an edible food item from the hotbar and uses it to restore hunger/health.',
    category: 'survival',
    supportStatus: 'experimental',
    timeoutMs: 8000,
    schema: z.object({ foodName: z.string().optional() }),
    jsonSchema: { type: 'object', properties: { foodName: { type: 'string' } } },
    precondition: mustBeConnected,
    async execute(ctx, p) {
      if (!ctx.adapter.useHeldItem) {
        return { success: false, message: 'useHeldItem not supported by this adapter.', verified: false };
      }
      const snap = ctx.perception.getSnapshot();
      const food = p.foodName
        ? snap.inventory.find((i) => i.slot >= 0 && i.slot <= 8 && i.name.toLowerCase().includes(p.foodName!.toLowerCase()))
        : snap.inventory.find((i) => i.slot >= 0 && i.slot <= 8 && isFoodItemName(i.name));
      if (!food) {
        return { success: false, message: 'No food found in hotbar slots 0-8.', verified: true };
      }
      await ctx.adapter.selectHotbarSlot(food.slot);
      const ok = await ctx.adapter.useHeldItem();
      await sleep(1650, ctx.signal);
      return {
        success: ok,
        message: ok ? `Used ${food.name} to eat.` : `Failed to eat ${food.name}.`,
        verified: ok,
      };
    },
  });

  reg.register({
    id: 'defend_player',
    name: 'Defend Player',
    description: 'Finds the nearest hostile mob near the bot or player, equips a weapon if available, moves closer, and attacks.',
    category: 'combat',
    supportStatus: 'experimental',
    timeoutMs: 20000,
    schema: z.object({ playerName: z.string().optional() }),
    jsonSchema: { type: 'object', properties: { playerName: { type: 'string' } } },
    precondition: mustBeConnected,
    async execute(ctx) {
      const snap = ctx.perception.getSnapshot();
      const hostile = ctx.perception.getNearbyEntities(16, true)[0];
      if (!hostile) {
        return { success: false, message: 'No hostile mobs within 16 blocks right now.', verified: true };
      }
      const weapon = snap.inventory.find((i) => i.slot >= 0 && i.slot <= 8 && isWeaponItemName(i.name));
      if (weapon) await ctx.adapter.selectHotbarSlot(weapon.slot);

      const dist = distanceVec3(snap.position, hostile.position);
      if (dist > 3.5) {
        const pathRes = ctx.pathfinder.findPath(snap.position, hostile.position, ctx.perception, {
          goalRadius: 2.5,
          allowUnknownAsWalkable: true,
        });
        await followPath(ctx.adapter, pathRes.path.slice(1), {
          signal: ctx.signal,
          arrivalRadius: 2.5,
          sprint: true,
        });
      }
      let hits = 0;
      for (let i = 0; i < 3 && !ctx.signal.aborted; i++) {
        const ok = await ctx.adapter.attackEntity(hostile.runtimeId);
        if (ok) hits++;
        await sleep(550, ctx.signal);
      }
      return {
        success: hits > 0,
        message: hits > 0
          ? `Engaged ${hostile.type.replace('minecraft:', '')} with ${hits} strike(s)${weapon ? ` using ${weapon.name}` : ''}.`
          : 'Could not reach or attack the hostile mob.',
        verified: hits > 0,
      };
    },
  });

  reg.register({
    id: 'collect_items',
    name: 'Collect Nearby Dropped Items',
    description: 'Walks toward nearby dropped item entities to pick them up.',
    category: 'gathering',
    supportStatus: 'experimental',
    timeoutMs: 20000,
    schema: z.object({ maxDistance: z.number().min(2).max(24).default(16) }),
    jsonSchema: { type: 'object', properties: { maxDistance: { type: 'number' } } },
    precondition: mustBeConnected,
    async execute(ctx, p) {
      const items = ctx.perception
        .getNearbyEntities(p.maxDistance ?? 16)
        .filter((e) => e.type.toLowerCase().includes('item'))
        .slice(0, 4);
      if (items.length === 0) {
        return { success: false, message: 'No dropped items visible nearby.', verified: true };
      }
      let visited = 0;
      for (const item of items) {
        if (ctx.signal.aborted) break;
        const start = ctx.adapter.getWorldSnapshot().position;
        const pathRes = ctx.pathfinder.findPath(start, item.position, ctx.perception, {
          goalRadius: 1,
          allowUnknownAsWalkable: true,
        });
        await followPath(ctx.adapter, pathRes.path.slice(1), {
          signal: ctx.signal,
          arrivalRadius: 1,
          sprint: true,
        });
        visited++;
      }
      return {
        success: visited > 0,
        message: `Moved to ${visited} dropped item location(s).`,
        verified: visited > 0,
      };
    },
  });

  reg.register({
    id: 'gather_block',
    name: 'Gather Nearest Observed Block',
    description: 'Locates the nearest observed block matching a name, walks closer, and mines it.',
    category: 'gathering',
    supportStatus: 'experimental',
    limitations: 'Uses blocks observed via update_block packets (full subchunk decoding not yet enabled).',
    timeoutMs: 25000,
    schema: z.object({
      blockName: z.string().min(1).max(64),
      maxCount: z.number().int().min(1).max(6).default(1),
    }),
    jsonSchema: {
      type: 'object',
      properties: { blockName: { type: 'string' }, maxCount: { type: 'integer' } },
      required: ['blockName'],
    },
    precondition: mustBeConnected,
    async execute(ctx, p) {
      const targets = ctx.perception.findBlocks(p.blockName, 24).slice(0, p.maxCount ?? 1);
      if (targets.length === 0) {
        return {
          success: false,
          message: `I haven't observed any "${p.blockName}" blocks nearby yet — give me exact coordinates for mine_block, or wait for block updates.`,
          verified: true,
        };
      }
      let mined = 0;
      for (const b of targets) {
        if (ctx.signal.aborted) break;
        const start = ctx.adapter.getWorldSnapshot().position;
        if (distanceVec3(start, b) > 4) {
          const pathRes = ctx.pathfinder.findPath(start, b, ctx.perception, {
            goalRadius: 2.5,
            allowUnknownAsWalkable: true,
          });
          await followPath(ctx.adapter, pathRes.path.slice(1), {
            signal: ctx.signal,
            arrivalRadius: 2.5,
          });
        }
        await ctx.adapter.breakBlock(b, 1);
        await sleep(800, ctx.signal);
        if (ctx.adapter.finishBreakBlock) {
          await ctx.adapter.finishBreakBlock(b, 1);
        }
        mined++;
      }
      return {
        success: mined > 0,
        message: `Sent break sequence for ${mined} "${p.blockName}" block(s).`,
        verified: mined > 0,
      };
    },
  });

  reg.register({
    id: 'chop_tree',
    name: 'Chop Nearby Tree Logs',
    description: 'Finds observed log blocks nearby, walks over, and runs the break sequence on up to 5 logs.',
    category: 'gathering',
    supportStatus: 'experimental',
    limitations: 'Uses observed update_block log positions.',
    timeoutMs: 30000,
    schema: z.object({ maxLogs: z.number().int().min(1).max(6).default(4) }),
    jsonSchema: { type: 'object', properties: { maxLogs: { type: 'integer' } } },
    precondition: mustBeConnected,
    async execute(ctx, p) {
      const logs = ctx.perception.findBlocks('log', 24).slice(0, p.maxLogs ?? 4);
      if (logs.length === 0) {
        return {
          success: false,
          message: 'No tree logs observed in block cache yet. Give me coordinates or move near a tree update.',
          verified: true,
        };
      }
      let chopped = 0;
      for (const b of logs) {
        if (ctx.signal.aborted) break;
        const start = ctx.adapter.getWorldSnapshot().position;
        if (distanceVec3(start, b) > 4) {
          const pathRes = ctx.pathfinder.findPath(start, b, ctx.perception, { goalRadius: 2.5, allowUnknownAsWalkable: true });
          await followPath(ctx.adapter, pathRes.path.slice(1), { signal: ctx.signal, arrivalRadius: 2.5 });
        }
        await ctx.adapter.breakBlock(b, 1);
        await sleep(900, ctx.signal);
        if (ctx.adapter.finishBreakBlock) await ctx.adapter.finishBreakBlock(b, 1);
        chopped++;
      }
      return { success: chopped > 0, message: `Sent chop sequence for ${chopped} log block(s).`, verified: chopped > 0 };
    },
  });

  reg.register({
    id: 'build_wall',
    name: 'Build Small Wall',
    description: 'Places a horizontal wall of blocks using a building block from the hotbar.',
    category: 'building',
    supportStatus: 'experimental',
    timeoutMs: 25000,
    schema: z.object({
      width: z.number().int().min(1).max(7).default(3),
      height: z.number().int().min(1).max(4).default(2),
      blockName: z.string().optional(),
    }),
    jsonSchema: {
      type: 'object',
      properties: { width: { type: 'integer' }, height: { type: 'integer' }, blockName: { type: 'string' } },
    },
    precondition: mustBeConnected,
    async execute(ctx, p) {
      const snap = ctx.perception.getSnapshot();
      const mat = p.blockName
        ? snap.inventory.find((i) => i.slot >= 0 && i.slot <= 8 && i.name.toLowerCase().includes(p.blockName!.toLowerCase()))
        : snap.inventory.find((i) => i.slot >= 0 && i.slot <= 8 && isBuildingBlockItemName(i.name));
      if (mat) await ctx.adapter.selectHotbarSlot(mat.slot);

      const baseX = Math.floor(snap.position.x) + 2;
      const baseY = Math.floor(snap.position.y);
      const baseZ = Math.floor(snap.position.z);
      let placed = 0;
      for (let y = 0; y < (p.height ?? 2); y++) {
        for (let x = 0; x < (p.width ?? 3); x++) {
          if (ctx.signal.aborted) break;
          const ok = await ctx.adapter.placeBlock({ x: baseX + x, y: baseY + y, z: baseZ }, 1);
          if (ok) placed++;
          await sleep(180, ctx.signal);
        }
      }
      return {
        success: placed > 0,
        message: `Sent ${placed} wall block placement(s)${mat ? ` using ${mat.name}` : ''}.`,
        verified: placed > 0,
      };
    },
  });

  reg.register({
    id: 'build_floor',
    name: 'Build Small Floor',
    description: 'Places a flat floor platform of blocks near the bot using hotbar building blocks.',
    category: 'building',
    supportStatus: 'experimental',
    timeoutMs: 25000,
    schema: z.object({
      size: z.number().int().min(2).max(5).default(3),
      blockName: z.string().optional(),
    }),
    jsonSchema: { type: 'object', properties: { size: { type: 'integer' }, blockName: { type: 'string' } } },
    precondition: mustBeConnected,
    async execute(ctx, p) {
      const snap = ctx.perception.getSnapshot();
      const mat = p.blockName
        ? snap.inventory.find((i) => i.slot >= 0 && i.slot <= 8 && i.name.toLowerCase().includes(p.blockName!.toLowerCase()))
        : snap.inventory.find((i) => i.slot >= 0 && i.slot <= 8 && isBuildingBlockItemName(i.name));
      if (mat) await ctx.adapter.selectHotbarSlot(mat.slot);

      const baseX = Math.floor(snap.position.x) + 1;
      const baseY = Math.floor(snap.position.y) - 1;
      const baseZ = Math.floor(snap.position.z) + 1;
      const n = p.size ?? 3;
      let placed = 0;
      for (let x = 0; x < n; x++) {
        for (let z = 0; z < n; z++) {
          if (ctx.signal.aborted) break;
          const ok = await ctx.adapter.placeBlock({ x: baseX + x, y: baseY, z: baseZ + z }, 1);
          if (ok) placed++;
          await sleep(160, ctx.signal);
        }
      }
      return {
        success: placed > 0,
        message: `Sent ${placed} floor block placement(s)${mat ? ` using ${mat.name}` : ''}.`,
        verified: placed > 0,
      };
    },
  });

  reg.register({
    id: 'interact_with_entity',
    name: 'Interact With Entity',
    description: 'Right-clicks/interacts with a nearby entity by runtimeId.',
    category: 'interaction',
    supportStatus: 'experimental',
    timeoutMs: 5000,
    schema: z.object({ runtimeId: z.string().min(1) }),
    jsonSchema: { type: 'object', properties: { runtimeId: { type: 'string' } }, required: ['runtimeId'] },
    precondition: mustBeConnected,
    async execute(ctx, p) {
      if (!ctx.adapter.interactEntity) {
        return { success: false, message: 'interactEntity not supported by adapter.', verified: false };
      }
      const ok = await ctx.adapter.interactEntity(p.runtimeId);
      return { success: ok, message: ok ? `Interacted with entity ${p.runtimeId}.` : 'Failed to interact.', verified: ok };
    },
  });

  reg.register({
    id: 'swing_arm',
    name: 'Wave / Swing Arm',
    description: 'Swings the bot arm to wave or signal to the player.',
    category: 'interaction',
    supportStatus: 'implemented',
    timeoutMs: 2000,
    schema: z.object({}),
    jsonSchema: { type: 'object', properties: {} },
    precondition: mustBeConnected,
    async execute(ctx) {
      await ctx.adapter.swingArm();
      return { success: true, message: 'Waved!', verified: true };
    },
  });

  // --- Explicitly documented unsupported skills (never exposed to LLM) ---

  reg.register({
    id: 'craft_item',
    name: 'Craft Item',
    description: 'Server-validated ItemStack crafting transaction.',
    category: 'crafting',
    supportStatus: 'unsupported',
    limitations: 'Requires Bedrock ItemStackRequest recipe-ID mapping for the connected version (not yet implemented).',
    timeoutMs: 5000,
    schema: z.object({ item: z.string(), count: z.number().int().min(1).default(1) }),
    jsonSchema: { type: 'object', properties: { item: { type: 'string' }, count: { type: 'integer' } } },
    async execute() {
      return { success: false, message: 'Crafting is not yet implemented.', verified: false };
    },
  });

  reg.register({
    id: 'trade_with_villager',
    name: 'Trade With Villager',
    description: 'Executes a villager trade transaction.',
    category: 'interaction',
    supportStatus: 'unsupported',
    limitations: 'Not yet implemented in the Bedrock protocol adapter.',
    timeoutMs: 5000,
    schema: z.object({}),
    jsonSchema: { type: 'object', properties: {} },
    async execute() {
      return { success: false, message: 'Villager trading is not yet implemented.', verified: false };
    },
  });

  reg.register({
    id: 'build_shelter',
    name: 'Build Emergency Shelter',
    description: 'Attempts to place a compact 5x5 emergency shelter ring of walls around the bot using hotbar building blocks.',
    category: 'building',
    supportStatus: 'experimental',
    limitations: 'Best-effort block placement using held hotbar blocks; assumes flat ground around the bot.',
    timeoutMs: 45000,
    schema: z.object({ blockName: z.string().optional() }),
    jsonSchema: { type: 'object', properties: { blockName: { type: 'string' } } },
    precondition: mustBeConnected,
    async execute(ctx, p) {
      const snap = ctx.perception.getSnapshot();
      const mat = p.blockName
        ? snap.inventory.find((i) => i.slot >= 0 && i.slot <= 8 && i.name.toLowerCase().includes(p.blockName!.toLowerCase()))
        : snap.inventory.find((i) => i.slot >= 0 && i.slot <= 8 && isBuildingBlockItemName(i.name));
      if (mat) await ctx.adapter.selectHotbarSlot(mat.slot);

      const cx = Math.floor(snap.position.x);
      const cy = Math.floor(snap.position.y);
      const cz = Math.floor(snap.position.z);
      let placed = 0;
      for (let y = 0; y < 2; y++) {
        for (let dx = -2; dx <= 2; dx++) {
          for (let dz = -2; dz <= 2; dz++) {
            if (Math.abs(dx) !== 2 && Math.abs(dz) !== 2) continue;
            // Leave a doorway on south edge
            if (dx === 0 && dz === 2) continue;
            if (ctx.signal.aborted) break;
            const ok = await ctx.adapter.placeBlock({ x: cx + dx, y: cy + y, z: cz + dz }, 1);
            if (ok) placed++;
            await sleep(160, ctx.signal);
          }
        }
      }
      return {
        success: placed > 0,
        message: `Sent ${placed} emergency shelter block placement(s)${mat ? ` using ${mat.name}` : ''}.`,
        verified: placed > 0,
      };
    },
  });

  reg.register({
    id: 'sleep',
    name: 'Sleep In Bed',
    description: 'Sleeps in a nearby bed to skip night.',
    category: 'survival',
    supportStatus: 'unsupported',
    limitations: 'Requires bed block state & chunk scanning (not yet implemented).',
    timeoutMs: 5000,
    schema: z.object({}),
    jsonSchema: { type: 'object', properties: {} },
    async execute() {
      return { success: false, message: 'Sleeping is not yet implemented.', verified: false };
    },
  });

  return reg;
}
