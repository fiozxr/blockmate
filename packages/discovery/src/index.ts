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

/**
 * Computes IPv4 broadcast addresses across all active non-internal interfaces.
 */
export function getBroadcastAddresses(): string[] {
  const result = new Set<string>(['255.255.255.255']);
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
      // Use a random non-matching target networkId purely to trigger LAN pong advertisements.
      const client = new mod.Client(0n, '255.255.255.255');
      client.on('pong', (packet: { senderId?: bigint; data?: Buffer; rinfo?: RemoteInfo }) => {
        try {
          const senderId = packet.senderId ? packet.senderId.toString() : 'unknown';
          const host = packet.rinfo?.address ?? 'lan';
          let name = `NetherNet World (${senderId.slice(0, 8)})`;
          let playerCount: number | undefined;
          let maxPlayers: number | undefined;
          let version: string | undefined;
          let protocolVersion: number | undefined;

          if (packet.data && packet.data.length > 0) {
            // Try decoding printable UTF-8 metadata hints cleanly if present
            const str = packet.data.toString('utf8');
            const printable = str.replace(/[^\x20-\x7E]/g, ' ').replace(/\s+/g, ' ').trim();
            if (printable.length >= 2 && printable.length <= 120) {
              name = printable;
            }
          }

          this.upsertServer({
            id: `nethernet:${senderId}`,
            name,
            host,
            port: NETHERNET_LAN_PORT,
            edition: 'BEDROCK',
            protocolVersion,
            version,
            playerCount,
            maxPlayers,
            networkId: senderId,
            transport: 'nethernet',
            firstSeenAt: Date.now(),
            lastSeenAt: Date.now(),
            source: 'lan-nethernet',
          });
        } catch {
          // ignore malformed advertisement
        }
      });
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

  scan(): void {
    if (this.raknetSocket) {
      const ping = buildRakNetPing();
      const targets = getBroadcastAddresses();
      for (const addr of targets) {
        this.raknetSocket.send(ping, RAKNET_DEFAULT_PORT, addr, (err) => {
          if (err) {
            this.logger?.debug('RakNet broadcast send failed', { addr, error: err.message });
          }
        });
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
