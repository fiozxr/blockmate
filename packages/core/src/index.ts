import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
} from 'node:crypto';
import { spawnSync } from 'node:child_process';
import {
  AppConfigSchema,
  type AppConfig,
  type ErrorCode,
  type StructuredError,
} from '@blockmate/shared-types';
import type { BlockmateDatabase } from '@blockmate/storage';
import type { SubsystemLogger } from '@blockmate/logging';

// ---------------------------------------------------------------------------
// Data Directory Resolution
// ---------------------------------------------------------------------------

export function resolveDataDir(override?: string): string {
  const envDir = override || process.env['BLOCKMATE_DATA_DIR'];
  if (envDir && envDir.trim().length > 0) {
    mkdirSync(envDir, { recursive: true, mode: 0o700 });
    return envDir;
  }
  const xdg = process.env['XDG_DATA_HOME'];
  const base = xdg && xdg.trim().length > 0 ? xdg : join(homedir(), '.local', 'share');
  const dir = join(base, 'blockmate');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

// ---------------------------------------------------------------------------
// Structured Error Helper
// ---------------------------------------------------------------------------

export class BlockmateError extends Error {
  public readonly code: ErrorCode;
  public readonly recoverable: boolean;
  public readonly details?: string;
  public readonly timestamp: number;

  constructor(
    code: ErrorCode,
    message: string,
    options?: { recoverable?: boolean; details?: string; cause?: unknown },
  ) {
    super(message);
    this.name = 'BlockmateError';
    this.code = code;
    this.recoverable = options?.recoverable ?? true;
    this.details = options?.details ?? (options?.cause instanceof Error ? options.cause.message : undefined);
    this.timestamp = Date.now();
  }

  toStructured(): StructuredError {
    return {
      code: this.code,
      message: this.message,
      details: this.details,
      recoverable: this.recoverable,
      timestamp: this.timestamp,
    };
  }
}

export function toStructuredError(
  err: unknown,
  fallbackCode: ErrorCode = 'INTERNAL_ERROR',
): StructuredError {
  if (err instanceof BlockmateError) {
    return err.toStructured();
  }
  const message = err instanceof Error ? err.message : String(err);
  return {
    code: fallbackCode,
    message,
    recoverable: true,
    timestamp: Date.now(),
  };
}

// ---------------------------------------------------------------------------
// Typed Event Bus
// ---------------------------------------------------------------------------

export type EventHandler<T = unknown> = (payload: T) => void;

export class TypedEventBus<Events extends Record<string, unknown>> {
  private readonly handlers = new Map<keyof Events, Set<EventHandler<unknown>>>();

  on<K extends keyof Events>(event: K, handler: EventHandler<Events[K]>): () => void {
    let set = this.handlers.get(event);
    if (!set) {
      set = new Set();
      this.handlers.set(event, set);
    }
    set.add(handler as EventHandler<unknown>);
    return () => this.off(event, handler);
  }

  off<K extends keyof Events>(event: K, handler: EventHandler<Events[K]>): void {
    this.handlers.get(event)?.delete(handler as EventHandler<unknown>);
  }

  emit<K extends keyof Events>(event: K, payload: Events[K]): void {
    const set = this.handlers.get(event);
    if (!set) return;
    for (const handler of set) {
      try {
        handler(payload);
      } catch {
        // Isolate subscriber errors.
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Secret Store (OS Keychain probe + AES-256-GCM Encrypted Fallback)
// ---------------------------------------------------------------------------

export interface SecretPayload {
  ciphertext: string;
  iv: string;
  authTag: string;
}

export class SecretVault {
  public readonly backend: 'os-keychain' | 'encrypted-file';
  private readonly key: Buffer;
  private readonly logger?: SubsystemLogger;

  constructor(
    private readonly dataDir: string,
    private readonly db: BlockmateDatabase,
    logger?: SubsystemLogger,
  ) {
    this.logger = logger;
    const loaded = this.loadOrCreateMasterKey();
    this.key = loaded.key;
    this.backend = loaded.backend;
  }

  private tryOsKeychainRead(): string | null {
    if (process.platform !== 'linux') return null;
    try {
      const check = spawnSync('which', ['secret-tool'], { stdio: 'ignore' });
      if (check.status !== 0) return null;
      const res = spawnSync(
        'secret-tool',
        ['lookup', 'service', 'blockmate', 'account', 'master-key'],
        { encoding: 'utf8', timeout: 2000 },
      );
      if (res.status === 0 && res.stdout && res.stdout.trim().length >= 32) {
        return res.stdout.trim();
      }
    } catch {
      return null;
    }
    return null;
  }

  private tryOsKeychainWrite(hexKey: string): boolean {
    if (process.platform !== 'linux') return false;
    try {
      const check = spawnSync('which', ['secret-tool'], { stdio: 'ignore' });
      if (check.status !== 0) return false;
      const res = spawnSync(
        'secret-tool',
        ['store', '--label=BLOCKMATE Master Key', 'service', 'blockmate', 'account', 'master-key'],
        { input: hexKey, encoding: 'utf8', timeout: 2000 },
      );
      return res.status === 0;
    } catch {
      return false;
    }
  }

  private loadOrCreateMasterKey(): { key: Buffer; backend: 'os-keychain' | 'encrypted-file' } {
    // 1. Explicit env override
    const envPassphrase = process.env['BLOCKMATE_MASTER_KEY'];
    if (envPassphrase && envPassphrase.trim().length > 0) {
      const key = createHash('sha256').update(envPassphrase.trim()).digest();
      return { key, backend: 'encrypted-file' };
    }

    // 2. Try Linux OS keychain (libsecret / secret-tool)
    const osKey = this.tryOsKeychainRead();
    if (osKey) {
      this.logger?.info('Loaded master encryption key from OS keychain');
      return { key: Buffer.from(osKey, 'hex').subarray(0, 32), backend: 'os-keychain' };
    }

    // 3. Fallback: local 0600 keyfile inside dataDir
    const keyFile = join(this.dataDir, '.master.key');
    if (existsSync(keyFile)) {
      const hex = readFileSync(keyFile, 'utf8').trim();
      if (hex.length === 64) {
        return { key: Buffer.from(hex, 'hex'), backend: 'encrypted-file' };
      }
    }

    const raw = randomBytes(32);
    const hex = raw.toString('hex');

    if (this.tryOsKeychainWrite(hex)) {
      this.logger?.info('Stored new master encryption key in OS keychain');
      return { key: raw, backend: 'os-keychain' };
    }

    mkdirSync(this.dataDir, { recursive: true, mode: 0o700 });
    writeFileSync(keyFile, hex, { encoding: 'utf8', mode: 0o600 });
    try {
      chmodSync(keyFile, 0o600);
    } catch {
      // Ignore chmod errors on non-POSIX filesystems
    }
    this.logger?.warn(
      'OS keychain (secret-tool) unavailable; using AES-256-GCM encrypted fallback with 0600 keyfile',
    );
    return { key: raw, backend: 'encrypted-file' };
  }

  encrypt(plaintext: string): SecretPayload {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv);
    const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    const authTag = cipher.getAuthTag();
    return {
      ciphertext: ciphertext.toString('base64'),
      iv: iv.toString('base64'),
      authTag: authTag.toString('base64'),
    };
  }

  decrypt(payload: SecretPayload): string {
    const decipher = createDecipheriv(
      'aes-256-gcm',
      this.key,
      Buffer.from(payload.iv, 'base64'),
    );
    decipher.setAuthTag(Buffer.from(payload.authTag, 'base64'));
    const plain = Buffer.concat([
      decipher.update(Buffer.from(payload.ciphertext, 'base64')),
      decipher.final(),
    ]);
    return plain.toString('utf8');
  }

  setSecret(key: string, plaintext: string): void {
    const enc = this.encrypt(plaintext);
    this.db.db
      .prepare(
        `INSERT INTO secrets (key, ciphertext, iv, auth_tag, updated_at) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET
           ciphertext = excluded.ciphertext,
           iv = excluded.iv,
           auth_tag = excluded.auth_tag,
           updated_at = excluded.updated_at`,
      )
      .run(key, enc.ciphertext, enc.iv, enc.authTag, Date.now());
  }

  getSecret(key: string): string | null {
    const row = this.db.db
      .prepare('SELECT ciphertext, iv, auth_tag FROM secrets WHERE key = ?')
      .get(key) as { ciphertext: string; iv: string; auth_tag: string } | undefined;
    if (!row) return null;
    try {
      return this.decrypt({
        ciphertext: row.ciphertext,
        iv: row.iv,
        authTag: row.auth_tag,
      });
    } catch (err) {
      this.logger?.error('Failed to decrypt secret', { key, error: err });
      return null;
    }
  }

  hasSecret(key: string): boolean {
    const row = this.db.db
      .prepare('SELECT 1 AS ok FROM secrets WHERE key = ?')
      .get(key) as { ok: number } | undefined;
    return Boolean(row);
  }

  deleteSecret(key: string): void {
    this.db.db.prepare('DELETE FROM secrets WHERE key = ?').run(key);
  }
}

// ---------------------------------------------------------------------------
// Configuration Manager
// ---------------------------------------------------------------------------

const CONFIG_SETTING_KEY = 'app_config_v1';

export class ConfigManager {
  private config: AppConfig;
  private readonly listeners = new Set<(cfg: AppConfig) => void>();

  constructor(private readonly db: BlockmateDatabase) {
    const stored = this.db.getSetting<unknown>(CONFIG_SETTING_KEY);
    const parsed = AppConfigSchema.safeParse(stored ?? {});
    this.config = parsed.success ? parsed.data : AppConfigSchema.parse({});
    if (!stored) {
      this.db.setSetting(CONFIG_SETTING_KEY, this.config);
    }
  }

  get(): AppConfig {
    return structuredClone(this.config);
  }

  update(patch: Partial<AppConfig>): AppConfig {
    const merged = {
      application: { ...this.config.application, ...(patch.application ?? {}) },
      minecraft: { ...this.config.minecraft, ...(patch.minecraft ?? {}) },
      ai: { ...this.config.ai, ...(patch.ai ?? {}) },
      agent: { ...this.config.agent, ...(patch.agent ?? {}) },
      performance: { ...this.config.performance, ...(patch.performance ?? {}) },
    };
    const parsed = AppConfigSchema.safeParse(merged);
    if (!parsed.success) {
      throw new BlockmateError('CONFIG_VALIDATION_ERROR', 'Invalid configuration update', {
        details: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '),
      });
    }
    this.config = parsed.data;
    this.db.setSetting(CONFIG_SETTING_KEY, this.config);
    for (const listener of this.listeners) {
      listener(this.get());
    }
    return this.get();
  }

  onChange(listener: (cfg: AppConfig) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}
