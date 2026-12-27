import { createRequire } from 'node:module';
import { readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import bedrock, { type Client, type ClientOptions } from 'bedrock-protocol';
import type {
  ConnectionState,
  ConnectionStatus,
  ConnectionTarget,
  EntityInfo,
  InventoryItem,
  PlayerInfo,
  ResolvedTransport,
  StructuredError,
  Vec3,
  WorldSnapshot,
} from '@blockmate/shared-types';
import {
  BEDROCK_ADAPTER_CAPABILITIES,
  computeLookAngles,
  isHazardBlockName,
  isHostileEntityType,
  isNonSolidBlockName,
  type AdapterCapabilities,
  type AdapterEvents,
  type AdapterListener,
  type MinecraftAdapter,
  type MovementInput,
} from '@blockmate/minecraft';
import type { AuthManager } from '@blockmate/authentication';
import { BlockmateError, toStructuredError } from '@blockmate/core';
import type { SubsystemLogger } from '@blockmate/logging';

interface LoosePacket {
  [key: string]: unknown;
}

const DEFAULT_POSITION: Vec3 = { x: 0, y: 64, z: 0 };

// Verified Bedrock InputFlag bit positions (from minecraft-data InputFlag / InputData)
const INPUT_FLAG_JUMPING = 1n << 6n;
const INPUT_FLAG_SNEAKING = 1n << 8n;
const INPUT_FLAG_UP = 1n << 10n;
const INPUT_FLAG_DOWN = 1n << 11n;
const INPUT_FLAG_LEFT = 1n << 12n;
const INPUT_FLAG_RIGHT = 1n << 13n;
const INPUT_FLAG_SPRINTING = 1n << 20n;
const INPUT_FLAG_BLOCK_ACTION = 1n << 35n;

export interface BedrockClientAdapterOptions {
  authManager: AuthManager;
  logger?: SubsystemLogger;
  autoReconnect?: boolean;
  maxReconnectAttempts?: number;
}

export class BedrockClientAdapter implements MinecraftAdapter {
  public readonly capabilities: AdapterCapabilities = { ...BEDROCK_ADAPTER_CAPABILITIES };

  private readonly authManager: AuthManager;
  private readonly logger?: SubsystemLogger;
  private readonly listeners = new Map<keyof AdapterEvents, Set<AdapterListener<never>>>();

  private client: Client | null = null;
  private status: ConnectionStatus = {
    state: 'DISCONNECTED',
    target: null,
    transport: null,
    connectedSince: null,
    reconnectAttempt: 0,
    latencyMs: null,
    error: null,
    spawnConfirmed: false,
    protocolVersion: null,
    movementAuthority: 'unknown',
  };

  private autoReconnect: boolean;
  private maxReconnectAttempts: number;
  private manualDisconnect = false;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private tickTimer: NodeJS.Timeout | null = null;
  private tickCounter = 0n;

  private runtimeEntityId = '0';
  private activeUsername = 'BlockmateBot';
  private position: Vec3 = { ...DEFAULT_POSITION };
  private yaw = 0;
  private pitch = 0;
  private onGround = true;
  private velocityY = 0;
  private groundY = DEFAULT_POSITION.y;
  private serverAuthBlockBreaking = false;
  private pendingBlockActions: Array<{
    action: string;
    position: { x: number; y: number; z: number };
    face: number;
  }> = [];
  private dimension = 'overworld';
  private gameMode = 'survival';
  private timeOfDay = 0;
  private health = 20;
  private maxHealth = 20;
  private hunger = 20;
  private maxHunger = 20;
  private oxygen = 300;
  private selectedSlot = 0;
  private inventory = new Map<number, InventoryItem>();
  private players = new Map<string, PlayerInfo>();
  private entities = new Map<string, EntityInfo>();
  private movement: MovementInput = {};
  private packetsReceived = 0;
  private packetsSent = 0;
  private startGameSeen = false;
  private spawnSeen = false;
  private paiErrorLogged = false;
  private itemNamesByRuntimeId = new Map<number, string>();
  private blockNamesByStateId = new Map<number, string>();
  private loadedDataVersion = '';

  constructor(options: BedrockClientAdapterOptions) {
    this.authManager = options.authManager;
    this.logger = options.logger;
    this.autoReconnect = options.autoReconnect ?? true;
    this.maxReconnectAttempts = options.maxReconnectAttempts ?? 5;
  }

  get transport(): ResolvedTransport | null {
    return this.status.transport;
  }

  setAutoReconnect(enabled: boolean): void {
    this.autoReconnect = enabled;
  }

  on<K extends keyof AdapterEvents>(event: K, listener: AdapterListener<K>): () => void {
    let set = this.listeners.get(event);
    if (!set) {
      set = new Set();
      this.listeners.set(event, set);
    }
    set.add(listener as AdapterListener<never>);
    return () => {
      this.listeners.get(event)?.delete(listener as AdapterListener<never>);
    };
  }

  private emit<K extends keyof AdapterEvents>(event: K, payload: AdapterEvents[K]): void {
    const set = this.listeners.get(event);
    if (!set) return;
    for (const fn of set) {
      try {
        (fn as AdapterListener<K>)(payload);
      } catch {
        // isolate subscriber errors
      }
    }
  }

  private transition(state: ConnectionState, patch: Partial<ConnectionStatus> = {}): void {
    this.status = {
      ...this.status,
      ...patch,
      state,
    };
    this.logger?.info(`Connection state -> ${state}`, {
      target: this.status.target ? `${this.status.target.host}:${this.status.target.port}` : null,
      transport: this.status.transport,
      error: this.status.error?.code,
    });
    this.emit('status', this.getStatus());
  }

  getStatus(): ConnectionStatus {
    return structuredClone(this.status);
  }

  getWorldSnapshot(): WorldSnapshot {
    const timeMod = ((this.timeOfDay % 24000) + 24000) % 24000;
    return {
      connected: this.status.state === 'CONNECTED',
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
      inventory: [...this.inventory.values()].sort((a, b) => a.slot - b.slot),
      nearbyPlayers: [...this.players.values()],
      nearbyEntities: [...this.entities.values()],
      trackedBlockCount: 0,
      updatedAt: Date.now(),
    };
  }

  async connect(target: ConnectionTarget): Promise<void> {
    this.clearReconnectTimer();
    this.manualDisconnect = false;
    await this.cleanupClient();

    this.startGameSeen = false;
    this.spawnSeen = false;
    this.inventory.clear();
    this.players.clear();
    this.entities.clear();
    this.movement = {};
    this.tickCounter = 0n;
    this.velocityY = 0;
    this.groundY = DEFAULT_POSITION.y;
    this.serverAuthBlockBreaking = false;
    this.pendingBlockActions = [];
    this.paiErrorLogged = false;

    this.transition('SERVER_SELECTED', {
      target: structuredClone(target),
      error: null,
      spawnConfirmed: false,
      connectedSince: null,
      movementAuthority: 'unknown',
    });

    const isOffline = Boolean(target.offline);
    const authState = this.authManager.getState();

    // Validate host so invalid placeholder strings like "lan" can never trigger
    // an unhandled dgram DNS lookup error inside nethernet/raknet.
    const cleanHost = (target.host ?? '').trim();
    if (!cleanHost || cleanHost === 'lan') {
      const err: StructuredError = {
        code: 'CONNECTION_FAILED',
        message: 'Invalid server host address. Please rescan LAN or enter the host IPv4 address manually.',
        recoverable: true,
        timestamp: Date.now(),
      };
      this.transition('FAILED', { error: err });
      throw new BlockmateError(err.code, err.message);
    }

    if (!isOffline && !authState.profile) {
      const err: StructuredError = {
        code: 'AUTH_FAILED',
        message: 'Sign in with the bot Microsoft/Xbox account first (Overview), or enable Offline test server mode.',
        recoverable: true,
        timestamp: Date.now(),
      };
      this.transition('FAILED', { error: err });
      throw new BlockmateError(err.code, err.message);
    }

    if (!isOffline) {
      this.transition('AUTHENTICATING');
    }

    const safeUsername = (
      isOffline
        ? (target.username || 'BlockmateBot')
        : (authState.profile?.gamertag || target.username || 'BlockmateBot')
    ).trim() || 'BlockmateBot';
    this.activeUsername = safeUsername;

    const opts: ClientOptions = {
      host: cleanHost,
      port: target.port,
      offline: isOffline,
      username: safeUsername,
      version: target.version || undefined,
      connectTimeout: 12000,
      pingTimeout: target.transport === 'nethernet' ? 8000 : 2500,
      skipPing: target.transport === 'raknet' && Boolean(target.version),
      followPort: true,
      profilesFolder: false,
      conLog: (msg: unknown) => {
        this.logger?.debug(String(msg));
      },
    };

    if (target.transport && target.transport !== 'auto') {
      opts.transport = target.transport;
    }

    if (target.transport === 'nethernet' || target.networkId) {
      const rawNetId = target.networkId ? String(target.networkId).trim() : '';
      let validNetworkId: bigint | undefined;
      if (rawNetId) {
        if (!/^\d+$/.test(rawNetId)) {
          const err: StructuredError = {
            code: 'CONNECTION_FAILED',
            message: `Invalid NetherNet network ID "${rawNetId}". Please click Rescan LAN to rediscover the world.`,
            recoverable: true,
            timestamp: Date.now(),
          };
          this.transition('FAILED', { error: err });
          throw new BlockmateError(err.code, err.message);
        }
        validNetworkId = BigInt(rawNetId);
      }

      opts.transport = 'nethernet';
      opts.nethernet = {
        webrtcBackend: 'werift',
        signalling: 'lan',
        ...(validNetworkId !== undefined ? { networkId: validNetworkId } : {}),
      };
    }

    if (!isOffline) {
      opts.authflow = this.authManager.getAuthflow();
    }

    this.transition('CONNECTING', {
      transport: opts.transport ?? 'raknet',
      protocolVersion: target.version ?? null,
    });

    try {
      const client = bedrock.createClient(opts);
      this.client = client;
      this.attachPacketHandlers(client, { ...target, host: cleanHost });
      // Attach safety error handler to any underlying UDP socket created by nethernet
      const maybeConn = client as unknown as {
        connection?: { nethernet?: { socket?: { on?: (ev: string, fn: (e: Error) => void) => void } } };
      };
      maybeConn.connection?.nethernet?.socket?.on?.('error', (sockErr: Error) => {
        this.logger?.error('Underlying NetherNet socket error', { error: sockErr.message });
        this.transition('FAILED', {
          error: toStructuredError(sockErr, 'CONNECTION_FAILED'),
        });
      });
    } catch (err) {
      const structured = toStructuredError(err, 'CONNECTION_FAILED');
      this.transition('FAILED', { error: structured });
      throw new BlockmateError(structured.code, structured.message, { cause: err });
    }
  }

  private loadMinecraftDataForVersion(version: string): void {
    if (!version || this.loadedDataVersion === version) return;
    this.loadedDataVersion = version;
    try {
      const req = createRequire(import.meta.url);
      let mcDataFn: ((v: string) => {
        items?: Record<string, { name?: string }>;
        blocksByStateId?: Record<string, { name?: string }>;
      }) | null = null;
      const pnpmDir = join(process.cwd(), 'node_modules/.pnpm');
      if (existsSync(pnpmDir)) {
        const entry = readdirSync(pnpmDir).find((n) => n.startsWith('minecraft-data@'));
        if (entry) {
          mcDataFn = req(join(pnpmDir, entry, 'node_modules/minecraft-data'));
        }
      }
      if (!mcDataFn) {
        mcDataFn = req('minecraft-data');
      }
      const data = mcDataFn?.(`bedrock_${version}`);
      if (!data) return;
      if (data.items) {
        for (const [idStr, item] of Object.entries(data.items)) {
          const id = Number(idStr);
          if (Number.isFinite(id) && item?.name && !this.itemNamesByRuntimeId.has(id)) {
            this.itemNamesByRuntimeId.set(id, item.name);
          }
        }
      }
      if (data.blocksByStateId) {
        for (const [stateStr, block] of Object.entries(data.blocksByStateId)) {
          const stateId = Number(stateStr);
          if (Number.isFinite(stateId) && block?.name) {
            this.blockNamesByStateId.set(stateId, block.name);
          }
        }
      }
      this.logger?.info('Loaded Bedrock item/block registry names', {
        version,
        items: this.itemNamesByRuntimeId.size,
        blocks: this.blockNamesByStateId.size,
      });
    } catch (err) {
      this.logger?.debug('Could not load minecraft-data registry names', {
        version,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  private resolveItemName(runtimeId: number): string {
    return this.itemNamesByRuntimeId.get(runtimeId) ?? `item:${runtimeId}`;
  }

  private resolveBlockName(runtimeId: number, fallback?: string): string {
    if (fallback && !fallback.startsWith('block:')) return fallback;
    const known = this.blockNamesByStateId.get(runtimeId);
    return known ? (known.includes(':') ? known : `minecraft:${known}`) : (fallback ?? `block:${runtimeId}`);
  }

  private attachPacketHandlers(client: Client, target: ConnectionTarget): void {
    const anyClient = client as unknown as {
      options?: { transport?: ResolvedTransport; version?: string };
      entityId?: bigint;
      on: (ev: string, fn: (...args: unknown[]) => void) => void;
    };

    client.on('connect_allowed', () => {
      const resolved = anyClient.options?.transport ?? this.status.transport ?? 'raknet';
      this.transition('SPAWNING', {
        transport: resolved,
        protocolVersion: anyClient.options?.version ?? this.status.protocolVersion,
      });
    });

    anyClient.on('start_game', (pkt: unknown) => {
      this.packetsReceived++;
      const p = pkt as LoosePacket;
      this.startGameSeen = true;

      if (p['runtime_entity_id'] !== undefined) {
        this.runtimeEntityId = String(p['runtime_entity_id']);
      } else if (anyClient.entityId !== undefined) {
        this.runtimeEntityId = String(anyClient.entityId);
      }

      const pos = p['player_position'] as Vec3 | undefined;
      if (pos && typeof pos.x === 'number') {
        this.position = { x: pos.x, y: pos.y, z: pos.z };
        this.groundY = pos.y;
      }

      if (typeof p['current_tick'] === 'bigint') {
        this.tickCounter = p['current_tick'];
      } else if (typeof p['current_tick'] === 'number' && Number.isFinite(p['current_tick'])) {
        this.tickCounter = BigInt(Math.max(0, Math.floor(p['current_tick'])));
      }
      this.serverAuthBlockBreaking = Boolean(p['server_authoritative_block_breaking']);
      this.velocityY = 0;
      this.pendingBlockActions = [];

      const rot = p['rotation'] as { x?: number; z?: number } | undefined;
      if (rot) {
        this.pitch = rot.x ?? 0;
        this.yaw = rot.z ?? 0;
      }

      if (typeof p['dimension'] === 'string') {
        this.dimension = p['dimension'];
      }
      if (typeof p['player_gamemode'] === 'string') {
        this.gameMode = p['player_gamemode'];
      }

      const authMode = String(p['movement_authority'] ?? p['authoritative_movement'] ?? '').toLowerCase();
      const movementAuthority: ConnectionStatus['movementAuthority'] = authMode.includes('rewind')
        ? 'server_with_rewind'
        : authMode.includes('server')
          ? 'server'
          : authMode.includes('client')
            ? 'client'
            : 'server';

      const resolvedVersion = anyClient.options?.version ?? this.status.protocolVersion ?? '';
      if (resolvedVersion) this.loadMinecraftDataForVersion(resolvedVersion);

      this.transition('INITIALIZING', {
        movementAuthority,
        protocolVersion: resolvedVersion || this.status.protocolVersion,
        transport: anyClient.options?.transport ?? this.status.transport,
      });
      this.logger?.info('Synced Bedrock start_game state', {
        runtimeEntityId: this.runtimeEntityId,
        currentTick: this.tickCounter.toString(),
        movementAuthority,
        serverAuthBlockBreaking: this.serverAuthBlockBreaking,
        position: this.position,
      });

      this.tryFinalizeSpawn();
    });

    anyClient.on('item_registry', (pkt: unknown) => {
      const p = pkt as LoosePacket;
      const items = p['itemstates'] as Array<{ runtime_id?: number; name?: string }> | undefined;
      if (!Array.isArray(items)) return;
      for (const it of items) {
        if (typeof it.runtime_id === 'number' && typeof it.name === 'string') {
          this.itemNamesByRuntimeId.set(it.runtime_id, it.name.replace(/^minecraft:/, ''));
        }
      }
    });

    anyClient.on('spawn', () => {
      this.spawnSeen = true;
      this.tryFinalizeSpawn();
    });

    anyClient.on('play_status', (pkt: unknown) => {
      this.packetsReceived++;
      const p = pkt as LoosePacket;
      if (p['status'] === 'player_spawn') {
        this.spawnSeen = true;
        this.tryFinalizeSpawn();
      } else if (p['status'] === 'failed_client' || p['status'] === 'failed_spawn') {
        this.transition('FAILED', {
          error: {
            code: p['status'] === 'failed_client' ? 'PROTOCOL_MISMATCH' : 'SPAWN_FAILED',
            message: `Server rejected join with play_status=${String(p['status'])}`,
            recoverable: false,
            timestamp: Date.now(),
          },
        });
      }
    });

    anyClient.on('text', (pkt: unknown) => {
      this.packetsReceived++;
      const p = pkt as LoosePacket;
      const type = String(p['type'] ?? 'chat');
      // Only treat real player chat/whisper messages as conversational input;
      // ignore system, raw, translation, popup, tip, and announcement banners.
      if (type !== 'chat' && type !== 'whisper') return;
      const message = typeof p['message'] === 'string' ? p['message'] : '';
      if (!message) return;
      const sourceName = String(p['source_name'] ?? '').trim();
      const xuid = typeof p['xuid'] === 'string' ? p['xuid'].trim() : undefined;

      // Drop our own echoed chat messages to prevent infinite reply loops / kicks
      const ownXuid = this.authManager.getState().profile?.xuid?.trim();
      const ownGamertag = this.authManager.getState().profile?.gamertag?.trim().toLowerCase();
      if (ownXuid && xuid && xuid === ownXuid) return;
      if (sourceName) {
        const lower = sourceName.toLowerCase();
        if (lower === this.activeUsername.toLowerCase() || (ownGamertag && lower === ownGamertag)) {
          return;
        }
      }

      this.emit('chat', {
        type,
        sourceName,
        message,
        xuid,
        timestamp: Date.now(),
      });
    });

    anyClient.on('set_time', (pkt: unknown) => {
      this.packetsReceived++;
      const p = pkt as LoosePacket;
      if (typeof p['time'] === 'number') {
        this.timeOfDay = p['time'];
        this.emit('time', { timeOfDay: this.timeOfDay });
      }
    });

    anyClient.on('update_attributes', (pkt: unknown) => {
      this.packetsReceived++;
      const p = pkt as LoosePacket;
      if (String(p['runtime_entity_id']) !== this.runtimeEntityId) return;
      const attrs = p['attributes'] as Array<{ name?: string; current?: number; max?: number }> | undefined;
      if (!Array.isArray(attrs)) return;

      const patch: { health?: number; maxHealth?: number; hunger?: number; maxHunger?: number } = {};
      for (const a of attrs) {
        if (a.name === 'minecraft:health') {
          if (typeof a.current === 'number') { this.health = a.current; patch.health = a.current; }
          if (typeof a.max === 'number') { this.maxHealth = a.max; patch.maxHealth = a.max; }
        } else if (a.name === 'minecraft:player.hunger') {
          if (typeof a.current === 'number') { this.hunger = a.current; patch.hunger = a.current; }
          if (typeof a.max === 'number') { this.maxHunger = a.max; patch.maxHunger = a.max; }
        }
      }
      if (Object.keys(patch).length > 0) this.emit('vitals', patch);
    });

    anyClient.on('add_player', (pkt: unknown) => {
      this.packetsReceived++;
      const p = pkt as LoosePacket;
      const runtimeId = String(p['runtime_id'] ?? p['runtime_entity_id'] ?? '');
      if (!runtimeId || runtimeId === this.runtimeEntityId) return;
      const pos = (p['position'] as Vec3 | undefined) ?? { x: 0, y: 0, z: 0 };
      const info: PlayerInfo = {
        runtimeId,
        uniqueId: p['unique_id'] !== undefined ? String(p['unique_id']) : undefined,
        username: String(p['username'] ?? 'Player'),
        uuid: typeof p['uuid'] === 'string' ? p['uuid'] : undefined,
        position: { x: pos.x, y: pos.y, z: pos.z },
        yaw: typeof p['yaw'] === 'number' ? p['yaw'] : 0,
        pitch: typeof p['pitch'] === 'number' ? p['pitch'] : 0,
        lastSeenAt: Date.now(),
      };
      this.players.set(runtimeId, info);
      this.emit('playerAdd', info);
    });

    anyClient.on('move_player', (pkt: unknown) => {
      this.packetsReceived++;
      const p = pkt as LoosePacket;
      const runtimeId = String(p['runtime_id'] ?? '');
      const pos = p['position'] as Vec3 | undefined;
      if (!pos) return;
      const yaw = typeof p['yaw'] === 'number' ? p['yaw'] : 0;
      const pitch = typeof p['pitch'] === 'number' ? p['pitch'] : 0;
      const onGround = Boolean(p['on_ground']);

      if (runtimeId === this.runtimeEntityId) {
        this.position = { x: pos.x, y: pos.y, z: pos.z };
        this.yaw = yaw;
        this.pitch = pitch;
        this.onGround = onGround;
        this.velocityY = 0;
        if (onGround) this.groundY = pos.y;
        this.emit('position', { position: { ...this.position }, yaw, pitch, onGround });
        return;
      }

      const player = this.players.get(runtimeId);
      if (player) {
        player.position = { x: pos.x, y: pos.y, z: pos.z };
        player.yaw = yaw;
        player.pitch = pitch;
        player.lastSeenAt = Date.now();
        this.emit('playerUpdate', { runtimeId, position: player.position, yaw, pitch });
      }
    });

    anyClient.on('add_entity', (pkt: unknown) => {
      this.packetsReceived++;
      const p = pkt as LoosePacket;
      const runtimeId = String(p['runtime_entity_id'] ?? '');
      if (!runtimeId) return;
      const type = String(p['entity_type'] ?? 'unknown');
      const pos = (p['position'] as Vec3 | undefined) ?? { x: 0, y: 0, z: 0 };
      const entity: EntityInfo = {
        runtimeId,
        uniqueId: p['unique_id'] !== undefined ? String(p['unique_id']) : undefined,
        type,
        position: { x: pos.x, y: pos.y, z: pos.z },
        yaw: typeof p['yaw'] === 'number' ? p['yaw'] : 0,
        pitch: typeof p['pitch'] === 'number' ? p['pitch'] : 0,
        isHostile: isHostileEntityType(type),
        isPlayer: false,
        lastSeenAt: Date.now(),
      };
      this.entities.set(runtimeId, entity);
      this.emit('entityAdd', entity);
    });

    anyClient.on('correct_player_move_prediction', (pkt: unknown) => {
      this.packetsReceived++;
      const p = pkt as LoosePacket;
      const pos = p['position'] as Vec3 | undefined;
      const delta = p['delta'] as Vec3 | undefined;
      if (pos && typeof pos.x === 'number') {
        this.position = { x: pos.x, y: pos.y, z: pos.z };
        this.onGround = Boolean(p['on_ground']);
        this.velocityY = delta && typeof delta.y === 'number' ? delta.y : 0;
        if (this.onGround) this.groundY = pos.y;
        if (typeof p['tick'] === 'bigint' && p['tick'] > this.tickCounter) {
          this.tickCounter = p['tick'];
        }
        this.emit('position', { position: { ...this.position }, yaw: this.yaw, pitch: this.pitch, onGround: this.onGround });
      }
    });

    anyClient.on('move_entity_delta', (pkt: unknown) => {
      this.packetsReceived++;
      const p = pkt as LoosePacket;
      const runtimeId = String(p['runtime_entity_id'] ?? '');
      if (!runtimeId) return;
      const targetEntity = this.entities.get(runtimeId) ?? this.players.get(runtimeId);
      if (!targetEntity) return;
      const nextPos = {
        x: typeof p['x'] === 'number' ? p['x'] : targetEntity.position.x,
        y: typeof p['y'] === 'number' ? p['y'] : targetEntity.position.y,
        z: typeof p['z'] === 'number' ? p['z'] : targetEntity.position.z,
      };
      targetEntity.position = nextPos;
      targetEntity.lastSeenAt = Date.now();
      if (this.players.has(runtimeId)) {
        this.emit('playerUpdate', { runtimeId, position: nextPos });
      } else {
        this.emit('entityUpdate', { runtimeId, position: nextPos });
      }
    });

    anyClient.on('move_entity', (pkt: unknown) => {
      this.packetsReceived++;
      const p = pkt as LoosePacket;
      const runtimeId = String(p['runtime_entity_id'] ?? '');
      const pos = p['position'] as Vec3 | undefined;
      if (!pos) return;
      const entity = this.entities.get(runtimeId);
      if (entity) {
        entity.position = { x: pos.x, y: pos.y, z: pos.z };
        entity.lastSeenAt = Date.now();
        this.emit('entityUpdate', { runtimeId, position: entity.position });
      }
    });

    anyClient.on('remove_entity', (pkt: unknown) => {
      this.packetsReceived++;
      const p = pkt as LoosePacket;
      const id = String(p['entity_id_self'] ?? p['runtime_entity_id'] ?? '');
      if (this.entities.delete(id)) {
        this.emit('entityRemove', { runtimeId: id });
      }
      if (this.players.delete(id)) {
        this.emit('playerRemove', { runtimeId: id });
      }
    });

    anyClient.on('update_block', (pkt: unknown) => {
      this.packetsReceived++;
      const p = pkt as LoosePacket;
      const pos = p['position'] as Vec3 | undefined;
      if (!pos) return;
      const runtimeId = typeof p['block_runtime_id'] === 'number' ? p['block_runtime_id'] : 0;
      const rawName = typeof p['block_name'] === 'string' ? p['block_name'] : undefined;
      const name = this.resolveBlockName(runtimeId, rawName);
      this.emit('blockUpdate', {
        position: { x: Math.floor(pos.x), y: Math.floor(pos.y), z: Math.floor(pos.z) },
        name,
        runtimeId,
        solid: !isNonSolidBlockName(name),
        hazard: isHazardBlockName(name),
      });
    });

    anyClient.on('inventory_content', (pkt: unknown) => {
      this.packetsReceived++;
      const p = pkt as LoosePacket;
      if (p['window_id'] !== 'inventory' && p['window_id'] !== 0) return;
      const items = p['input'] as Array<{ network_id?: number; count?: number; metadata?: number }> | undefined;
      if (!Array.isArray(items)) return;
      this.inventory.clear();
      items.forEach((it, slot) => {
        if (it && (it.network_id ?? 0) !== 0 && (it.count ?? 0) > 0) {
          const rid = it.network_id ?? 0;
          this.inventory.set(slot, {
            slot,
            runtimeId: rid,
            name: this.resolveItemName(rid),
            count: it.count ?? 1,
            damage: it.metadata,
          });
        }
      });
      this.emit('inventory', { items: [...this.inventory.values()], selectedSlot: this.selectedSlot });
    });

    anyClient.on('inventory_slot', (pkt: unknown) => {
      this.packetsReceived++;
      const p = pkt as LoosePacket;
      if (p['window_id'] !== 'inventory' && p['window_id'] !== 0) return;
      const slot = typeof p['slot'] === 'number' ? p['slot'] : -1;
      const item = p['item'] as { network_id?: number; count?: number; metadata?: number } | undefined;
      if (slot < 0) return;
      if (!item || (item.network_id ?? 0) === 0 || (item.count ?? 0) <= 0) {
        this.inventory.delete(slot);
      } else {
        const rid = item.network_id ?? 0;
        this.inventory.set(slot, {
          slot,
          runtimeId: rid,
          name: this.resolveItemName(rid),
          count: item.count ?? 1,
          damage: item.metadata,
        });
      }
      this.emit('inventory', { items: [...this.inventory.values()], selectedSlot: this.selectedSlot });
    });

    anyClient.on('disconnect', (pkt: unknown) => {
      const p = pkt as LoosePacket;
      const reason = typeof p['message'] === 'string' && p['message'].length > 0 ? p['message'] : 'Server disconnected';
      this.logger?.warn('Disconnected by Bedrock server', { reason });
      this.handleUnexpectedClose(target, reason);
    });

    anyClient.on('error', (err: unknown) => {
      const structured = toStructuredError(err, 'CONNECTION_FAILED');
      this.logger?.error('Bedrock client error', { code: structured.code, message: structured.message });
      this.emit('error', {
        code: structured.code,
        message: structured.message,
        recoverable: structured.recoverable,
      });
      if (this.status.state !== 'CONNECTED') {
        this.transition('FAILED', { error: structured });
      }
    });

    anyClient.on('close', () => {
      this.stopTickLoop();
      if (this.manualDisconnect) {
        this.transition('DISCONNECTED', {
          spawnConfirmed: false,
          connectedSince: null,
          reconnectAttempt: 0,
        });
        this.emit('disconnect', { reason: 'User disconnected', expected: true });
      } else if (this.status.state !== 'FAILED') {
        this.handleUnexpectedClose(target, 'Connection closed');
      }
    });
  }

  private tryFinalizeSpawn(): void {
    if (this.status.state === 'CONNECTED') return;
    if (!this.startGameSeen && !this.spawnSeen) return;
    if (!this.spawnSeen) return;

    this.transition('CONNECTED', {
      connectedSince: Date.now(),
      reconnectAttempt: 0,
      spawnConfirmed: true,
      error: null,
    });
    this.startTickLoop();
    this.emit('spawn', {
      position: { ...this.position },
      dimension: this.dimension,
      gameMode: this.gameMode,
      runtimeEntityId: this.runtimeEntityId,
    });
  }

  private handleUnexpectedClose(target: ConnectionTarget, reason: string): void {
    this.stopTickLoop();
    this.emit('disconnect', { reason, expected: false });

    const error: StructuredError = {
      code: 'CONNECTION_LOST',
      message: reason,
      recoverable: this.autoReconnect,
      timestamp: Date.now(),
    };

    if (
      !this.manualDisconnect &&
      this.autoReconnect &&
      this.status.reconnectAttempt < this.maxReconnectAttempts
    ) {
      const attempt = this.status.reconnectAttempt + 1;
      const delayMs = Math.min(30000, 1500 * Math.pow(2, attempt - 1));
      this.transition('RECONNECTING', {
        reconnectAttempt: attempt,
        spawnConfirmed: false,
        connectedSince: null,
        error,
      });
      this.clearReconnectTimer();
      this.reconnectTimer = setTimeout(() => {
        if (!this.manualDisconnect) {
          void this.connect(target).catch(() => undefined);
        }
      }, delayMs);
      this.reconnectTimer.unref?.();
    } else {
      this.transition('FAILED', {
        spawnConfirmed: false,
        connectedSince: null,
        error,
      });
    }
  }

  private startTickLoop(): void {
    this.stopTickLoop();
    // 20 Hz lightweight tick loop only when connected
    this.tickTimer = setInterval(() => {
      if (!this.client || this.status.state !== 'CONNECTED') return;
      this.tickCounter++;

      const moveZ = (this.movement.forward ? 1 : 0) - (this.movement.backward ? 1 : 0);
      const moveX = (this.movement.right ? 1 : 0) - (this.movement.left ? 1 : 0);

      if (this.movement.yaw !== undefined) this.yaw = this.movement.yaw;
      if (this.movement.pitch !== undefined) this.pitch = this.movement.pitch;

      const prevPos = this.position;
      let nextX = this.position.x;
      let nextY = this.position.y;
      let nextZ = this.position.z;

      if (moveZ !== 0 || moveX !== 0) {
        const speed = this.movement.sprint ? 0.28 : this.movement.sneak ? 0.09 : 0.21;
        const rad = (this.yaw * Math.PI) / 180;
        const fx = -Math.sin(rad);
        const fz = Math.cos(rad);
        const rx = Math.cos(rad);
        const rz = Math.sin(rad);
        nextX += (fx * moveZ + rx * moveX) * speed;
        nextZ += (fz * moveZ + rz * moveX) * speed;
      }

      // Simple client-side jump & gravity arc so server-authoritative Bedrock
      // receives realistic vertical deltas instead of hovering after a jump.
      if (this.movement.jump && this.onGround) {
        this.velocityY = 0.42;
        this.onGround = false;
      }
      if (!this.onGround) {
        nextY += this.velocityY;
        this.velocityY = (this.velocityY - 0.08) * 0.98;
        if (nextY <= this.groundY) {
          nextY = this.groundY;
          this.velocityY = 0;
          this.onGround = true;
        }
      }

      this.position = { x: nextX, y: nextY, z: nextZ };

      const delta = {
        x: this.position.x - prevPos.x,
        y: this.position.y - prevPos.y,
        z: this.position.z - prevPos.z,
      };

      const yawRad = (this.yaw * Math.PI) / 180;
      const pitchRad = (this.pitch * Math.PI) / 180;
      const cameraOrientation = {
        x: -Math.cos(pitchRad) * Math.sin(yawRad),
        y: -Math.sin(pitchRad),
        z: Math.cos(pitchRad) * Math.cos(yawRad),
      };

      if (this.status.movementAuthority === 'client') {
        try {
          this.client.queue('move_player', {
            runtime_id: Number(this.runtimeEntityId) || 0,
            position: this.position,
            pitch: this.pitch,
            yaw: this.yaw,
            head_yaw: this.yaw,
            mode: 'normal',
            on_ground: this.onGround,
            ridden_runtime_id: 0,
            tick: this.tickCounter,
          });
          this.packetsSent++;
        } catch (err) {
          if (!this.paiErrorLogged) {
            this.paiErrorLogged = true;
            this.logger?.warn('move_player serialization failed', {
              error: err instanceof Error ? err.message : String(err),
            });
          }
        }
      } else {
        const anyClient = this.client as unknown as {
          options?: { version?: string };
          versionGreaterThanOrEqualTo?: (v: string) => boolean;
        };
        const version = anyClient.options?.version ?? this.status.protocolVersion ?? '';
        const usesInputArray =
          typeof anyClient.versionGreaterThanOrEqualTo === 'function'
            ? anyClient.versionGreaterThanOrEqualTo('1.26.40')
            : version === '1.26.40' ||
              version === '1.26.45' ||
              version === '1.26.51' ||
              version === '1.26.60' ||
              version === '1.26.70';

        const blockActions = this.pendingBlockActions.length > 0 ? this.pendingBlockActions.splice(0) : undefined;

        let inputData: unknown;
        if (usesInputArray) {
          const arr: string[] = [];
          if (this.movement.forward) arr.push('up');
          if (this.movement.backward) arr.push('down');
          if (this.movement.left) arr.push('left');
          if (this.movement.right) arr.push('right');
          if (this.movement.jump) arr.push('jumping', 'jump_current_raw');
          if (this.movement.sneak) arr.push('sneaking', 'sneak_current_raw');
          if (this.movement.sprint) arr.push('sprinting');
          if (blockActions) arr.push('block_action');
          inputData = arr;
        } else {
          let flags = 0n;
          if (this.movement.forward) flags |= INPUT_FLAG_UP;
          if (this.movement.backward) flags |= INPUT_FLAG_DOWN;
          if (this.movement.left) flags |= INPUT_FLAG_LEFT;
          if (this.movement.right) flags |= INPUT_FLAG_RIGHT;
          if (this.movement.jump) flags |= INPUT_FLAG_JUMPING;
          if (this.movement.sneak) flags |= INPUT_FLAG_SNEAKING;
          if (this.movement.sprint) flags |= INPUT_FLAG_SPRINTING;
          if (blockActions) flags |= INPUT_FLAG_BLOCK_ACTION;
          inputData = { _value: flags };
        }

        try {
          this.client.queue('player_auth_input', {
            pitch: this.pitch,
            yaw: this.yaw,
            position: this.position,
            move_vector: { x: moveX, z: moveZ },
            head_yaw: this.yaw,
            input_data: inputData,
            input_mode: 'mouse',
            play_mode: 'screen',
            interaction_model: 'touch',
            interact_rotation: { x: this.pitch, z: this.yaw },
            tick: this.tickCounter,
            delta,
            ...(blockActions ? { block_action: blockActions } : {}),
            analogue_move_vector: { x: moveX, z: moveZ },
            camera_orientation: cameraOrientation,
            raw_move_vector: { x: moveX, z: moveZ },
          });
          this.packetsSent++;
        } catch (err) {
          if (!this.paiErrorLogged) {
            this.paiErrorLogged = true;
            this.logger?.error('player_auth_input serialization failed — bot movement blocked!', {
              version,
              usesInputArray,
              error: err instanceof Error ? err.message : String(err),
            });
          }
        }
      }

      if (this.tickCounter % 20n === 0n) {
        this.emit('packetStats', { received: this.packetsReceived, sent: this.packetsSent });
      }
    }, 50);
    this.tickTimer.unref?.();
  }

  private stopTickLoop(): void {
    if (this.tickTimer) {
      clearInterval(this.tickTimer);
      this.tickTimer = null;
    }
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private async cleanupClient(): Promise<void> {
    this.stopTickLoop();
    const existing = this.client;
    this.client = null;
    if (existing) {
      try {
        existing.disconnect();
      } catch {
        try {
          existing.close();
        } catch {
          // ignore
        }
      }
    }
  }

  async disconnect(reason = 'Disconnected by user'): Promise<void> {
    this.manualDisconnect = true;
    this.clearReconnectTimer();
    await this.cleanupClient();
    this.transition('DISCONNECTED', {
      spawnConfirmed: false,
      connectedSince: null,
      reconnectAttempt: 0,
      error: null,
    });
    this.emit('disconnect', { reason, expected: true });
  }

  async sendChat(message: string): Promise<void> {
    if (!this.client || this.status.state !== 'CONNECTED') {
      throw new BlockmateError('CONNECTION_LOST', 'Cannot send chat while disconnected');
    }
    // Strip newlines and control characters that cause Bedrock servers to kick the client.
    const clean = message
      .replace(/[\r\n\t]+/g, ' ')
      .replace(/[\x00-\x1F\x7F]/g, '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 230);
    if (!clean) return;

    const anyClient = this.client as unknown as {
      options?: { version?: string; offline?: boolean };
      versionGreaterThanOrEqualTo?: (v: string) => boolean;
      write: (name: string, params: Record<string, unknown>) => void;
    };
    const isOffline = Boolean(anyClient.options?.offline ?? this.status.target?.offline);
    const profile = this.authManager.getState().profile;
    const sourceName = isOffline
      ? this.activeUsername
      : (profile?.gamertag || this.activeUsername);
    const xuid = isOffline ? '' : (profile?.xuid ?? '');
    const version = anyClient.options?.version ?? this.status.protocolVersion ?? '';

    const hasModernText =
      typeof anyClient.versionGreaterThanOrEqualTo === 'function'
        ? anyClient.versionGreaterThanOrEqualTo('1.21.130')
        : version.startsWith('1.26.') || version === '1.21.130';
    const isTransitional130 = version === '1.21.130';

    const payload: Record<string, unknown> = hasModernText
      ? {
          needs_translation: false,
          category: 'authored',
          ...(isTransitional130
            ? { chat: 'chat', whisper: 'whisper', announcement: 'announcement' }
            : {}),
          type: 'chat',
          source_name: sourceName,
          message: clean,
          xuid,
          platform_chat_id: '',
          has_filtered_message: false,
        }
      : {
          type: 'chat',
          needs_translation: false,
          source_name: sourceName,
          message: clean,
          xuid,
          platform_chat_id: '',
          filtered_message: '',
        };

    try {
      this.client.queue('text', payload);
      this.packetsSent++;
      this.logger?.debug('Sent Bedrock chat packet', {
        version,
        modernText: hasModernText,
        sourceName,
        length: clean.length,
      });
    } catch (err) {
      this.logger?.error('Failed to send Bedrock chat packet', {
        version,
        error: err instanceof Error ? err.message : String(err),
      });
      throw new BlockmateError('CONNECTION_FAILED', `Failed to send chat packet: ${err instanceof Error ? err.message : String(err)}`, {
        cause: err,
      });
    }
  }

  setMovement(input: MovementInput): void {
    this.movement = { ...this.movement, ...input };
    if (input.yaw !== undefined) this.yaw = input.yaw;
    if (input.pitch !== undefined) this.pitch = input.pitch;
  }

  setPosition(pos: Vec3, yaw: number, pitch: number, onGround = true): void {
    this.position = { ...pos };
    this.yaw = yaw;
    this.pitch = pitch;
    this.onGround = onGround;
    this.emit('position', { position: { ...this.position }, yaw, pitch, onGround });
  }

  lookAt(target: Vec3): void {
    const angles = computeLookAngles(this.position, target);
    this.yaw = angles.yaw;
    this.pitch = angles.pitch;
  }

  stopMovement(): void {
    this.movement = { yaw: this.yaw, pitch: this.pitch };
  }

  private hasVersionAtLeast(target: string): boolean {
    const anyClient = this.client as unknown as {
      options?: { version?: string };
      versionGreaterThanOrEqualTo?: (v: string) => boolean;
    };
    if (typeof anyClient?.versionGreaterThanOrEqualTo === 'function') {
      return anyClient.versionGreaterThanOrEqualTo(target);
    }
    const version = anyClient?.options?.version ?? this.status.protocolVersion ?? '';
    return version >= target;
  }

  private getHeldItemPayload(): { network_id: number; count?: number } {
    const held = this.inventory.get(this.selectedSlot);
    if (!held || held.count <= 0) return { network_id: 0 };
    return { network_id: held.runtimeId, count: held.count };
  }

  async swingArm(): Promise<void> {
    if (!this.client || this.status.state !== 'CONNECTED') return;
    const modernAnimate = this.hasVersionAtLeast('1.21.130');
    const hasHand = this.hasVersionAtLeast('1.26.70');
    try {
      this.client.queue('animate', {
        action_id: 'swing_arm',
        runtime_entity_id: BigInt(this.runtimeEntityId || '0'),
        data: 0,
        ...(modernAnimate ? { has_swing_source: false } : {}),
        ...(hasHand ? { hand: 'main_hand' } : {}),
      });
      this.packetsSent++;
    } catch (err) {
      this.logger?.warn('swingArm packet failed', {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  async attackEntity(runtimeId: string): Promise<boolean> {
    if (!this.client || this.status.state !== 'CONNECTED') return false;
    const entity = this.entities.get(runtimeId) ?? this.players.get(runtimeId);
    if (entity) this.lookAt(entity.position);
    await this.swingArm();
    try {
      this.client.queue('inventory_transaction', {
        transaction: {
          legacy: { legacy_request_id: 0 },
          transaction_type: 'item_use_on_entity',
          actions: [],
          transaction_data: {
            entity_runtime_id: BigInt(runtimeId),
            action_type: 'attack',
            hotbar_slot: this.selectedSlot,
            held_item: this.getHeldItemPayload(),
            player_pos: this.position,
            click_pos: entity?.position ?? this.position,
          },
        },
      });
      this.packetsSent++;
      return true;
    } catch (err) {
      this.logger?.warn('attackEntity packet failed', {
        runtimeId,
        error: err instanceof Error ? err.message : String(err),
      });
      return false;
    }
  }

  async breakBlock(pos: Vec3, face = 1): Promise<boolean> {
    if (!this.client || this.status.state !== 'CONNECTED') return false;
    const bp = { x: Math.floor(pos.x), y: Math.floor(pos.y), z: Math.floor(pos.z) };
    this.lookAt(pos);
    try {
      if (this.serverAuthBlockBreaking && this.status.movementAuthority !== 'client') {
        this.pendingBlockActions.push({ action: 'start_break', position: bp, face });
      } else {
        this.client.queue('player_action', {
          runtime_entity_id: BigInt(this.runtimeEntityId || '0'),
          action: 'start_break',
          position: bp,
          result_position: bp,
          face,
        });
        this.packetsSent++;
      }
      await this.swingArm();
      return true;
    } catch (err) {
      this.logger?.warn('breakBlock packet failed', {
        error: err instanceof Error ? err.message : String(err),
      });
      return false;
    }
  }

  async placeBlock(pos: Vec3, face = 1): Promise<boolean> {
    if (!this.client || this.status.state !== 'CONNECTED') return false;
    this.lookAt(pos);
    const hasHand = this.hasVersionAtLeast('1.26.70');
    const hasCooldown = this.hasVersionAtLeast('1.26.30');
    try {
      this.client.queue('inventory_transaction', {
        transaction: {
          legacy: { legacy_request_id: 0 },
          transaction_type: 'item_use',
          actions: [],
          transaction_data: {
            action_type: 'click_block',
            trigger_type: 'player_input',
            block_position: { x: Math.floor(pos.x), y: Math.floor(pos.y), z: Math.floor(pos.z) },
            face,
            hotbar_slot: this.selectedSlot,
            ...(hasHand ? { hand: 'main_hand' } : {}),
            held_item: this.getHeldItemPayload(),
            player_pos: this.position,
            click_pos: { x: 0.5, y: 0.5, z: 0.5 },
            block_runtime_id: 0,
            client_prediction: 'success',
            ...(hasCooldown ? { client_cooldown_state: 'off' } : {}),
          },
        },
      });
      this.packetsSent++;
      return true;
    } catch (err) {
      this.logger?.warn('placeBlock packet failed', {
        error: err instanceof Error ? err.message : String(err),
      });
      return false;
    }
  }

  async interactBlock(pos: Vec3, face = 1): Promise<boolean> {
    return this.placeBlock(pos, face);
  }

  async finishBreakBlock(pos: Vec3, face = 1): Promise<boolean> {
    if (!this.client || this.status.state !== 'CONNECTED') return false;
    const bp = { x: Math.floor(pos.x), y: Math.floor(pos.y), z: Math.floor(pos.z) };
    const hasHand = this.hasVersionAtLeast('1.26.70');
    const hasCooldown = this.hasVersionAtLeast('1.26.30');
    try {
      if (this.serverAuthBlockBreaking && this.status.movementAuthority !== 'client') {
        this.pendingBlockActions.push({ action: 'stop_break', position: bp, face });
      } else {
        this.client.queue('player_action', {
          runtime_entity_id: BigInt(this.runtimeEntityId || '0'),
          action: 'stop_break',
          position: bp,
          result_position: bp,
          face,
        });
        this.packetsSent++;
      }
      this.client.queue('inventory_transaction', {
        transaction: {
          legacy: { legacy_request_id: 0 },
          transaction_type: 'item_use',
          actions: [],
          transaction_data: {
            action_type: 'break_block',
            trigger_type: 'player_input',
            block_position: bp,
            face,
            hotbar_slot: this.selectedSlot,
            ...(hasHand ? { hand: 'main_hand' } : {}),
            held_item: this.getHeldItemPayload(),
            player_pos: this.position,
            click_pos: { x: 0.5, y: 0.5, z: 0.5 },
            block_runtime_id: 0,
            client_prediction: 'success',
            ...(hasCooldown ? { client_cooldown_state: 'off' } : {}),
          },
        },
      });
      this.packetsSent++;
      return true;
    } catch (err) {
      this.logger?.warn('finishBreakBlock packet failed', {
        error: err instanceof Error ? err.message : String(err),
      });
      return false;
    }
  }

  async interactEntity(runtimeId: string): Promise<boolean> {
    if (!this.client || this.status.state !== 'CONNECTED') return false;
    const entity = this.entities.get(runtimeId) ?? this.players.get(runtimeId);
    if (entity) this.lookAt(entity.position);
    try {
      this.client.queue('inventory_transaction', {
        transaction: {
          legacy: { legacy_request_id: 0 },
          transaction_type: 'item_use_on_entity',
          actions: [],
          transaction_data: {
            entity_runtime_id: BigInt(runtimeId),
            action_type: 'interact',
            hotbar_slot: this.selectedSlot,
            held_item: this.getHeldItemPayload(),
            player_pos: this.position,
            click_pos: entity?.position ?? this.position,
          },
        },
      });
      this.packetsSent++;
      return true;
    } catch (err) {
      this.logger?.warn('interactEntity packet failed', {
        runtimeId,
        error: err instanceof Error ? err.message : String(err),
      });
      return false;
    }
  }

  async useHeldItem(): Promise<boolean> {
    if (!this.client || this.status.state !== 'CONNECTED') return false;
    const hasHand = this.hasVersionAtLeast('1.26.70');
    const hasCooldown = this.hasVersionAtLeast('1.26.30');
    try {
      this.client.queue('inventory_transaction', {
        transaction: {
          legacy: { legacy_request_id: 0 },
          transaction_type: 'item_use',
          actions: [],
          transaction_data: {
            action_type: 'click_air',
            trigger_type: 'player_input',
            block_position: { x: 0, y: 0, z: 0 },
            face: 255,
            hotbar_slot: this.selectedSlot,
            ...(hasHand ? { hand: 'main_hand' } : {}),
            held_item: this.getHeldItemPayload(),
            player_pos: this.position,
            click_pos: { x: 0, y: 0, z: 0 },
            block_runtime_id: 0,
            client_prediction: 'success',
            ...(hasCooldown ? { client_cooldown_state: 'off' } : {}),
          },
        },
      });
      this.packetsSent++;
      return true;
    } catch (err) {
      this.logger?.warn('useHeldItem packet failed', {
        error: err instanceof Error ? err.message : String(err),
      });
      return false;
    }
  }

  async dropHeldItem(count = 1): Promise<boolean> {
    if (!this.client || this.status.state !== 'CONNECTED') return false;
    const held = this.inventory.get(this.selectedSlot);
    if (!held || held.count <= 0) return false;
    const dropCount = Math.min(Math.max(1, count), held.count);
    try {
      this.client.queue('inventory_transaction', {
        transaction: {
          legacy: { legacy_request_id: 0 },
          transaction_type: 'normal',
          actions: [
            {
              source_type: 'world_interaction',
              flags: 0,
              inventory_id: undefined,
              slot: 0,
              old_item: { network_id: 0 },
              new_item: { network_id: held.runtimeId, count: dropCount },
            },
            {
              source_type: 'container',
              inventory_id: 'inventory',
              slot: this.selectedSlot,
              old_item: { network_id: held.runtimeId, count: held.count },
              new_item:
                held.count - dropCount > 0
                  ? { network_id: held.runtimeId, count: held.count - dropCount }
                  : { network_id: 0 },
            },
          ],
        },
      });
      this.packetsSent++;
      return true;
    } catch (err) {
      this.logger?.warn('dropHeldItem packet failed', {
        error: err instanceof Error ? err.message : String(err),
      });
      return false;
    }
  }

  async selectHotbarSlot(slot: number): Promise<boolean> {
    if (!this.client || this.status.state !== 'CONNECTED') return false;
    if (slot < 0 || slot > 8) return false;
    this.selectedSlot = slot;
    const held = this.inventory.get(slot);
    try {
      this.client.queue('mob_equipment', {
        runtime_entity_id: BigInt(this.runtimeEntityId || '0'),
        item: held ? { network_id: held.runtimeId, count: held.count } : { network_id: 0 },
        slot,
        selected_slot: slot,
        window_id: 'inventory',
      });
      this.packetsSent++;
      return true;
    } catch {
      return false;
    }
  }
}
