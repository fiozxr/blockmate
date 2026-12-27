import type {
  AIModelRouting,
  AIProviderCapabilities,
  AIProviderConfig,
  AIProviderStatus,
  AITaskRole,
} from '@blockmate/shared-types';

export interface ChatCompletionMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  name?: string;
  toolCallId?: string;
  toolCalls?: ToolCall[];
}

export interface ToolDefinition {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface ToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

export interface GenerateRequest {
  messages: ChatCompletionMessage[];
  model?: string;
  temperature?: number;
  topP?: number;
  maxTokens?: number;
  timeoutMs?: number;
  jsonMode?: boolean;
  tools?: ToolDefinition[];
  signal?: AbortSignal;
  onToken?: (delta: string) => void;
}

export interface GenerateResponse {
  content: string;
  model: string;
  providerId: string;
  toolCalls: ToolCall[];
  promptTokens: number;
  completionTokens: number;
  latencyMs: number;
  finishReason?: string;
}

export interface AIProviderClient {
  readonly config: AIProviderConfig;
  testConnection(): Promise<AIProviderStatus>;
  listModels(): Promise<string[]>;
  detectCapabilities?(model: string): Promise<Partial<AIProviderCapabilities>>;
  generate(request: GenerateRequest): Promise<GenerateResponse>;
}

export interface ResolvedModelRoute {
  providerId: string;
  model: string;
  role: AITaskRole;
}

/**
 * Simple deterministic token estimator (~4 chars/token) for budgeting prompts
 * without requiring a heavy native tokenizer dependency.
 */
export function estimateTokens(text: string): number {
  if (!text) return 0;
  return Math.ceil(text.length / 4);
}

/**
 * Trims oldest non-system conversation messages so the total prompt stays
 * inside the configured token budget.
 */
export function trimMessagesToBudget(
  messages: ChatCompletionMessage[],
  maxTokens: number,
): ChatCompletionMessage[] {
  const systemMsgs = messages.filter((m) => m.role === 'system');
  const otherMsgs = messages.filter((m) => m.role !== 'system');

  let used = systemMsgs.reduce((acc, m) => acc + estimateTokens(m.content) + 4, 0);
  const kept: ChatCompletionMessage[] = [];

  for (let i = otherMsgs.length - 1; i >= 0; i--) {
    const msg = otherMsgs[i]!;
    const cost = estimateTokens(msg.content) + 4;
    if (kept.length > 0 && used + cost > maxTokens) {
      break;
    }
    kept.unshift(msg);
    used += cost;
  }

  return [...systemMsgs, ...kept];
}

/**
 * Extracts a JSON object or array from an LLM response that may wrap output
 * in markdown fences or short prose.
 */
export function extractJsonFromText(text: string): unknown {
  const trimmed = text.trim();
  if (!trimmed) {
    throw new Error('Empty AI response');
  }
  // 1. Direct parse
  try {
    return JSON.parse(trimmed);
  } catch {
    // continue
  }
  // 2. Markdown code fence
  const fence = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed);
  if (fence?.[1]) {
    return JSON.parse(fence[1].trim());
  }
  // 3. First {...} or [...] block
  const startObj = trimmed.indexOf('{');
  const endObj = trimmed.lastIndexOf('}');
  if (startObj !== -1 && endObj > startObj) {
    return JSON.parse(trimmed.slice(startObj, endObj + 1));
  }
  const startArr = trimmed.indexOf('[');
  const endArr = trimmed.lastIndexOf(']');
  if (startArr !== -1 && endArr > startArr) {
    return JSON.parse(trimmed.slice(startArr, endArr + 1));
  }
  throw new Error('Could not parse valid JSON from AI response');
}

export function resolveModelRoute(
  role: AITaskRole,
  activeProviderId: string | null,
  activeModel: string,
  routing: AIModelRouting,
): ResolvedModelRoute | null {
  const override = routing[role];
  if (override?.providerId && override.model) {
    return { providerId: override.providerId, model: override.model, role };
  }
  if (!activeProviderId) return null;
  return { providerId: activeProviderId, model: activeModel, role };
}

/**
 * Bounded concurrency semaphore for LLM requests so modest hardware never gets
 * flooded with parallel inference calls.
 */
export class ConcurrencyLimiter {
  private active = 0;
  private readonly queue: Array<() => void> = [];

  constructor(private maxConcurrent: number) {}

  setMaxConcurrent(n: number): void {
    this.maxConcurrent = Math.max(1, Math.min(8, Math.floor(n)));
    this.drain();
  }

  getActiveCount(): number {
    return this.active;
  }

  getQueueLength(): number {
    return this.queue.length;
  }

  async run<T>(fn: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    if (signal?.aborted) {
      throw new DOMException('Aborted before execution', 'AbortError');
    }

    if (this.active >= this.maxConcurrent) {
      await new Promise<void>((resolve, reject) => {
        const onAbort = () => {
          const idx = this.queue.indexOf(start);
          if (idx !== -1) this.queue.splice(idx, 1);
          reject(new DOMException('Aborted while queued', 'AbortError'));
        };
        const start = () => {
          signal?.removeEventListener('abort', onAbort);
          resolve();
        };
        signal?.addEventListener('abort', onAbort, { once: true });
        this.queue.push(start);
      });
    }

    this.active++;
    try {
      return await fn();
    } finally {
      this.active--;
      this.drain();
    }
  }

  private drain(): void {
    while (this.active < this.maxConcurrent && this.queue.length > 0) {
      const next = this.queue.shift();
      next?.();
    }
  }
}
