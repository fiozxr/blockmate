import type {
  ConnectionStatus,
  ConnectionTarget,
  EntityInfo,
  InventoryItem,
  PlayerInfo,
  ResolvedTransport,
  Vec3,
  WorldSnapshot,
} from '@blockmate/shared-types';

// ---------------------------------------------------------------------------
// Minecraft Adapter Events
// ---------------------------------------------------------------------------

export interface ChatPacketEvent {
  type: string;
  sourceName: string;
  message: string;
  xuid?: string;
  timestamp: number;
}

export interface BlockUpdateEvent {
  position: Vec3;
  name: string;
  runtimeId: number;
  solid: boolean;
  hazard: boolean;
}

export interface AdapterEvents {
  status: ConnectionStatus;
  chat: ChatPacketEvent;
  spawn: { position: Vec3; dimension: string; gameMode: string; runtimeEntityId: string };
  disconnect: { reason: string; expected: boolean };
  error: { code: string; message: string; recoverable: boolean };
  position: { position: Vec3; yaw: number; pitch: number; onGround: boolean };
  vitals: { health?: number; maxHealth?: number; hunger?: number; maxHunger?: number; oxygen?: number };
  time: { timeOfDay: number };
  inventory: { items: InventoryItem[]; selectedSlot: number };
  playerAdd: PlayerInfo;
  playerUpdate: Partial<PlayerInfo> & { runtimeId: string };
  playerRemove: { runtimeId: string };
  entityAdd: EntityInfo;
  entityUpdate: Partial<EntityInfo> & { runtimeId: string };
  entityRemove: { runtimeId: string };
  blockUpdate: BlockUpdateEvent;
  packetStats: { received: number; sent: number };
}

export type AdapterListener<K extends keyof AdapterEvents> = (payload: AdapterEvents[K]) => void;

// ---------------------------------------------------------------------------
// Block & Movement Abstractions
// ---------------------------------------------------------------------------

export interface TrackedBlock {
  x: number;
  y: number;
  z: number;
  name: string;
  runtimeId: number;
  solid: boolean;
  liquid: boolean;
  hazard: boolean;
  climbable: boolean;
  updatedAt: number;
}

export interface MovementInput {
  forward?: boolean;
  backward?: boolean;
  left?: boolean;
  right?: boolean;
  jump?: boolean;
  sneak?: boolean;
  sprint?: boolean;
  yaw?: number;
  pitch?: number;
}

export interface AdapterCapabilities {
  chat: boolean;
  movement: boolean;
  look: boolean;
  jump: boolean;
  sneak: boolean;
  sprint: boolean;
  attackEntity: boolean;
  swingArm: boolean;
  placeBlock: boolean;
  breakBlock: boolean;
  interactBlock: boolean;
  equipSlot: boolean;
  dropItem: boolean;
  crafting: boolean;
  containerAccess: boolean;
  chunkBlockDecoding: boolean;
}

export const BEDROCK_ADAPTER_CAPABILITIES: AdapterCapabilities = {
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
  dropItem: true,
  crafting: false,
  containerAccess: false,
  chunkBlockDecoding: false,
};

// ---------------------------------------------------------------------------
// Minecraft Adapter Interface (Decouples AI from bedrock-protocol)
// ---------------------------------------------------------------------------

export interface MinecraftAdapter {
  readonly transport: ResolvedTransport | null;
  readonly capabilities: AdapterCapabilities;

  on<K extends keyof AdapterEvents>(event: K, listener: AdapterListener<K>): () => void;

  getStatus(): ConnectionStatus;
  getWorldSnapshot(): WorldSnapshot;

  connect(target: ConnectionTarget): Promise<void>;
  disconnect(reason?: string): Promise<void>;

  sendChat(message: string): Promise<void>;
  setMovement(input: MovementInput): void;
  setPosition(pos: Vec3, yaw: number, pitch: number, onGround?: boolean): void;
  lookAt(target: Vec3): void;
  stopMovement(): void;

  swingArm(): Promise<void>;
  attackEntity(runtimeId: string): Promise<boolean>;
  breakBlock(pos: Vec3, face?: number): Promise<boolean>;
  finishBreakBlock?(pos: Vec3, face?: number): Promise<boolean>;
  placeBlock(pos: Vec3, face?: number): Promise<boolean>;
  interactBlock(pos: Vec3, face?: number): Promise<boolean>;
  interactEntity?(runtimeId: string): Promise<boolean>;
  useHeldItem?(): Promise<boolean>;
  dropHeldItem?(count?: number): Promise<boolean>;
  selectHotbarSlot(slot: number): Promise<boolean>;
}

// ---------------------------------------------------------------------------
// Common Bedrock Helpers
// ---------------------------------------------------------------------------

export const HOSTILE_ENTITY_TYPES = new Set([
  'minecraft:zombie',
  'minecraft:skeleton',
  'minecraft:creeper',
  'minecraft:spider',
  'minecraft:cave_spider',
  'minecraft:enderman',
  'minecraft:witch',
  'minecraft:drowned',
  'minecraft:husk',
  'minecraft:stray',
  'minecraft:phantom',
  'minecraft:pillager',
  'minecraft:vindicator',
  'minecraft:evoker',
  'minecraft:ravager',
  'minecraft:vex',
  'minecraft:slime',
  'minecraft:magma_cube',
  'minecraft:blaze',
  'minecraft:ghast',
  'minecraft:wither_skeleton',
  'minecraft:piglin_brute',
  'minecraft:hoglin',
  'minecraft:warden',
  'minecraft:silverfish',
  'minecraft:endermite',
  'minecraft:guardian',
  'minecraft:elder_guardian',
  'minecraft:shulker',
  'minecraft:breeze',
  'minecraft:bogged',
]);

export function isHostileEntityType(type: string): boolean {
  const normalized = type.includes(':') ? type.toLowerCase() : `minecraft:${type.toLowerCase()}`;
  return HOSTILE_ENTITY_TYPES.has(normalized);
}

export function distanceVec3(a: Vec3, b: Vec3): number {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  const dz = a.z - b.z;
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

export function computeLookAngles(from: Vec3, to: Vec3): { yaw: number; pitch: number } {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const dz = to.z - from.z;
  const horiz = Math.sqrt(dx * dx + dz * dz);
  // Bedrock yaw: 0 faces +Z (south), -90 faces +X (east), +90 faces -X (west)
  const yaw = (Math.atan2(-dx, dz) * 180) / Math.PI;
  const pitch = (Math.atan2(-dy, horiz) * 180) / Math.PI;
  return { yaw, pitch };
}

export function isHazardBlockName(name: string): boolean {
  const n = name.toLowerCase();
  return (
    n.includes('lava') ||
    n.includes('fire') ||
    n.includes('magma') ||
    n.includes('cactus') ||
    n.includes('sweet_berry_bush') ||
    n.includes('wither_rose') ||
    n.includes('campfire')
  );
}

export function isLiquidBlockName(name: string): boolean {
  const n = name.toLowerCase();
  return n.includes('water') || n.includes('lava');
}

export function isNonSolidBlockName(name: string): boolean {
  const n = name.toLowerCase();
  return (
    n === 'minecraft:air' ||
    n === 'air' ||
    n === 'minecraft:cave_air' ||
    n === 'minecraft:void_air' ||
    n.includes('water') ||
    n.includes('lava') ||
    n.includes('tallgrass') ||
    n.includes('tall_grass') ||
    n.includes('short_grass') ||
    n.includes('fern') ||
    n.includes('flower') ||
    n.includes('torch') ||
    n.includes('carpet') ||
    n.includes('snow_layer') ||
    n.includes('sapling') ||
    n.includes('vine') ||
    n.includes('ladder') ||
    n.includes('button') ||
    n.includes('lever') ||
    n.includes('sign') ||
    n.includes('rail')
  );
}

export function isClimbableBlockName(name: string): boolean {
  const n = name.toLowerCase();
  return n.includes('ladder') || n.includes('vine') || n.includes('scaffolding');
}

const FOOD_KEYWORDS = [
  'apple', 'bread', 'beef', 'steak', 'porkchop', 'chicken', 'mutton', 'rabbit',
  'cod', 'salmon', 'carrot', 'potato', 'beetroot', 'melon_slice', 'sweet_berries',
  'glow_berries', 'cookie', 'pumpkin_pie', 'cake', 'stew', 'soup', 'honey_bottle',
  'dried_kelp', 'chorus_fruit', 'cooked_',
];

export function isFoodItemName(name: string): boolean {
  const n = name.toLowerCase();
  if (n.includes('poisonous') || n.includes('rotten') || n.includes('spider_eye')) return false;
  return FOOD_KEYWORDS.some((k) => n.includes(k));
}

export function isWeaponItemName(name: string): boolean {
  const n = name.toLowerCase();
  return n.includes('sword') || n.includes('_axe') || n.includes('trident') || n.includes('mace');
}

export function isToolItemName(name: string): boolean {
  const n = name.toLowerCase();
  return (
    n.includes('pickaxe') ||
    n.includes('shovel') ||
    n.includes('_axe') ||
    n.includes('hoe') ||
    n.includes('shears')
  );
}

export function isBuildingBlockItemName(name: string): boolean {
  const n = name.toLowerCase();
  return (
    n.includes('planks') ||
    n.includes('cobblestone') ||
    n.includes('stone') ||
    n.includes('dirt') ||
    n.includes('log') ||
    n.includes('wood') ||
    n.includes('brick') ||
    n.includes('sandstone') ||
    n.includes('glass') ||
    n.includes('wool') ||
    n.includes('deepslate') ||
    n.includes('terracotta') ||
    n.includes('concrete')
  );
}
