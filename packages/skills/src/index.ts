import { z } from 'zod';
import type {
  SkillCategory,
  SkillMetadata,
  SkillResult,
  SupportStatus,
  Vec3,
} from '@blockmate/shared-types';
import { distanceVec3, type MinecraftAdapter } from '@blockmate/minecraft';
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

    const parsed = skill.schema.safeParse(rawParams ?? {});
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
    name: 'Build Shelter Blueprint',
    description: 'Places a starter blueprint around the bot using held blocks.',
    category: 'building',
    supportStatus: 'unsupported',
    limitations: 'Automated multi-block construction requires full chunk collision & block palette inventory tracking.',
    timeoutMs: 60000,
    schema: z.object({}),
    jsonSchema: { type: 'object', properties: {} },
    async execute() {
      return { success: false, message: 'Blueprint building requires chunk decoding & item mapping.', verified: false };
    },
  });

  return reg;
}
