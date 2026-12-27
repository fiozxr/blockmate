import dgram from 'node:dgram';
import { describe, it, expect, afterEach } from 'vitest';
import { DiscoveryService, parseRakNetPong, parseNethernetAdvertisement } from '../../packages/discovery/src/index.js';

const RAKNET_MAGIC = Buffer.from('00ffff00fefefefefdfdfdfd12345678', 'hex');

function buildMockPong(pingTimestamp: bigint, motd: string): Buffer {
  const motdBuf = Buffer.from(motd, 'utf8');
  const buf = Buffer.alloc(1 + 8 + 8 + 16 + 2 + motdBuf.length);
  buf.writeUInt8(0x1c, 0);
  buf.writeBigInt64BE(pingTimestamp, 1);
  buf.writeBigUInt64BE(987654321n, 9);
  RAKNET_MAGIC.copy(buf, 17);
  buf.writeUInt16BE(motdBuf.length, 33);
  motdBuf.copy(buf, 35);
  return buf;
}

describe('Bedrock LAN Discovery (RakNet UDP Protocol)', () => {
  let serverSocket: dgram.Socket | null = null;

  afterEach(async () => {
    if (serverSocket) {
      await new Promise<void>((r) => serverSocket!.close(() => r()));
      serverSocket = null;
    }
  });

  it('pings a real UDP loopback RakNet responder and parses server metadata', async () => {
    serverSocket = dgram.createSocket('udp4');
    await new Promise<void>((resolve) => serverSocket!.bind(0, '127.0.0.1', () => resolve()));
    const port = (serverSocket.address() as { port: number }).port;

    serverSocket.on('message', (msg, rinfo) => {
      if (msg.length >= 25 && msg.readUInt8(0) === 0x01) {
        const ts = msg.readBigInt64BE(1);
        const motd = `MCPE;Survival Test World;766;1.21.50;2;10;1234567;Overworld;Survival;1;${port};${port};`;
        const pong = buildMockPong(ts, motd);
        serverSocket!.send(pong, rinfo.port, rinfo.address);
      }
    });

    const service = new DiscoveryService({ enableNethernet: false });
    const discovered = await service.pingServer('127.0.0.1', port, 1500);
    service.stop();

    expect(discovered).not.toBeNull();
    expect(discovered?.name).toBe('Survival Test World');
    expect(discovered?.version).toBe('1.21.50');
    expect(discovered?.protocolVersion).toBe(766);
    expect(discovered?.playerCount).toBe(2);
    expect(discovered?.maxPlayers).toBe(10);
    expect(discovered?.gameMode).toBe('Survival');
    expect(discovered?.transport).toBe('raknet');
    expect(typeof discovered?.latencyMs).toBe('number');
  });

  it('rejects malformed RakNet pong packets safely', () => {
    const parsed = parseRakNetPong(Buffer.from([0x1c, 0x01, 0x02]), {
      address: '127.0.0.1',
      family: 'IPv4',
      port: 19132,
      size: 3,
    });
    expect(parsed).toBeNull();
  });

  it('decodes NetherNet v4 hex advertisement payloads accurately', () => {
    const motd = Buffer.from('My Survival World', 'utf8');
    const level = Buffer.from('Overworld', 'utf8');
    const buf = Buffer.alloc(1 + 1 + motd.length + 1 + level.length + 1 + 4 + 4);
    let pos = 0;
    buf.writeUInt8(4, pos++); // layout v4
    buf.writeUInt8(motd.length, pos++);
    motd.copy(buf, pos); pos += motd.length;
    buf.writeUInt8(level.length, pos++);
    level.copy(buf, pos); pos += level.length;
    buf.writeUInt8(0, pos++); // Survival
    buf.writeInt32LE(2, pos); pos += 4;
    buf.writeInt32LE(8, pos);

    const parsed = parseNethernetAdvertisement(buf.toString('hex'));
    expect(parsed).not.toBeNull();
    expect(parsed?.motd).toBe('My Survival World');
    expect(parsed?.levelName).toBe('Overworld');
    expect(parsed?.gameMode).toBe('Survival');
    expect(parsed?.playerCount).toBe(2);
    expect(parsed?.maxPlayers).toBe(8);
  });
});
