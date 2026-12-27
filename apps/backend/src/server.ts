import { createServer, type Server as HttpServer } from 'node:http';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import express, { type Request, type Response, type NextFunction } from 'express';
import { WebSocketServer, WebSocket } from 'ws';
import { z } from 'zod';
import {
  AIProviderCreateSchema,
  AIProviderUpdateSchema,
  MemoryCreateSchema,
  TASK_PRIORITIES,
  type AppConfig,
  type ConnectionHistoryEntry,
  type DashboardSnapshot,
  type LogLevel,
  type LogSubsystem,
  type MemoryCategory,
  type ServerEvent,
} from '@blockmate/shared-types';
import { LogHub } from '@blockmate/logging';
import { BlockmateDatabase } from '@blockmate/storage';
import { ConfigManager, SecretVault, resolveDataDir, toStructuredError } from '@blockmate/core';
import { AuthManager } from '@blockmate/authentication';
import { DiscoveryService } from '@blockmate/discovery';
import { BedrockClientAdapter } from '@blockmate/bedrock-protocol';
import { AIProviderManager } from '@blockmate/ai-providers';
import { MemoryStore } from '@blockmate/memory';
import { PerceptionStore } from '@blockmate/perception';
import { createDefaultSkillRegistry } from '@blockmate/skills';
import { ConversationStore } from '@blockmate/conversation';
import { CompanionAgent } from '@blockmate/agent';

const ConnectSchema = z.object({
  name: z.string().max(120).optional(),
  host: z.string().min(1).max(255),
  port: z.number().int().min(1).max(65535).default(19132),
  transport: z.enum(['auto', 'raknet', 'nethernet']).default('auto'),
  version: z.string().max(32).optional(),
  networkId: z.string().max(64).optional(),
  offline: z.boolean().default(false),
  username: z.string().max(64).optional(),
});

const PingSchema = z.object({
  host: z.string().min(1).max(255),
  port: z.number().int().min(1).max(65535).default(19132),
});

const ChatInputSchema = z.object({
  message: z.string().min(1).max(2000),
  speakerName: z.string().max(64).optional(),
});

const AutonomySchema = z.object({
  mode: z.enum(['manual', 'assistant', 'companion', 'autonomous']),
});

const SkillRunSchema = z.object({
  skillId: z.string().min(1).max(64),
  parameters: z.record(z.unknown()).default({}),
});

export interface BlockmateServerOptions {
  host?: string;
  port?: number;
  dataDir?: string;
  dbPath?: string;
  disableDiscovery?: boolean;
  dashboardDistDir?: string;
  apiToken?: string;
  logLevel?: LogLevel;
}

export class BlockmateServer {
  public readonly host: string;
  public readonly port: number;
  public readonly dataDir: string;
  public readonly logs: LogHub;
  public readonly db: BlockmateDatabase;
  public readonly vault: SecretVault;
  public readonly configManager: ConfigManager;
  public readonly auth: AuthManager;
  public readonly discovery: DiscoveryService;
  public readonly adapter: BedrockClientAdapter;
  public readonly providers: AIProviderManager;
  public readonly memory: MemoryStore;
  public readonly perception: PerceptionStore;
  public readonly skills = createDefaultSkillRegistry();
  public readonly conversation: ConversationStore;
  public readonly agent: CompanionAgent;

  private readonly app = express();
  private readonly httpServer: HttpServer;
  private readonly wss: WebSocketServer;
  private readonly wsClients = new Set<WebSocket>();
  private readonly apiToken?: string;
  private readonly dashboardDistDir?: string;
  private listeningPort: number;
  private closed = false;

  constructor(options: BlockmateServerOptions = {}) {
    this.host = options.host ?? process.env['BLOCKMATE_HOST'] ?? '127.0.0.1';
    this.port = options.port ?? Number(process.env['BLOCKMATE_PORT'] ?? 4780);
    this.listeningPort = this.port;
    this.apiToken = options.apiToken ?? (process.env['BLOCKMATE_API_TOKEN'] || undefined);
    this.dataDir = resolveDataDir(options.dataDir);
    this.dashboardDistDir = options.dashboardDistDir;

    this.logs = new LogHub({
      level: options.logLevel ?? (process.env['BLOCKMATE_LOG_LEVEL'] as LogLevel | undefined) ?? 'info',
    });

    const dbPath = options.dbPath ?? join(this.dataDir, 'blockmate.sqlite');
    this.db = new BlockmateDatabase({ path: dbPath, logger: this.logs.child('storage') });
    this.vault = new SecretVault(this.dataDir, this.db, this.logs.child('security'));
    this.configManager = new ConfigManager(this.db);
    const cfg = this.configManager.get();

    if (cfg.performance.enableDebugLogging) {
      this.logs.setLevel('debug');
    }

    this.auth = new AuthManager({
      vault: this.vault,
      db: this.db,
      logger: this.logs.child('auth'),
    });

    this.discovery = new DiscoveryService({
      logger: this.logs.child('discovery'),
      intervalMs: cfg.minecraft.discoveryIntervalMs,
      enableNethernet: true,
    });

    this.adapter = new BedrockClientAdapter({
      authManager: this.auth,
      logger: this.logs.child('network'),
      autoReconnect: cfg.minecraft.autoReconnect,
    });

    this.providers = new AIProviderManager(
      this.db,
      this.vault,
      this.logs.child('ai'),
      cfg.ai.maxConcurrentRequests,
    );

    this.memory = new MemoryStore(
      this.db,
      cfg.performance.maxMemoryEntries,
      this.logs.child('memory'),
    );

    this.perception = new PerceptionStore({
      maxTrackedBlocks: cfg.performance.maxTrackedBlocks,
      observationIntervalMs: cfg.performance.observationInterval,
    });

    this.conversation = new ConversationStore(this.db, 200);

    this.agent = new CompanionAgent(
      this.db,
      this.configManager,
      this.adapter,
      this.perception,
      this.memory,
      this.skills,
      this.conversation,
      this.providers,
      {
        onStatus: (data) => this.broadcast({ type: 'companion.status', data }),
        onActivity: (data) => this.broadcast({ type: 'companion.activity', data }),
        onChat: (data) => this.broadcast({ type: 'chat.message', data }),
        onWorldState: (data) => this.broadcast({ type: 'world.state', data }),
      },
      this.logs.child('agent'),
    );

    this.wireEvents();
    this.configureHttp();

    this.httpServer = createServer(this.app);
    this.wss = new WebSocketServer({
      server: this.httpServer,
      path: '/ws',
      verifyClient: (info, done) => {
        const origin = info.origin;
        if (origin && !this.isAllowedOrigin(origin)) {
          this.logs.child('security').warn('Rejected WebSocket connection from disallowed origin', { origin });
          done(false, 403, 'Disallowed origin');
          return;
        }
        if (this.apiToken) {
          const url = new URL(info.req.url ?? '/ws', `http://${info.req.headers.host ?? '127.0.0.1'}`);
          const token = url.searchParams.get('token') ?? info.req.headers['x-blockmate-token'];
          if (token !== this.apiToken) {
            done(false, 401, 'Unauthorized');
            return;
          }
        }
        done(true);
      },
    });

    this.wss.on('connection', (ws) => {
      this.wsClients.add(ws);
      this.sendWs(ws, { type: 'snapshot', data: this.getSnapshot() });
      ws.on('close', () => this.wsClients.delete(ws));
      ws.on('error', () => this.wsClients.delete(ws));
    });

    if (!options.disableDiscovery && cfg.minecraft.discoveryEnabled) {
      void this.discovery.start();
    }
    this.agent.start();
  }

  private isAllowedOrigin(origin: string): boolean {
    try {
      const u = new URL(origin);
      return (
        u.hostname === '127.0.0.1' ||
        u.hostname === 'localhost' ||
        u.hostname === '[::1]' ||
        u.hostname === this.host
      );
    } catch {
      return false;
    }
  }

  private wireEvents(): void {
    this.logs.subscribe((entry) => this.broadcast({ type: 'log', data: entry }));
    this.auth.onChange((data) => this.broadcast({ type: 'auth.state', data }));
    this.discovery.onChange((data) => this.broadcast({ type: 'discovery.servers', data }));
    this.providers.onChange((data) => this.broadcast({ type: 'providers.updated', data }));
    this.configManager.onChange((cfg) => {
      this.adapter.setAutoReconnect(cfg.minecraft.autoReconnect);
      this.logs.setLevel(cfg.performance.enableDebugLogging ? 'debug' : 'info');
      this.broadcast({ type: 'config.updated', data: cfg });
    });
    this.adapter.on('status', (data) => {
      this.broadcast({ type: 'connection.status', data });
      if (data.state === 'CONNECTED' && data.target) {
        this.recordConnectionHistory(data.target, true);
      } else if (data.state === 'FAILED' && data.target && data.error) {
        this.recordConnectionHistory(data.target, false, data.error.message);
      }
    });
  }

  private sendWs(ws: WebSocket, event: ServerEvent): void {
    if (ws.readyState === WebSocket.OPEN) {
      try {
        ws.send(JSON.stringify(event));
      } catch {
        // ignore broken socket
      }
    }
  }

  private broadcast(event: ServerEvent): void {
    if (this.wsClients.size === 0) return;
    const payload = JSON.stringify(event);
    for (const ws of this.wsClients) {
      if (ws.readyState === WebSocket.OPEN) {
        try {
          ws.send(payload);
        } catch {
          // ignore
        }
      }
    }
  }

  getSnapshot(): DashboardSnapshot {
    return {
      version: '0.1.0',
      config: this.configManager.get(),
      auth: this.auth.getState(),
      connection: this.adapter.getStatus(),
      discoveredServers: this.discovery.getServers(),
      world: this.perception.getSnapshot(),
      companion: this.agent.getStatus(),
      providers: this.providers.listProviders(),
      skills: this.skills.list(false),
      recentChat: this.conversation.getRecent(50),
      recentActivities: this.agent.getRecentActivities(50),
      recentLogs: this.logs.getRecent(200),
    };
  }

  private recordConnectionHistory(
    target: { name?: string; host: string; port: number; transport?: string; version?: string; offline?: boolean },
    success: boolean,
    error?: string,
  ): void {
    const id = `${target.host}:${target.port}`;
    const now = Date.now();
    const existing = this.db.db
      .prepare('SELECT last_success_at FROM connection_history WHERE id = ?')
      .get(id) as { last_success_at: number | null } | undefined;

    this.db.db
      .prepare(
        `INSERT INTO connection_history (id, name, host, port, transport, version, offline, last_connected_at, last_success_at, last_error)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           name = excluded.name,
           transport = excluded.transport,
           version = excluded.version,
           offline = excluded.offline,
           last_connected_at = excluded.last_connected_at,
           last_success_at = excluded.last_success_at,
           last_error = excluded.last_error`,
      )
      .run(
        id,
        target.name ?? id,
        target.host,
        target.port,
        target.transport ?? 'auto',
        target.version ?? null,
        target.offline ? 1 : 0,
        now,
        success ? now : (existing?.last_success_at ?? null),
        error ?? null,
      );
  }

  private getConnectionHistory(): ConnectionHistoryEntry[] {
    const rows = this.db.db
      .prepare('SELECT * FROM connection_history ORDER BY last_connected_at DESC LIMIT 20')
      .all() as unknown as Array<{
      id: string;
      name: string;
      host: string;
      port: number;
      transport: 'auto' | 'raknet' | 'nethernet';
      version: string | null;
      offline: number;
      last_connected_at: number;
      last_success_at: number | null;
      last_error: string | null;
    }>;
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      host: r.host,
      port: r.port,
      transport: r.transport,
      version: r.version ?? undefined,
      offline: r.offline === 1,
      lastConnectedAt: r.last_connected_at,
      lastSuccessAt: r.last_success_at ?? undefined,
      lastError: r.last_error ?? undefined,
    }));
  }

  private configureHttp(): void {
    this.app.disable('x-powered-by');
    this.app.use(express.json({ limit: '1mb' }));

    // Basic security headers + localhost CORS for Vite dev server
    this.app.use((req: Request, res: Response, next: NextFunction) => {
      const origin = req.headers.origin;
      if (origin && this.isAllowedOrigin(origin)) {
        res.setHeader('Access-Control-Allow-Origin', origin);
        res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
        res.setHeader('Access-Control-Allow-Headers', 'Content-Type,X-Blockmate-Token');
      }
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Referrer-Policy', 'no-referrer');
      if (req.method === 'OPTIONS') {
        res.status(204).end();
        return;
      }
      next();
    });

    // Optional local API token guard
    if (this.apiToken) {
      this.app.use('/api', (req: Request, res: Response, next: NextFunction) => {
        if (req.path === '/health') return next();
        const header = req.headers['x-blockmate-token'];
        if (header !== this.apiToken) {
          res.status(401).json({ error: 'Unauthorized: invalid local API token' });
          return;
        }
        next();
      });
    }

    const wrap =
      (fn: (req: Request, res: Response) => Promise<void> | void) =>
      async (req: Request, res: Response) => {
        try {
          await fn(req, res);
        } catch (err) {
          const structured = toStructuredError(err);
          res.status(structured.code === 'CONFIG_VALIDATION_ERROR' ? 400 : 500).json({ error: structured });
        }
      };

    // --- Health & Snapshot ---
    this.app.get('/api/health', (req, res) => {
      const origin = req.headers.origin;
      if (origin === 'https://fiozxr.github.io' || origin === 'https://fiozurrahman.root.sx' || origin === 'http://fiozurrahman.root.sx') {
        res.setHeader('Access-Control-Allow-Origin', origin);
      }
      res.json({ ok: true, name: 'BLOCKMATE', version: '0.1.0', uptimeMs: this.agent.getMetrics().uptimeMs });
    });

    this.app.get('/api/snapshot', wrap((_req, res) => {
      res.json(this.getSnapshot());
    }));

    // --- Authentication ---
    this.app.get('/api/auth/state', wrap((_req, res) => {
      res.json(this.auth.getState());
    }));

    this.app.post('/api/auth/signin', wrap((req, res) => {
      const body = z
        .object({ forceRefresh: z.boolean().optional(), switchAccountLabel: z.string().max(64).optional() })
        .parse(req.body ?? {});
      // Launch asynchronously so the dashboard immediately receives device code via WebSocket
      void this.auth.signIn(body).catch(() => undefined);
      res.status(202).json({ started: true, state: this.auth.getState() });
    }));

    this.app.post('/api/auth/validate', wrap(async (_req, res) => {
      res.json(await this.auth.validateSession());
    }));

    this.app.post('/api/auth/logout', wrap((_req, res) => {
      res.json(this.auth.logout());
    }));

    // --- World Discovery & Connection ---
    this.app.get('/api/discovery/servers', wrap((_req, res) => {
      res.json(this.discovery.getServers());
    }));

    this.app.post('/api/discovery/scan', wrap(async (_req, res) => {
      const report = await this.discovery.rescanAndWait(1500);
      res.json({ ok: true, ...report });
    }));

    this.app.post('/api/discovery/ping', wrap(async (req, res) => {
      const parsed = PingSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.message });
        return;
      }
      const server = await this.discovery.pingServer(parsed.data.host, parsed.data.port);
      res.json({ reachable: server !== null, server });
    }));

    this.app.get('/api/connection/status', wrap((_req, res) => {
      res.json(this.adapter.getStatus());
    }));

    this.app.get('/api/connection/history', wrap((_req, res) => {
      res.json(this.getConnectionHistory());
    }));

    this.app.post('/api/connection/connect', wrap(async (req, res) => {
      const parsed = ConnectSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.message });
        return;
      }
      if (parsed.data.host.trim() === 'lan') {
        res.status(400).json({
          error: 'Invalid server host "lan". Please click Rescan LAN or enter the host IPv4 address manually.',
        });
        return;
      }
      if (parsed.data.networkId && !/^\d+$/.test(parsed.data.networkId.trim())) {
        res.status(400).json({
          error: `Invalid NetherNet network ID "${parsed.data.networkId}". Please click Rescan LAN.`,
        });
        return;
      }
      this.recordConnectionHistory(parsed.data, false);
      void this.adapter.connect(parsed.data).catch((err) => {
        this.logs.child('network').error('Connection attempt failed', {
          error: err instanceof Error ? err.message : String(err),
        });
      });
      res.status(202).json(this.adapter.getStatus());
    }));

    this.app.post('/api/connection/disconnect', wrap(async (_req, res) => {
      await this.adapter.disconnect('Disconnected from dashboard');
      res.json(this.adapter.getStatus());
    }));

    // --- Companion & Chat ---
    this.app.get('/api/companion/status', wrap((_req, res) => {
      res.json(this.agent.getStatus());
    }));

    this.app.get('/api/companion/chat', wrap((req, res) => {
      const limit = Math.min(200, Math.max(1, Number(req.query['limit'] ?? 50)));
      res.json(this.conversation.getRecent(limit));
    }));

    this.app.post('/api/companion/chat', wrap(async (req, res) => {
      const parsed = ChatInputSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.message });
        return;
      }
      const reply = await this.agent.handleUserMessage(
        parsed.data.message,
        'dashboard',
        parsed.data.speakerName,
      );
      res.json(reply);
    }));

    this.app.post('/api/companion/interrupt', wrap((_req, res) => {
      this.agent.interrupt('Stopped from dashboard');
      res.json(this.agent.getStatus());
    }));

    this.app.post('/api/companion/autonomy', wrap((req, res) => {
      const parsed = AutonomySchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.message });
        return;
      }
      this.agent.setAutonomyMode(parsed.data.mode);
      res.json(this.agent.getStatus());
    }));

    this.app.delete('/api/companion/chat', wrap((_req, res) => {
      this.conversation.clear();
      res.json({ ok: true });
    }));

    // --- AI Providers ---
    this.app.get('/api/providers', wrap((_req, res) => {
      res.json(
        this.providers.listProviders().map((p) => ({
          ...p,
          status: this.providers.getStatus(p.id),
        })),
      );
    }));

    this.app.post('/api/providers', wrap((req, res) => {
      const parsed = AIProviderCreateSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.message });
        return;
      }
      const created = this.providers.createProvider(parsed.data);
      res.status(201).json(created);
    }));

    this.app.patch('/api/providers/:id', wrap((req, res) => {
      const parsed = AIProviderUpdateSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.message });
        return;
      }
      const updated = this.providers.updateProvider(String(req.params['id']), parsed.data);
      res.json(updated);
    }));

    this.app.delete('/api/providers/:id', wrap((req, res) => {
      const deleted = this.providers.deleteProvider(String(req.params['id']));
      res.status(deleted ? 200 : 404).json({ deleted });
    }));

    this.app.post('/api/providers/:id/activate', wrap((req, res) => {
      const active = this.providers.setActiveProvider(String(req.params['id']));
      res.json(active);
    }));

    this.app.post('/api/providers/:id/test', wrap(async (req, res) => {
      const status = await this.providers.testProvider(String(req.params['id']));
      res.json(status);
    }));

    // --- Memory ---
    this.app.get('/api/memory', wrap((req, res) => {
      const category = req.query['category'] as MemoryCategory | undefined;
      const search = typeof req.query['search'] === 'string' ? req.query['search'] : undefined;
      const limit = Number(req.query['limit'] ?? 100);
      res.json(this.memory.list({ category, search, limit }));
    }));

    this.app.post('/api/memory', wrap((req, res) => {
      const parsed = MemoryCreateSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.message });
        return;
      }
      const entry = this.memory.upsert(parsed.data);
      this.broadcast({ type: 'memory.updated', data: { action: 'upsert', id: entry.id } });
      res.status(201).json(entry);
    }));

    this.app.delete('/api/memory/:id', wrap((req, res) => {
      const id = String(req.params['id']);
      const deleted = this.memory.delete(id);
      this.broadcast({ type: 'memory.updated', data: { action: 'delete', id } });
      res.status(deleted ? 200 : 404).json({ deleted });
    }));

    this.app.delete('/api/memory', wrap((req, res) => {
      const category = req.query['category'] as MemoryCategory | undefined;
      const removed = this.memory.clear(category);
      this.broadcast({ type: 'memory.updated', data: { action: 'clear' } });
      res.json({ removed });
    }));

    // --- Skills ---
    this.app.get('/api/skills', wrap((_req, res) => {
      res.json(this.skills.list(false));
    }));

    this.app.post('/api/skills/execute', wrap((req, res) => {
      const parsed = SkillRunSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.message });
        return;
      }
      const skill = this.skills.get(parsed.data.skillId);
      if (!skill) {
        res.status(404).json({ error: `Unknown skill: ${parsed.data.skillId}` });
        return;
      }
      const task = this.agent.scheduler.enqueue({
        title: `Run ${skill.name}`,
        priority: TASK_PRIORITIES.USER_INSTRUCTION,
        skillId: skill.id,
        parameters: parsed.data.parameters,
      });
      res.status(202).json(task);
    }));

    // --- Logs ---
    this.app.get('/api/logs', wrap((req, res) => {
      const level = req.query['level'] as LogLevel | undefined;
      const subsystem = req.query['subsystem'] as LogSubsystem | undefined;
      const limit = Math.min(1000, Math.max(1, Number(req.query['limit'] ?? 200)));
      res.json(this.logs.getRecent(limit, { level, subsystem }));
    }));

    this.app.delete('/api/logs', wrap((_req, res) => {
      this.logs.clear();
      res.json({ ok: true });
    }));

    // --- Config / Settings ---
    this.app.get('/api/config', wrap((_req, res) => {
      res.json(this.configManager.get());
    }));

    this.app.patch('/api/config', wrap((req, res) => {
      const updated = this.configManager.update(req.body as Partial<AppConfig>);
      res.json(updated);
    }));

    // --- Static Landing Page (/landing) ---
    const websiteDir = resolve(process.cwd(), 'website');
    if (existsSync(websiteDir)) {
      this.app.use('/landing', express.static(websiteDir));
    }

    // --- Static Dashboard Serving (single-process production mode) ---
    const candidateDist = this.dashboardDistDir ?? resolve(process.cwd(), 'apps/dashboard/dist');
    if (existsSync(candidateDist)) {
      this.app.use(express.static(candidateDist));
      this.app.get(/^(?!\/api\/|\/ws|\/landing).*/, (_req, res) => {
        const indexHtml = join(candidateDist, 'index.html');
        if (existsSync(indexHtml)) {
          res.sendFile(indexHtml);
        } else {
          res.status(404).send('Dashboard build not found.');
        }
      });
    } else {
      this.app.get('/', (_req, res) => {
        res.json({
          name: 'BLOCKMATE Backend',
          status: 'running',
          dashboard: 'Not built yet. Run pnpm build:dashboard or pnpm dev.',
          id: randomUUID(),
        });
      });
    }
  }

  async listen(): Promise<number> {
    return new Promise((resolveListen, rejectListen) => {
      this.httpServer.once('error', rejectListen);
      this.httpServer.listen(this.port, this.host, () => {
        this.httpServer.off('error', rejectListen);
        const addr = this.httpServer.address();
        this.listeningPort = typeof addr === 'object' && addr ? addr.port : this.port;
        this.logs.child('system').info('BLOCKMATE backend listening', {
          url: `http://${this.host}:${this.listeningPort}`,
          dataDir: this.dataDir,
          secretStorage: this.vault.backend,
          apiTokenEnabled: Boolean(this.apiToken),
        });
        resolveListen(this.listeningPort);
      });
    });
  }

  getPort(): number {
    return this.listeningPort;
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.agent.shutdown();
    this.discovery.stop();
    await this.adapter.disconnect('Server shutting down').catch(() => undefined);

    for (const ws of this.wsClients) {
      try {
        ws.close();
      } catch {
        // ignore
      }
    }
    this.wsClients.clear();

    await new Promise<void>((resolveClose) => {
      this.wss.close(() => {
        this.httpServer.close(() => resolveClose());
      });
    });

    this.db.close();
  }
}
