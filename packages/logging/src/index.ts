import { randomUUID } from 'node:crypto';
import type { LogEntry, LogLevel, LogSubsystem } from '@blockmate/shared-types';

const LEVEL_WEIGHT: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

const SECRET_KEY_PATTERN =
  /(token|secret|password|apikey|api_key|authorization|chain|xsts|credential|cookie|bearer|jwt|privatekey|private_key)/i;

const SECRET_VALUE_PATTERNS: RegExp[] = [
  /Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi,
  /XBL3\.0\s+x=[^\s"']+/gi,
  /sk-[A-Za-z0-9\-_]{16,}/g,
  /eyJ[A-Za-z0-9\-_]+\.[A-Za-z0-9\-_]+\.[A-Za-z0-9\-_]+/g,
];

/**
 * Redacts potential tokens, JWTs, API keys, and passwords from log strings and objects.
 */
export function redactSecrets(input: unknown, depth = 0): unknown {
  if (depth > 6) return '[MaxDepth]';
  if (typeof input === 'string') {
    let out = input;
    for (const pat of SECRET_VALUE_PATTERNS) {
      out = out.replace(pat, '[REDACTED]');
    }
    return out;
  }
  if (Array.isArray(input)) {
    return input.map((v) => redactSecrets(v, depth + 1));
  }
  if (input && typeof input === 'object') {
    if (input instanceof Error) {
      return {
        name: input.name,
        message: redactSecrets(input.message, depth + 1),
      };
    }
    const result: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(input as Record<string, unknown>)) {
      if (SECRET_KEY_PATTERN.test(key)) {
        result[key] = '[REDACTED]';
      } else {
        result[key] = redactSecrets(val, depth + 1);
      }
    }
    return result;
  }
  return input;
}

export type LogListener = (entry: LogEntry) => void;

export interface LoggerOptions {
  level?: LogLevel;
  maxBufferSize?: number;
  writeToConsole?: boolean;
}

export class LogHub {
  private level: LogLevel;
  private readonly maxBufferSize: number;
  private readonly writeToConsole: boolean;
  private readonly buffer: LogEntry[] = [];
  private readonly listeners = new Set<LogListener>();

  constructor(options: LoggerOptions = {}) {
    this.level = options.level ?? 'info';
    this.maxBufferSize = options.maxBufferSize ?? 1000;
    this.writeToConsole = options.writeToConsole ?? true;
  }

  setLevel(level: LogLevel): void {
    this.level = level;
  }

  getLevel(): LogLevel {
    return this.level;
  }

  subscribe(listener: LogListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  getRecent(limit = 200, filter?: { level?: LogLevel; subsystem?: LogSubsystem }): LogEntry[] {
    let list = this.buffer;
    if (filter?.level) {
      const minW = LEVEL_WEIGHT[filter.level];
      list = list.filter((e) => LEVEL_WEIGHT[e.level] >= minW);
    }
    if (filter?.subsystem) {
      list = list.filter((e) => e.subsystem === filter.subsystem);
    }
    return list.slice(-limit);
  }

  clear(): void {
    this.buffer.length = 0;
  }

  emit(
    level: LogLevel,
    subsystem: LogSubsystem,
    message: string,
    context?: Record<string, unknown>,
  ): void {
    if (LEVEL_WEIGHT[level] < LEVEL_WEIGHT[this.level]) return;

    const entry: LogEntry = {
      id: randomUUID(),
      timestamp: Date.now(),
      level,
      subsystem,
      message: String(redactSecrets(message)),
      context: context ? (redactSecrets(context) as Record<string, unknown>) : undefined,
    };

    this.buffer.push(entry);
    if (this.buffer.length > this.maxBufferSize) {
      this.buffer.splice(0, this.buffer.length - this.maxBufferSize);
    }

    if (this.writeToConsole) {
      const ts = new Date(entry.timestamp).toISOString();
      const ctx = entry.context ? ` ${JSON.stringify(entry.context)}` : '';
      const line = `[${ts}] [${level.toUpperCase()}] [${subsystem}] ${entry.message}${ctx}`;
      if (level === 'error') {
        console.error(line);
      } else if (level === 'warn') {
        console.warn(line);
      } else {
        console.log(line);
      }
    }

    for (const listener of this.listeners) {
      try {
        listener(entry);
      } catch {
        // Never allow a failing log subscriber to disrupt runtime execution.
      }
    }
  }

  child(subsystem: LogSubsystem): SubsystemLogger {
    return new SubsystemLogger(this, subsystem);
  }
}

export class SubsystemLogger {
  constructor(
    private readonly hub: LogHub,
    private readonly subsystem: LogSubsystem,
  ) {}

  debug(message: string, context?: Record<string, unknown>): void {
    this.hub.emit('debug', this.subsystem, message, context);
  }

  info(message: string, context?: Record<string, unknown>): void {
    this.hub.emit('info', this.subsystem, message, context);
  }

  warn(message: string, context?: Record<string, unknown>): void {
    this.hub.emit('warn', this.subsystem, message, context);
  }

  error(message: string, context?: Record<string, unknown>): void {
    this.hub.emit('error', this.subsystem, message, context);
  }
}
