import dgram, { type RemoteInfo, type Socket } from 'node:dgram';
import { networkInterfaces } from 'node:os';
import { randomBytes } from 'node:crypto';
import type { DiscoveredServer } from '@blockmate/shared-types';
import type { SubsystemLogger } from '@blockmate/logging';

// RakNet protocol constants
export const RAKNET_DEFAULT_PORT = 19132;
export const RAKNET_DEFAULT_PORT_V6 = 19133;
export const NETHERNET_LAN_PORT = 7551;

const RAKNET_UNCONNECTED_PING = 0x01;
const RAKNET_UNCONNECTED_PONG = 0x1c;
const RAKNET_MAGIC = Buffer.from('00ffff00fefefefefdfdfdfd12345678', 'hex');

const GAMEMODE_MAP: Record<string, string> = {
  '0': 'Survival',
  '1': 'Creative',
  '2': 'Adventure',
  '3': 'Spectator',
  survival: 'Survival',
  creative: 'Creative',
  adventure: 'Adventure',
  spectator: 'Spectator',
};

/**
 * Builds a genuine RakNet Unconnected Ping (0x01) datagram.
 */
export function buildRakNetPing(timestampMs: bigint = BigInt(Date.now()), clientGuid?: bigint): Buffer {
  const buf = Buffer.alloc(1 + 8 + 16 + 8);
  buf.writeUInt8(RAKNET_UNCONNECTED_PING, 0);
  buf.writeBigInt64BE(timestampMs, 1);
  RAKNET_MAGIC.copy(buf, 9);
  if (clientGuid !== undefined) {
    buf.writeBigUInt64BE(clientGuid, 25);
  } else {
    randomBytes(8).copy(buf, 25);
  }
  return buf;
}

/**
 * Parses a genuine RakNet Unconnected Pong (0x1c) packet into a DiscoveredServer.
 */
export function parseRakNetPong(buffer: Buffer, rinfo: RemoteInfo, now = Date.now()): DiscoveredServer | null {
  if (buffer.length < 35) return null;
  if (buffer.readUInt8(0) !== RAKNET_UNCONNECTED_PONG) return null;

  const magicSlice = buffer.subarray(17, 33);
  if (!magicSlice.equals(RAKNET_MAGIC)) return null;

  const sentTime = Number(buffer.readBigInt64BE(1));
  const latencyMs = sentTime > 0 && now >= sentTime && now - sentTime < 15000 ? now - sentTime : undefined;

  const strLen = buffer.readUInt16BE(33);
  if (35 + strLen > buffer.length) return null;
  const rawMotd = buffer.subarray(35, 35 + strLen).toString('utf8');
  const parts = rawMotd.split(';');
  if (parts.length < 6) return null;

  const editionRaw = parts[0] === 'MCEE' ? 'MCEE' : 'MCPE';
  const name = (parts[1] ?? 'Bedrock World').replace(/§./g, '').trim() || 'Bedrock World';
  const protocolVersion = Number.parseInt(parts[2] ?? '', 10);
  const version = parts[3] || undefined;
  const playerCount = Number.parseInt(parts[4] ?? '', 10);
  const maxPlayers = Number.parseInt(parts[5] ?? '', 10);
  const serverId = parts[6] || undefined;
  const subMotd = parts[7] ? parts[7].replace(/§./g, '').trim() : undefined;
  const gameModeRaw = parts[8]?.toLowerCase();
  const portV4 = Number.parseInt(parts[10] ?? '', 10);

  const port = Number.isFinite(portV4) && portV4 > 0 && portV4 < 65536 ? portV4 : rinfo.port;

  return {
    id: `raknet:${rinfo.address}:${port}`,
    name,
    subMotd,
    host: rinfo.address,
    port,
    edition: editionRaw,
    protocolVersion: Number.isFinite(protocolVersion) ? protocolVersion : undefined,
    version,
    playerCount: Number.isFinite(playerCount) ? playerCount : undefined,
    maxPlayers: Number.isFinite(maxPlayers) ? maxPlayers : undefined,
    gameMode: gameModeRaw ? (GAMEMODE_MAP[gameModeRaw] ?? parts[8]) : undefined,
    serverId,
    transport: 'raknet',
    latencyMs,
    firstSeenAt: now,
    lastSeenAt: now,
    source: 'lan-raknet',
  };
}

const GAMEMODE_BY_ID: Record<number, string> = {
  0: 'Survival',
  1: 'Creative',
  2: 'Adventure',
  3: 'Spectator',
};

function readVarInt(buf: Buffer, offset: number): { value: number; offset: number } {
  let value = 0;
  let shift = 0;
  let pos = offset;
  while (pos < buf.length && shift < 35) {
    const byte = buf.readUInt8(pos++);
    value |= (byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) return { value: value >>> 0, offset: pos };
    shift += 7;
  }
  throw new Error('Truncated varint');
}

function readZigZag32(buf: Buffer, offset: number): { value: number; offset: number } {
  const r = readVarInt(buf, offset);
  return { value: (r.value >>> 1) ^ -(r.value & 1), offset: r.offset };
}

/**
 * Decodes a NetherNet binary advertisement buffer (layout v4 or v7) as emitted by
 * Minecraft Bedrock over UDP 7551 (hex-encoded in `packet.data`).
 */
export function parseNethernetAdvertisement(data: Buffer | string): {
  motd?: string;
  levelName?: string;
  version?: string;
  protocolVersion?: number;
  playerCount?: number;
  maxPlayers?: number;
  gameMode?: string;
} | null {
  try {
    const buf = Buffer.isBuffer(data) ? data : Buffer.from(String(data), 'hex');
    if (buf.length < 4) return null;
    const layoutVersion = buf.readUInt8(0);
    let pos = 1;

    if (layoutVersion === 4) {
      const motdLen = buf.readUInt8(pos++);
      if (pos + motdLen > buf.length) return null;
      const motd = buf.subarray(pos, pos + motdLen).toString('utf8').replace(/§./g, '').trim();
      pos += motdLen;

      const levelLen = buf.readUInt8(pos++);
      if (pos + levelLen > buf.length) return null;
      const levelName = buf.subarray(pos, pos + levelLen).toString('utf8').replace(/§./g, '').trim();
      pos += levelLen;

      const gamemodeId = pos < buf.length ? buf.readUInt8(pos++) : undefined;
      const playerCount = pos + 4 <= buf.length ? buf.readInt32LE(pos) : undefined;
      pos += 4;
      const maxPlayers = pos + 4 <= buf.length ? buf.readInt32LE(pos) : undefined;

      return {
        motd: motd || undefined,
        levelName: levelName || undefined,
        playerCount: playerCount !== undefined && playerCount >= 0 ? playerCount : undefined,
        maxPlayers: maxPlayers !== undefined && maxPlayers > 0 ? maxPlayers : undefined,
        gameMode: gamemodeId !== undefined ? GAMEMODE_BY_ID[gamemodeId] : undefined,
      };
    }

    if (layoutVersion === 7) {
      const mLen = readVarInt(buf, pos);
      pos = mLen.offset;
      if (pos + mLen.value > buf.length) return null;
      const motd = buf.subarray(pos, pos + mLen.value).toString('utf8').replace(/§./g, '').trim();
      pos += mLen.value;

      const proto = readZigZag32(buf, pos);
      pos = proto.offset;

      const vLen = readVarInt(buf, pos);
      pos = vLen.offset;
      if (pos + vLen.value > buf.length) return null;
      const version = buf.subarray(pos, pos + vLen.value).toString('utf8').trim();
      pos += vLen.value;

      const lLen = readVarInt(buf, pos);
      pos = lLen.offset;
      if (pos + lLen.value > buf.length) return null;
      const levelName = buf.subarray(pos, pos + lLen.value).toString('utf8').replace(/§./g, '').trim();
      pos += lLen.value;

      const players = readZigZag32(buf, pos);
      pos = players.offset;
      const maxP = readZigZag32(buf, pos);
      pos = maxP.offset;
      const gm = readZigZag32(buf, pos);

      return {
        motd: motd || undefined,
        levelName: levelName || undefined,
        version: version || undefined,
        protocolVersion: proto.value > 0 ? proto.value : undefined,
        playerCount: players.value >= 0 ? players.value : undefined,
        maxPlayers: maxP.value > 0 ? maxP.value : undefined,
        gameMode: GAMEMODE_BY_ID[gm.value],
      };
    }

    return null;
  } catch {
    return null;
  }
}

export interface ScanReport {
  servers: DiscoveredServer[];
  scannedAt: number;
  broadcastAddresses: string[];
  raknetActive: boolean;
  nethernetActive: boolean;
}

/**
 * Computes IPv4 broadcast addresses across all active non-internal interfaces,
 * plus global broadcast and loopback (for worlds hosted on the same machine).
 */
export function getBroadcastAddresses(): string[] {
  const result = new Set<string>(['255.255.255.255', '127.0.0.1']);
  const ifaces = networkInterfaces();
  for (const entries of Object.values(ifaces)) {
    if (!entries) continue;
    for (const info of entries) {
      if (info.family !== 'IPv4' || info.internal) continue;
      if (!info.address || !info.netmask) continue;
      const addr = info.address.split('.').map(Number);
      const mask = info.netmask.split('.').map(Number);
      if (addr.length === 4 && mask.length === 4) {
        const bcast = addr.map((octet, i) => (octet | (~mask[i]! & 0xff)) >>> 0).join('.');
        result.add(bcast);
      }
    }
  }
  return [...result];
}

export interface DiscoveryServiceOptions {
  logger?: SubsystemLogger;
  intervalMs?: number;
  staleAfterMs?: number;
  enableNethernet?: boolean;
}

/**
 * Dual-transport LAN Discovery Service:
 * 1. RakNet UDP broadcast ping/pong on port 19132 across all IPv4 interfaces.
 * 2. NetherNet UDP 7551 discovery probe (uses the official `nethernet` library).
 * 3. Direct manual server ping probe.
 */
export class DiscoveryService {
  private readonly logger?: SubsystemLogger;
  private readonly intervalMs: number;
  private readonly staleAfterMs: number;
  private readonly enableNethernet: boolean;
  private readonly servers = new Map<string, DiscoveredServer>();
  private readonly listeners = new Set<(servers: DiscoveredServer[]) => void>();

  private raknetSocket: Socket | null = null;
  private scanTimer: NodeJS.Timeout | null = null;
  private nethernetClient: { close: (r?: string) => void; sendDiscoveryRequest: () => void } | null = null;
  private running = false;

  constructor(options: DiscoveryServiceOptions = {}) {
    this.logger = options.logger;
    this.intervalMs = options.intervalMs ?? 8000;
    this.staleAfterMs = options.staleAfterMs ?? 30000;
    this.enableNethernet = options.enableNethernet ?? true;
  }

  onChange(listener: (servers: DiscoveredServer[]) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(): void {
    const list = this.getServers();
    for (const listener of this.listeners) {
      try {
        listener(list);
      } catch {
        // isolate subscriber errors
      }
    }
  }

  getServers(): DiscoveredServer[] {
    const cutoff = Date.now() - this.staleAfterMs;
    for (const [id, srv] of this.servers) {
      if (srv.lastSeenAt < cutoff && srv.source !== 'manual') {
        this.servers.delete(id);
      }
    }
    return [...this.servers.values()].sort((a, b) => b.lastSeenAt - a.lastSeenAt);
  }

  private upsertServer(incoming: DiscoveredServer): void {
    const existing = this.servers.get(incoming.id);
    if (existing) {
      this.servers.set(incoming.id, {
        ...existing,
        ...incoming,
        firstSeenAt: existing.firstSeenAt,
        lastSeenAt: Date.now(),
      });
    } else {
      this.servers.set(incoming.id, incoming);
      this.logger?.info('Discovered Bedrock world', {
        id: incoming.id,
        name: incoming.name,
        host: incoming.host,
        port: incoming.port,
        transport: incoming.transport,
        version: incoming.version,
      });
    }
    this.emit();
  }

  async start(): Promise<void> {
    if (this.running) return;
    this.running = true;

    await this.startRakNetSocket();
    if (this.enableNethernet) {
      await this.startNethernetProbe();
    }

    this.scan();
    this.scanTimer = setInterval(() => {
      if (this.running) this.scan();
    }, this.intervalMs);
    this.scanTimer.unref?.();

    this.logger?.info('LAN discovery service started', {
      intervalMs: this.intervalMs,
      nethernetEnabled: this.enableNethernet,
    });
  }

  private async startRakNetSocket(): Promise<void> {
    return new Promise((resolve) => {
      const socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
      socket.on('message', (msg, rinfo) => {
        const parsed = parseRakNetPong(msg, rinfo);
        if (parsed) this.upsertServer(parsed);
      });
      socket.on('error', (err) => {
        this.logger?.warn('RakNet discovery socket error', { error: err.message });
      });
      socket.bind(0, '0.0.0.0', () => {
        try {
          socket.setBroadcast(true);
        } catch (err) {
          this.logger?.warn('Could not enable UDP broadcast flag', {
            error: err instanceof Error ? err.message : String(err),
          });
        }
        this.raknetSocket = socket;
        resolve();
      });
    });
  }

  private async startNethernetProbe(): Promise<void> {
    try {
      const mod = await import('nethernet');
      // Use target networkId 0n purely to solicit LAN discovery_response advertisements.
      const client = new mod.Client(0n, '255.255.255.255');
      // Critical: always attach an error listener to the underlying UDP socket so
      // network/DNS errors never crash the Node.js process.
      client.socket?.on?.('error', (err: Error) => {
        this.logger?.debug('NetherNet discovery socket error', { error: err.message });
      });

      client.on(
        'pong',
        (packet: {
          sender_id?: bigint | string | number;
          senderId?: bigint | string | number;
          data?: Buffer | string;
          rinfo?: RemoteInfo;
        }) => {
          try {
            // nethernet@1.1.2 emits `packet.params` with `sender_id` and hex-string `data`;
            // the peer RemoteInfo is stored in `client.addresses` keyed by BigInt(sender_id).
            const rawId = packet.sender_id ?? packet.senderId;
            if (rawId === undefined || rawId === null) return;
            const senderIdStr = String(rawId).trim();
            if (!/^\d+$/.test(senderIdStr)) return;

            const rinfo =
              packet.rinfo ??
              (client.addresses instanceof Map ? client.addresses.get(BigInt(senderIdStr)) : undefined);
            const host = rinfo?.address;
            if (!host || host === 'lan') return;
            const port = rinfo?.port ?? NETHERNET_LAN_PORT;

            const ad = packet.data ? parseNethernetAdvertisement(packet.data) : null;
            const name =
              ad?.motd ||
              ad?.levelName ||
              `NetherNet World (${senderIdStr.slice(0, 8)})`;

            this.upsertServer({
              id: `nethernet:${senderIdStr}`,
              name,
              subMotd: ad?.levelName && ad.levelName !== name ? ad.levelName : undefined,
              host,
              port,
              edition: 'BEDROCK',
              protocolVersion: ad?.protocolVersion,
              version: ad?.version,
              playerCount: ad?.playerCount,
              maxPlayers: ad?.maxPlayers,
              gameMode: ad?.gameMode,
              networkId: senderIdStr,
              transport: 'nethernet',
              firstSeenAt: Date.now(),
              lastSeenAt: Date.now(),
              source: 'lan-nethernet',
            });
          } catch (err) {
            this.logger?.debug('Ignoring malformed NetherNet advertisement', {
              error: err instanceof Error ? err.message : String(err),
            });
          }
        },
      );
      client.on('error', (err: Error) => {
        this.logger?.debug('NetherNet LAN probe error', { error: err.message });
      });
      this.nethernetClient = client;
    } catch (err) {
      this.logger?.warn('NetherNet LAN discovery unavailable', {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  scan(): string[] {
    const targets = getBroadcastAddresses();
    // Refresh list so any expired/stale servers disappear right away.
    this.emit();

    if (this.raknetSocket) {
      const ping = buildRakNetPing();
      for (const addr of targets) {
        try {
          this.raknetSocket.send(ping, RAKNET_DEFAULT_PORT, addr, (err) => {
            if (err) {
              this.logger?.debug('RakNet broadcast send failed', { addr, error: err.message });
            }
          });
        } catch (err) {
          this.logger?.debug('RakNet broadcast threw', {
            addr,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }
    }
    if (this.nethernetClient) {
      try {
        this.nethernetClient.sendDiscoveryRequest();
      } catch (err) {
        this.logger?.debug('NetherNet discovery broadcast failed', {
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
    return targets;
  }

  /**
   * Triggers a fresh dual-transport LAN scan (re-opening sockets if needed) and
   * waits briefly for UDP pong responses so UI Rescan gives immediate feedback.
   */
  async rescanAndWait(waitMs = 1500): Promise<ScanReport> {
    if (!this.raknetSocket) {
      await this.startRakNetSocket();
    }
    if (this.enableNethernet && !this.nethernetClient) {
      await this.startNethernetProbe();
    }
    const broadcastAddresses = this.scan();
    if (waitMs > 0) {
      await new Promise<void>((r) => setTimeout(r, waitMs));
    }
    return {
      servers: this.getServers(),
      scannedAt: Date.now(),
      broadcastAddresses,
      raknetActive: this.raknetSocket !== null,
      nethernetActive: this.nethernetClient !== null,
    };
  }

  /**
   * Sends a direct RakNet Unconnected Ping to a specific host and port.
   */
  async pingServer(host: string, port = RAKNET_DEFAULT_PORT, timeoutMs = 2500): Promise<DiscoveredServer | null> {
    return new Promise((resolve) => {
      const socket = dgram.createSocket('udp4');
      let done = false;
      const finish = (server: DiscoveredServer | null) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        try {
          socket.close();
        } catch {
          // ignore
        }
        resolve(server);
      };

      const timer = setTimeout(() => finish(null), timeoutMs);

      socket.on('message', (msg, rinfo) => {
        const parsed = parseRakNetPong(msg, rinfo);
        if (parsed) {
          parsed.host = host;
          parsed.source = 'manual';
          this.upsertServer(parsed);
          finish(parsed);
        }
      });

      socket.on('error', () => finish(null));

      const ping = buildRakNetPing();
      socket.send(ping, port, host, (err) => {
        if (err) finish(null);
      });
    });
  }

  stop(): void {
    this.running = false;
    if (this.scanTimer) {
      clearInterval(this.scanTimer);
      this.scanTimer = null;
    }
    if (this.raknetSocket) {
      try {
        this.raknetSocket.close();
      } catch {
        // ignore
      }
      this.raknetSocket = null;
    }
    if (this.nethernetClient) {
      try {
        this.nethernetClient.close('shutdown');
      } catch {
        // ignore
      }
      this.nethernetClient = null;
    }
    this.logger?.info('LAN discovery service stopped');
  }
}
