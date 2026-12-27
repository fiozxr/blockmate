import type {
  EntityInfo,
  InventoryItem,
  PlayerInfo,
  Vec3,
  WorldSnapshot,
} from '@blockmate/shared-types';
import {
  distanceVec3,
  isClimbableBlockName,
  isHazardBlockName,
  isLiquidBlockName,
  isNonSolidBlockName,
  type MinecraftAdapter,
  type TrackedBlock,
} from '@blockmate/minecraft';

function blockKey(x: number, y: number, z: number): string {
  return `${Math.floor(x)},${Math.floor(y)},${Math.floor(z)}`;
}

export interface PerceptionOptions {
  maxTrackedBlocks?: number;
  observationIntervalMs?: number;
}

/**
 * Event-driven perception store.
 * Maintains a bounded local block map (only populated from received block updates),
 * nearby entities/players, vitals, and inventory with dirty-flag throttling.
 */
export class PerceptionStore {
  private readonly maxTrackedBlocks: number;
  private readonly blocks = new Map<string, TrackedBlock>();
  private readonly players = new Map<string, PlayerInfo>();
  private readonly entities = new Map<string, EntityInfo>();
  private unsubscribers: Array<() => void> = [];

  private connected = false;
  private dimension = 'overworld';
  private timeOfDay = 0;
  private gameMode = 'survival';
  private position: Vec3 = { x: 0, y: 64, z: 0 };
  private yaw = 0;
  private pitch = 0;
  private onGround = true;
  private health = 20;
  private maxHealth = 20;
  private hunger = 20;
  private maxHunger = 20;
  private oxygen = 300;
  private selectedSlot = 0;
  private inventory: InventoryItem[] = [];
  private updatedAt = Date.now();
  private lastInventorySignature = '';

  constructor(options: PerceptionOptions = {}) {
    this.maxTrackedBlocks = options.maxTrackedBlocks ?? 8000;
  }

  attach(adapter: MinecraftAdapter): void {
    this.detach();

    this.unsubscribers.push(
      adapter.on('status', (s) => {
        this.connected = s.state === 'CONNECTED';
        if (s.state === 'DISCONNECTED' || s.state === 'FAILED') {
          this.connected = false;
        }
        this.updatedAt = Date.now();
      }),
      adapter.on('spawn', (ev) => {
        this.connected = true;
        this.position = { ...ev.position };
        this.dimension = ev.dimension;
        this.gameMode = ev.gameMode;
        this.updatedAt = Date.now();
      }),
      adapter.on('position', (ev) => {
        this.position = { ...ev.position };
        this.yaw = ev.yaw;
        this.pitch = ev.pitch;
        this.onGround = ev.onGround;
        this.updatedAt = Date.now();
      }),
      adapter.on('vitals', (ev) => {
        if (ev.health !== undefined) this.health = ev.health;
        if (ev.maxHealth !== undefined) this.maxHealth = ev.maxHealth;
        if (ev.hunger !== undefined) this.hunger = ev.hunger;
        if (ev.maxHunger !== undefined) this.maxHunger = ev.maxHunger;
        if (ev.oxygen !== undefined) this.oxygen = ev.oxygen;
        this.updatedAt = Date.now();
      }),
      adapter.on('time', (ev) => {
        this.timeOfDay = ev.timeOfDay;
        this.updatedAt = Date.now();
      }),
      adapter.on('inventory', (ev) => {
        const sig = ev.items.map((i) => `${i.slot}:${i.name}:${i.count}`).join('|') + `@${ev.selectedSlot}`;
        if (sig !== this.lastInventorySignature) {
          this.lastInventorySignature = sig;
          this.inventory = ev.items.map((i) => ({ ...i }));
          this.selectedSlot = ev.selectedSlot;
          this.updatedAt = Date.now();
        }
      }),
      adapter.on('playerAdd', (p) => {
        this.players.set(p.runtimeId, { ...p });
        this.updatedAt = Date.now();
      }),
      adapter.on('playerUpdate', (p) => {
        const existing = this.players.get(p.runtimeId);
        if (existing) {
          this.players.set(p.runtimeId, { ...existing, ...p, lastSeenAt: Date.now() });
          this.updatedAt = Date.now();
        }
      }),
      adapter.on('playerRemove', (ev) => {
        this.players.delete(ev.runtimeId);
        this.updatedAt = Date.now();
      }),
      adapter.on('entityAdd', (e) => {
        this.entities.set(e.runtimeId, { ...e });
        this.updatedAt = Date.now();
      }),
      adapter.on('entityUpdate', (e) => {
        const existing = this.entities.get(e.runtimeId);
        if (existing) {
          this.entities.set(e.runtimeId, { ...existing, ...e, lastSeenAt: Date.now() });
          this.updatedAt = Date.now();
        }
      }),
      adapter.on('entityRemove', (ev) => {
        this.entities.delete(ev.runtimeId);
        this.updatedAt = Date.now();
      }),
      adapter.on('blockUpdate', (b) => {
        this.recordBlock(b.position, b.name, b.runtimeId);
      }),
    );
  }

  detach(): void {
    for (const unsub of this.unsubscribers) unsub();
    this.unsubscribers = [];
  }

  reset(): void {
    this.blocks.clear();
    this.players.clear();
    this.entities.clear();
    this.connected = false;
    this.inventory = [];
    this.lastInventorySignature = '';
    this.updatedAt = Date.now();
  }

  recordBlock(pos: Vec3, name: string, runtimeId = 0): void {
    const x = Math.floor(pos.x);
    const y = Math.floor(pos.y);
    const z = Math.floor(pos.z);
    const key = blockKey(x, y, z);

    // LRU touch
    if (this.blocks.has(key)) {
      this.blocks.delete(key);
    } else if (this.blocks.size >= this.maxTrackedBlocks) {
      const oldest = this.blocks.keys().next().value;
      if (oldest !== undefined) this.blocks.delete(oldest);
    }

    this.blocks.set(key, {
      x,
      y,
      z,
      name,
      runtimeId,
      solid: !isNonSolidBlockName(name),
      liquid: isLiquidBlockName(name),
      hazard: isHazardBlockName(name),
      climbable: isClimbableBlockName(name),
      updatedAt: Date.now(),
    });
    this.updatedAt = Date.now();
  }

  getBlock(x: number, y: number, z: number): TrackedBlock | null {
    return this.blocks.get(blockKey(x, y, z)) ?? null;
  }

  findBlocks(nameIncludes: string, maxDistance = 32): TrackedBlock[] {
    const needle = nameIncludes.toLowerCase();
    const matches: Array<{ block: TrackedBlock; dist: number }> = [];
    for (const block of this.blocks.values()) {
      if (!block.name.toLowerCase().includes(needle)) continue;
      const dist = distanceVec3(this.position, block);
      if (dist <= maxDistance) {
        matches.push({ block, dist });
      }
    }
    matches.sort((a, b) => a.dist - b.dist);
    return matches.map((m) => m.block);
  }

  findPlayerByName(name?: string): PlayerInfo | null {
    const list = this.getNearbyPlayers(128);
    if (list.length === 0) return null;
    if (!name || name.trim().length === 0) {
      return list[0] ?? null;
    }
    const target = name.trim().toLowerCase();
    return (
      list.find((p) => p.username.toLowerCase() === target) ??
      list.find((p) => p.username.toLowerCase().includes(target)) ??
      null
    );
  }

  getNearbyPlayers(maxDistance = 64): PlayerInfo[] {
    return [...this.players.values()]
      .map((p) => ({ ...p, distance: distanceVec3(this.position, p.position) }))
      .filter((p) => p.distance <= maxDistance)
      .sort((a, b) => a.distance - b.distance);
  }

  getNearbyEntities(maxDistance = 32, onlyHostile = false): EntityInfo[] {
    return [...this.entities.values()]
      .filter((e) => !onlyHostile || e.isHostile)
      .map((e) => ({ ...e, distance: distanceVec3(this.position, e.position) }))
      .filter((e) => e.distance <= maxDistance)
      .sort((a, b) => a.distance - b.distance);
  }

  getSnapshot(): WorldSnapshot {
    const timeMod = ((this.timeOfDay % 24000) + 24000) % 24000;
    return {
      connected: this.connected,
      dimension: this.dimension,
      timeOfDay: this.timeOfDay,
      isNight: timeMod >= 12542 && timeMod <= 23459,
      gameMode: this.gameMode,
      position: { ...this.position },
      yaw: this.yaw,
      pitch: this.pitch,
      onGround: this.onGround,
      health: this.health,
      maxHealth: this.maxHealth,
      hunger: this.hunger,
      maxHunger: this.maxHunger,
      oxygen: this.oxygen,
      selectedSlot: this.selectedSlot,
      inventory: this.inventory.slice(0, 40),
      nearbyPlayers: this.getNearbyPlayers(64).slice(0, 12),
      nearbyEntities: this.getNearbyEntities(32).slice(0, 20),
      trackedBlockCount: this.blocks.size,
      updatedAt: this.updatedAt,
    };
  }

  /**
   * Produces a compact, token-efficient summary for LLM prompts.
   * Never dumps raw packets or full world state.
   */
  summarizeForLLM(): string {
    const s = this.getSnapshot();
    if (!s.connected) {
      return 'Status: Disconnected from any Minecraft world.';
    }
    const pos = `(${s.position.x.toFixed(1)}, ${s.position.y.toFixed(1)}, ${s.position.z.toFixed(1)})`;
    const players =
      s.nearbyPlayers.length > 0
        ? s.nearbyPlayers
            .slice(0, 6)
            .map(
              (p) =>
                `${p.username} (${(p.distance ?? 0).toFixed(1)}m @ ${Math.round(p.position.x)},${Math.round(p.position.y)},${Math.round(p.position.z)})`,
            )
            .join(', ')
        : 'none';
    const hostiles = s.nearbyEntities.filter((e) => e.isHostile);
    const hostileText =
      hostiles.length > 0
        ? hostiles
            .slice(0, 5)
            .map((e) => `${e.type.replace('minecraft:', '')} (${(e.distance ?? 0).toFixed(1)}m)`)
            .join(', ')
        : 'none';
    const passiveAndItems = s.nearbyEntities.filter((e) => !e.isHostile && !e.isPlayer);
    const otherText =
      passiveAndItems.length > 0
        ? passiveAndItems
            .slice(0, 6)
            .map((e) => `${e.type.replace('minecraft:', '')} (${(e.distance ?? 0).toFixed(1)}m)`)
            .join(', ')
        : 'none';
    const invSummary =
      s.inventory.length > 0
        ? s.inventory
            .slice(0, 18)
            .map((i) => `[s${i.slot}]${i.name.replace('minecraft:', '')}x${i.count}`)
            .join(', ')
        : 'empty';

    return [
      `World: ${s.dimension}, ${s.isNight ? 'night' : 'day'}, mode=${s.gameMode}`,
      `Bot pos=${pos}, health=${s.health}/${s.maxHealth}, hunger=${s.hunger}/${s.maxHunger}, heldSlot=${s.selectedSlot}`,
      `Nearby players: ${players}`,
      `Nearby hostiles: ${hostileText}`,
      `Nearby mobs/items: ${otherText}`,
      `Inventory: ${invSummary}`,
      `Tracked blocks in cache: ${s.trackedBlockCount}`,
    ].join('\n');
  }
}
