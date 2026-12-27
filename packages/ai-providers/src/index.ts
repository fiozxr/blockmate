import { randomUUID } from 'node:crypto';
import type {
  AIProviderCapabilities,
  AIProviderConfig,
  AIProviderCreateInput,
  AIProviderStatus,
  AIProviderType,
  AIProviderUpdateInput,
  AITaskRole,
  AIModelRouting,
} from '@blockmate/shared-types';
import {
  ConcurrencyLimiter,
  resolveModelRoute,
  trimMessagesToBudget,
  type AIProviderClient,
  type GenerateRequest,
  type GenerateResponse,
  type ToolCall,
} from '@blockmate/ai-core';
import { BlockmateError, type SecretVault } from '@blockmate/core';
import type { BlockmateDatabase } from '@blockmate/storage';
import type { SubsystemLogger } from '@blockmate/logging';

// ---------------------------------------------------------------------------
// Ollama Provider Client (http://localhost:11434)
// ---------------------------------------------------------------------------

export class OllamaProviderClient implements AIProviderClient {
  constructor(
    public readonly config: AIProviderConfig,
    private readonly logger?: SubsystemLogger,
  ) {}

  private normalizeBaseUrl(): string {
    return this.config.baseUrl.replace(/\/+$/, '');
  }

  async listModels(): Promise<string[]> {
    const res = await fetch(`${this.normalizeBaseUrl()}/api/tags`, {
      signal: AbortSignal.timeout(Math.min(this.config.timeoutMs, 10000)),
    });
    if (!res.ok) {
      throw new BlockmateError('AI_PROVIDER_UNAVAILABLE', `Ollama returned HTTP ${res.status}`);
    }
    const json = (await res.json()) as { models?: Array<{ name?: string }> };
    return (json.models ?? []).map((m) => m.name).filter((n): n is string => Boolean(n));
  }

  async detectCapabilities(model: string): Promise<Partial<AIProviderCapabilities>> {
    try {
      const res = await fetch(`${this.normalizeBaseUrl()}/api/show`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model }),
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) return { streaming: true };
      const json = (await res.json()) as { capabilities?: string[]; template?: string };
      const caps = json.capabilities ?? [];
      const hasTools =
        caps.includes('tools') ||
        (typeof json.template === 'string' && json.template.includes('.Tools'));
      return {
        streaming: true,
        toolCalling: hasTools,
        structuredOutput: true,
      };
    } catch {
      return { streaming: true };
    }
  }

  async testConnection(): Promise<AIProviderStatus> {
    const start = Date.now();
    try {
      const models = await this.listModels();
      const latencyMs = Date.now() - start;
      const detected = models.includes(this.config.model)
        ? await this.detectCapabilities(this.config.model)
        : undefined;
      return {
        id: this.config.id,
        reachable: true,
        lastCheckedAt: Date.now(),
        latencyMs,
        availableModels: models,
        detectedCapabilities: detected,
      };
    } catch (err) {
      return {
        id: this.config.id,
        reachable: false,
        lastCheckedAt: Date.now(),
        availableModels: [],
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  async generate(request: GenerateRequest): Promise<GenerateResponse> {
    const start = Date.now();
    const model = request.model ?? this.config.model;
    const timeoutMs = request.timeoutMs ?? this.config.timeoutMs;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error('Ollama request timeout')), timeoutMs);

    const onExternalAbort = () => controller.abort(request.signal?.reason);
    request.signal?.addEventListener('abort', onExternalAbort, { once: true });

    const stream = Boolean(request.onToken) && this.config.capabilities.streaming;

    const body: Record<string, unknown> = {
      model,
      messages: request.messages.map((m) => ({
        role: m.role === 'tool' ? 'user' : m.role,
        content: m.content,
      })),
      stream,
      options: {
        temperature: request.temperature ?? this.config.temperature,
        top_p: request.topP ?? this.config.topP,
        num_predict: request.maxTokens ?? this.config.maxOutputTokens,
        ...(this.config.contextLength ? { num_ctx: this.config.contextLength } : {}),
      },
    };

    if (request.jsonMode && !request.tools?.length) {
      body['format'] = 'json';
    }
    const sentTools = Boolean(request.tools && request.tools.length > 0 && this.config.capabilities.toolCalling);
    if (sentTools && request.tools) {
      body['tools'] = request.tools.map((t) => ({
        type: 'function',
        function: {
          name: t.name,
          description: t.description,
          parameters: t.parameters,
        },
      }));
    }

    try {
      let res = await fetch(`${this.normalizeBaseUrl()}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: controller.signal,
      });

      // Automatic graceful fallback: if this Ollama model rejects native `tools` (HTTP 400),
      // retry immediately in JSON mode without `tools` so actions still work via JSON!
      let consumedErrText = '';
      if (res.status === 400 && sentTools) {
        consumedErrText = await res.text().catch(() => '');
        if (/tool|support/i.test(consumedErrText)) {
          this.logger?.warn('Ollama model does not support native tools; retrying in JSON mode', { model });
          delete body['tools'];
          if (request.jsonMode) body['format'] = 'json';
          consumedErrText = '';
          res = await fetch(`${this.normalizeBaseUrl()}/api/chat`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
            signal: controller.signal,
          });
        }
      }

      if (!res.ok) {
        const text = consumedErrText || (await res.text().catch(() => ''));
        if (res.status === 404) {
          let hint = `Run: ollama pull ${model}`;
          try {
            const installed = await this.listModels();
            if (installed.length > 0) {
              hint = `Installed local models: ${installed.slice(0, 6).join(', ')}. Switch model in AI Providers or run: ollama pull ${model}`;
            }
          } catch {
            // keep default pull hint
          }
          throw new BlockmateError('AI_MODEL_NOT_FOUND', `Ollama model "${model}" not found. ${hint}`);
        }
        throw new BlockmateError('AI_PROVIDER_UNAVAILABLE', `Ollama HTTP ${res.status}: ${text.slice(0, 200)}`);
      }

      if (stream && res.body) {
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        let content = '';
        let promptTokens = 0;
        let completionTokens = 0;
        const toolCalls: ToolCall[] = [];

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split('\n');
          buffer = lines.pop() ?? '';
          for (const line of lines) {
            const trimmed = line.trim();
            if (!trimmed) continue;
            try {
              const chunk = JSON.parse(trimmed) as {
                message?: {
                  content?: string;
                  tool_calls?: Array<{ function?: { name?: string; arguments?: Record<string, unknown> } }>;
                };
                prompt_eval_count?: number;
                eval_count?: number;
              };
              if (chunk.message?.content) {
                content += chunk.message.content;
                request.onToken?.(chunk.message.content);
              }
              if (chunk.message?.tool_calls) {
                for (const tc of chunk.message.tool_calls) {
                  if (tc.function?.name) {
                    toolCalls.push({
                      id: randomUUID(),
                      name: tc.function.name,
                      arguments: tc.function.arguments ?? {},
                    });
                  }
                }
              }
              if (typeof chunk.prompt_eval_count === 'number') promptTokens = chunk.prompt_eval_count;
              if (typeof chunk.eval_count === 'number') completionTokens = chunk.eval_count;
            } catch {
              this.logger?.debug('Skipped malformed Ollama stream line');
            }
          }
        }

        return {
          content,
          model,
          providerId: this.config.id,
          toolCalls,
          promptTokens,
          completionTokens,
          latencyMs: Date.now() - start,
        };
      }

      const json = (await res.json()) as {
        message?: {
          content?: string;
          tool_calls?: Array<{ function?: { name?: string; arguments?: Record<string, unknown> } }>;
        };
        prompt_eval_count?: number;
        eval_count?: number;
        done_reason?: string;
      };

      const toolCalls: ToolCall[] = [];
      for (const tc of json.message?.tool_calls ?? []) {
        if (tc.function?.name) {
          toolCalls.push({
            id: randomUUID(),
            name: tc.function.name,
            arguments: tc.function.arguments ?? {},
          });
        }
      }

      return {
        content: json.message?.content ?? '',
        model,
        providerId: this.config.id,
        toolCalls,
        promptTokens: json.prompt_eval_count ?? 0,
        completionTokens: json.eval_count ?? 0,
        latencyMs: Date.now() - start,
        finishReason: json.done_reason,
      };
    } catch (err) {
      if (err instanceof BlockmateError) throw err;
      const isAbort = err instanceof Error && err.name === 'AbortError';
      throw new BlockmateError(
        isAbort ? 'AI_PROVIDER_TIMEOUT' : 'AI_PROVIDER_UNAVAILABLE',
        isAbort ? `Ollama request timed out after ${timeoutMs}ms` : `Ollama request failed: ${err instanceof Error ? err.message : String(err)}`,
        { cause: err },
      );
    } finally {
      clearTimeout(timer);
      request.signal?.removeEventListener('abort', onExternalAbort);
    }
  }
}

// ---------------------------------------------------------------------------
// OpenAI-Compatible Provider Client (OpenAI, OpenRouter, vLLM, LM Studio, etc.)
// ---------------------------------------------------------------------------

export class OpenAICompatibleProviderClient implements AIProviderClient {
  constructor(
    public readonly config: AIProviderConfig,
    private readonly getApiKey: () => string | null,
    private readonly logger?: SubsystemLogger,
  ) {}

  private normalizeEndpoint(path: string): string {
    const base = this.config.baseUrl.replace(/\/+$/, '');
    if (base.endsWith('/v1') && path.startsWith('/v1/')) {
      return `${base}${path.slice(3)}`;
    }
    return `${base}${path}`;
  }

  private buildHeaders(): Record<string, string> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    const key = this.getApiKey();
    if (key) {
      headers['Authorization'] = `Bearer ${key}`;
    }
    return headers;
  }

  async listModels(): Promise<string[]> {
    const res = await fetch(this.normalizeEndpoint('/v1/models'), {
      headers: this.buildHeaders(),
      signal: AbortSignal.timeout(Math.min(this.config.timeoutMs, 10000)),
    });
    if (res.status === 401 || res.status === 403) {
      throw new BlockmateError('AI_AUTH_FAILED', `Authentication rejected (HTTP ${res.status})`);
    }
    if (!res.ok) {
      throw new BlockmateError('AI_PROVIDER_UNAVAILABLE', `Provider returned HTTP ${res.status}`);
    }
    const json = (await res.json()) as { data?: Array<{ id?: string }> };
    return (json.data ?? []).map((m) => m.id).filter((id): id is string => Boolean(id));
  }

  async testConnection(): Promise<AIProviderStatus> {
    const start = Date.now();
    try {
      let models: string[] = [];
      try {
        models = await this.listModels();
      } catch (listErr) {
        if (listErr instanceof BlockmateError && listErr.code === 'AI_AUTH_FAILED') {
          throw listErr;
        }
        // Some gateways do not expose /v1/models; fall back to a tiny completion probe.
        await this.generate({
          messages: [{ role: 'user', content: 'Reply with ok.' }],
          maxTokens: 8,
          timeoutMs: 15000,
        });
      }
      return {
        id: this.config.id,
        reachable: true,
        lastCheckedAt: Date.now(),
        latencyMs: Date.now() - start,
        availableModels: models,
      };
    } catch (err) {
      return {
        id: this.config.id,
        reachable: false,
        lastCheckedAt: Date.now(),
        availableModels: [],
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  async generate(request: GenerateRequest): Promise<GenerateResponse> {
    const start = Date.now();
    const model = request.model ?? this.config.model;
    const timeoutMs = request.timeoutMs ?? this.config.timeoutMs;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error('Provider request timeout')), timeoutMs);

    const onExternalAbort = () => controller.abort(request.signal?.reason);
    request.signal?.addEventListener('abort', onExternalAbort, { once: true });

    const stream = Boolean(request.onToken) && this.config.capabilities.streaming;

    const body: Record<string, unknown> = {
      model,
      messages: request.messages.map((m) => {
        const msg: Record<string, unknown> = {
          role: m.role,
          content: m.toolCalls?.length && !m.content ? null : m.content,
        };
        if (m.name) msg['name'] = m.name;
        if (m.toolCallId) msg['tool_call_id'] = m.toolCallId;
        if (m.toolCalls && m.toolCalls.length > 0) {
          msg['tool_calls'] = m.toolCalls.map((tc) => ({
            id: tc.id,
            type: 'function',
            function: {
              name: tc.name,
              arguments: JSON.stringify(tc.arguments ?? {}),
            },
          }));
        }
        return msg;
      }),
      temperature: request.temperature ?? this.config.temperature,
      top_p: request.topP ?? this.config.topP,
      max_tokens: request.maxTokens ?? this.config.maxOutputTokens,
      stream,
    };

    const sentFormat = Boolean(request.jsonMode && this.config.capabilities.structuredOutput && !request.tools?.length);
    if (sentFormat) {
      body['response_format'] = { type: 'json_object' };
    }
    const sentOaiTools = Boolean(request.tools && request.tools.length > 0 && this.config.capabilities.toolCalling);
    if (sentOaiTools && request.tools) {
      body['tools'] = request.tools.map((t) => ({
        type: 'function',
        function: {
          name: t.name,
          description: t.description,
          parameters: t.parameters,
        },
      }));
      body['tool_choice'] = 'auto';
    }

    try {
      let res = await fetch(this.normalizeEndpoint('/v1/chat/completions'), {
        method: 'POST',
        headers: this.buildHeaders(),
        body: JSON.stringify(body),
        signal: controller.signal,
      });

      // Automatic fallback if an OpenAI-compatible gateway/model rejects `tools` or `response_format`
      let consumedErrText = '';
      if (res.status === 400 && (sentOaiTools || sentFormat)) {
        consumedErrText = await res.text().catch(() => '');
        if (/tool|function|response_format|json_object|unsupported|extra_forbidden|unrecognized/i.test(consumedErrText)) {
          this.logger?.warn('Provider rejected tools/response_format; retrying without them', {
            model,
            reason: consumedErrText.slice(0, 180),
          });
          delete body['tools'];
          delete body['tool_choice'];
          delete body['response_format'];
          consumedErrText = '';
          res = await fetch(this.normalizeEndpoint('/v1/chat/completions'), {
            method: 'POST',
            headers: this.buildHeaders(),
            body: JSON.stringify(body),
            signal: controller.signal,
          });
        }
      }

      if (res.status === 401 || res.status === 403) {
        throw new BlockmateError('AI_AUTH_FAILED', `API key rejected (HTTP ${res.status})`, {
          recoverable: false,
        });
      }
      if (res.status === 429) {
        throw new BlockmateError('AI_RATE_LIMITED', 'AI provider rate limit exceeded');
      }
      if (!res.ok) {
        const errText = consumedErrText || (await res.text().catch(() => ''));
        throw new BlockmateError(
          res.status === 404 ? 'AI_MODEL_NOT_FOUND' : 'AI_PROVIDER_UNAVAILABLE',
          `OpenAI-compatible API HTTP ${res.status}: ${errText.slice(0, 260)}`,
        );
      }

      const parseToolArgs = (raw: unknown): Record<string, unknown> => {
        if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
          return raw as Record<string, unknown>;
        }
        if (typeof raw === 'string' && raw.trim().length > 0) {
          try {
            const parsed = JSON.parse(raw);
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
              return parsed as Record<string, unknown>;
            }
          } catch {
            // fall through
          }
        }
        return {};
      };

      if (stream && res.body) {
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        let content = '';
        let finishReason: string | undefined;
        const streamCalls = new Map<number, { id: string; name: string; args: string }>();

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split('\n');
          buffer = lines.pop() ?? '';
          for (const line of lines) {
            const trimmed = line.trim();
            if (!trimmed.startsWith('data:')) continue;
            const data = trimmed.slice(5).trim();
            if (data === '[DONE]') continue;
            try {
              const chunk = JSON.parse(data) as {
                choices?: Array<{
                  delta?: {
                    content?: string;
                    tool_calls?: Array<{
                      index?: number;
                      id?: string;
                      function?: { name?: string; arguments?: string };
                    }>;
                  };
                  finish_reason?: string | null;
                }>;
              };
              const choice = chunk.choices?.[0];
              if (choice?.delta?.content) {
                content += choice.delta.content;
                request.onToken?.(choice.delta.content);
              }
              if (choice?.delta?.tool_calls) {
                for (const tc of choice.delta.tool_calls) {
                  const idx = tc.index ?? 0;
                  const entry = streamCalls.get(idx) ?? { id: tc.id ?? randomUUID(), name: '', args: '' };
                  if (tc.id) entry.id = tc.id;
                  if (tc.function?.name) entry.name += tc.function.name;
                  if (tc.function?.arguments) entry.args += tc.function.arguments;
                  streamCalls.set(idx, entry);
                }
              }
              if (choice?.finish_reason) finishReason = choice.finish_reason;
            } catch {
              this.logger?.debug('Skipped malformed SSE chunk');
            }
          }
        }

        const toolCalls: ToolCall[] = [];
        for (const [, tc] of [...streamCalls.entries()].sort((a, b) => a[0] - b[0])) {
          if (tc.name) {
            toolCalls.push({ id: tc.id, name: tc.name, arguments: parseToolArgs(tc.args) });
          }
        }

        return {
          content,
          model,
          providerId: this.config.id,
          toolCalls,
          promptTokens: 0,
          completionTokens: 0,
          latencyMs: Date.now() - start,
          finishReason,
        };
      }

      const json = (await res.json()) as {
        model?: string;
        choices?: Array<{
          message?: {
            content?: string | null;
            tool_calls?: Array<{
              id?: string;
              function?: { name?: string; arguments?: string | Record<string, unknown> };
            }>;
            function_call?: { name?: string; arguments?: string | Record<string, unknown> };
          };
          finish_reason?: string;
        }>;
        usage?: { prompt_tokens?: number; completion_tokens?: number };
      };

      const choice = json.choices?.[0];
      const toolCalls: ToolCall[] = [];
      for (const tc of choice?.message?.tool_calls ?? []) {
        if (tc.function?.name) {
          toolCalls.push({
            id: tc.id ?? randomUUID(),
            name: tc.function.name,
            arguments: parseToolArgs(tc.function.arguments),
          });
        }
      }
      if (toolCalls.length === 0 && choice?.message?.function_call?.name) {
        toolCalls.push({
          id: randomUUID(),
          name: choice.message.function_call.name,
          arguments: parseToolArgs(choice.message.function_call.arguments),
        });
      }

      return {
        content: choice?.message?.content ?? '',
        model: json.model ?? model,
        providerId: this.config.id,
        toolCalls,
        promptTokens: json.usage?.prompt_tokens ?? 0,
        completionTokens: json.usage?.completion_tokens ?? 0,
        latencyMs: Date.now() - start,
        finishReason: choice?.finish_reason,
      };
    } catch (err) {
      if (err instanceof BlockmateError) throw err;
      const isAbort = err instanceof Error && err.name === 'AbortError';
      throw new BlockmateError(
        isAbort ? 'AI_PROVIDER_TIMEOUT' : 'AI_PROVIDER_UNAVAILABLE',
        isAbort ? `Provider request timed out after ${timeoutMs}ms` : `Provider request failed: ${err instanceof Error ? err.message : String(err)}`,
        { cause: err },
      );
    } finally {
      clearTimeout(timer);
      request.signal?.removeEventListener('abort', onExternalAbort);
    }
  }
}

// ---------------------------------------------------------------------------
// Provider Manager (CRUD, secret storage, routing, backoff, metrics)
// ---------------------------------------------------------------------------

interface ProviderRow {
  id: string;
  name: string;
  type: AIProviderType;
  base_url: string;
  model: string;
  secret_key_ref: string | null;
  timeout_ms: number;
  context_length: number | null;
  temperature: number;
  top_p: number;
  max_output_tokens: number;
  capabilities_json: string;
  is_active: number;
  created_at: number;
  updated_at: number;
}

export interface ProviderMetrics {
  requestsTotal: number;
  requestsFailed: number;
  avgLatencyMs: number;
  promptTokens: number;
  completionTokens: number;
}

export class AIProviderManager {
  private readonly limiter: ConcurrencyLimiter;
  private readonly clients = new Map<string, AIProviderClient>();
  private readonly statuses = new Map<string, AIProviderStatus>();
  private readonly inFlight = new Map<string, Promise<GenerateResponse>>();
  private readonly listeners = new Set<(providers: AIProviderConfig[]) => void>();
  private readonly backoffUntil = new Map<string, { until: number; failures: number; reason: string }>();

  public metrics: ProviderMetrics = {
    requestsTotal: 0,
    requestsFailed: 0,
    avgLatencyMs: 0,
    promptTokens: 0,
    completionTokens: 0,
  };
  private latencySamples = 0;

  constructor(
    private readonly db: BlockmateDatabase,
    private readonly vault: SecretVault,
    private readonly logger?: SubsystemLogger,
    maxConcurrent = 1,
  ) {
    this.limiter = new ConcurrencyLimiter(maxConcurrent);
    this.ensureDefaultOllama();
    this.reloadClients();
  }

  private ensureDefaultOllama(): void {
    const row = this.db.db.prepare('SELECT COUNT(*) AS cnt FROM ai_providers').get() as { cnt: number };
    if (row.cnt > 0) return;

    const baseUrl = process.env['OLLAMA_BASE_URL'] || 'http://localhost:11434';
    const created = this.createProvider({
      name: 'Local Ollama',
      type: 'ollama',
      baseUrl,
      model: 'qwen2.5:7b',
      timeoutMs: 60000,
      temperature: 0.4,
      topP: 0.9,
      maxOutputTokens: 1024,
      capabilities: { streaming: true, toolCalling: true, structuredOutput: true },
    });
    this.setActiveProvider(created.id);
  }

  private rowToConfig(row: ProviderRow): AIProviderConfig {
    let capabilities: AIProviderCapabilities = {
      streaming: true,
      toolCalling: true,
      structuredOutput: true,
    };
    try {
      const parsed = JSON.parse(row.capabilities_json) as Partial<AIProviderCapabilities>;
      capabilities = {
        streaming: parsed.streaming ?? true,
        toolCalling: parsed.toolCalling ?? true,
        structuredOutput: parsed.structuredOutput ?? true,
      };
    } catch {
      // use defaults
    }
    return {
      id: row.id,
      name: row.name,
      type: row.type,
      baseUrl: row.base_url,
      model: row.model,
      hasApiKey: row.secret_key_ref ? this.vault.hasSecret(row.secret_key_ref) : false,
      timeoutMs: row.timeout_ms,
      contextLength: row.context_length ?? undefined,
      temperature: row.temperature,
      topP: row.top_p,
      maxOutputTokens: row.max_output_tokens,
      capabilities,
      isActive: row.is_active === 1,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  private reloadClients(): void {
    this.clients.clear();
    const rows = this.db.db
      .prepare('SELECT * FROM ai_providers ORDER BY created_at ASC')
      .all() as unknown as ProviderRow[];
    for (const row of rows) {
      const cfg = this.rowToConfig(row);
      const client =
        cfg.type === 'ollama'
          ? new OllamaProviderClient(cfg, this.logger)
          : new OpenAICompatibleProviderClient(
              cfg,
              () => (row.secret_key_ref ? this.vault.getSecret(row.secret_key_ref) : null),
              this.logger,
            );
      this.clients.set(cfg.id, client);
    }
  }

  onChange(listener: (providers: AIProviderConfig[]) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emitChange(): void {
    const list = this.listProviders();
    for (const listener of this.listeners) {
      listener(list);
    }
  }

  setMaxConcurrent(n: number): void {
    this.limiter.setMaxConcurrent(n);
  }

  listProviders(): AIProviderConfig[] {
    const rows = this.db.db
      .prepare('SELECT * FROM ai_providers ORDER BY created_at ASC')
      .all() as unknown as ProviderRow[];
    return rows.map((r) => this.rowToConfig(r));
  }

  getProvider(id: string): AIProviderConfig | null {
    const row = this.db.db.prepare('SELECT * FROM ai_providers WHERE id = ?').get(id) as
      | ProviderRow
      | undefined;
    return row ? this.rowToConfig(row) : null;
  }

  getActiveProvider(): AIProviderConfig | null {
    const row = this.db.db
      .prepare('SELECT * FROM ai_providers WHERE is_active = 1 LIMIT 1')
      .get() as ProviderRow | undefined;
    return row ? this.rowToConfig(row) : null;
  }

  getStatus(id: string): AIProviderStatus | null {
    return this.statuses.get(id) ?? null;
  }

  getAvailability(): { available: boolean; reason: string | null } {
    const active = this.getActiveProvider();
    if (!active) return { available: false, reason: 'No active AI provider configured' };
    const backoff = this.backoffUntil.get(active.id);
    if (backoff && Date.now() < backoff.until) {
      return { available: false, reason: backoff.reason };
    }
    return { available: true, reason: null };
  }

  createProvider(input: AIProviderCreateInput): AIProviderConfig {
    const id = randomUUID();
    const now = Date.now();
    const secretRef = input.apiKey ? `ai_provider_key:${id}` : null;
    if (secretRef && input.apiKey) {
      this.vault.setSecret(secretRef, input.apiKey);
    }

    this.db.db
      .prepare(
        `INSERT INTO ai_providers (
          id, name, type, base_url, model, secret_key_ref, timeout_ms, context_length,
          temperature, top_p, max_output_tokens, capabilities_json, is_active, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
      )
      .run(
        id,
        input.name,
        input.type,
        input.baseUrl,
        input.model,
        secretRef,
        input.timeoutMs,
        input.contextLength ?? null,
        input.temperature,
        input.topP,
        input.maxOutputTokens,
        JSON.stringify(input.capabilities),
        now,
        now,
      );

    this.reloadClients();
    this.emitChange();
    this.logger?.info('Created AI provider', { id, name: input.name, type: input.type, model: input.model });
    return this.getProvider(id)!;
  }

  updateProvider(id: string, input: AIProviderUpdateInput): AIProviderConfig {
    const row = this.db.db.prepare('SELECT * FROM ai_providers WHERE id = ?').get(id) as
      | ProviderRow
      | undefined;
    if (!row) {
      throw new BlockmateError('CONFIG_VALIDATION_ERROR', `Provider not found: ${id}`);
    }

    let secretRef = row.secret_key_ref;
    if (input.clearApiKey && secretRef) {
      this.vault.deleteSecret(secretRef);
      secretRef = null;
    } else if (input.apiKey && input.apiKey.trim().length > 0) {
      secretRef = secretRef ?? `ai_provider_key:${id}`;
      this.vault.setSecret(secretRef, input.apiKey.trim());
    }

    const existingCaps = JSON.parse(row.capabilities_json) as AIProviderCapabilities;
    const mergedCaps = { ...existingCaps, ...(input.capabilities ?? {}) };

    this.db.db
      .prepare(
        `UPDATE ai_providers SET
          name = ?, type = ?, base_url = ?, model = ?, secret_key_ref = ?,
          timeout_ms = ?, context_length = ?, temperature = ?, top_p = ?,
          max_output_tokens = ?, capabilities_json = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        input.name ?? row.name,
        input.type ?? row.type,
        input.baseUrl ?? row.base_url,
        input.model ?? row.model,
        secretRef,
        input.timeoutMs ?? row.timeout_ms,
        input.contextLength !== undefined ? input.contextLength : row.context_length,
        input.temperature ?? row.temperature,
        input.topP ?? row.top_p,
        input.maxOutputTokens ?? row.max_output_tokens,
        JSON.stringify(mergedCaps),
        Date.now(),
        id,
      );

    this.backoffUntil.delete(id);
    this.reloadClients();
    this.emitChange();
    return this.getProvider(id)!;
  }

  deleteProvider(id: string): boolean {
    const row = this.db.db
      .prepare('SELECT secret_key_ref FROM ai_providers WHERE id = ?')
      .get(id) as { secret_key_ref: string | null } | undefined;
    if (!row) return false;
    if (row.secret_key_ref) {
      this.vault.deleteSecret(row.secret_key_ref);
    }
    this.db.db.prepare('DELETE FROM ai_providers WHERE id = ?').run(id);
    this.clients.delete(id);
    this.statuses.delete(id);
    this.backoffUntil.delete(id);
    this.emitChange();
    return true;
  }

  setActiveProvider(id: string): AIProviderConfig {
    const existing = this.getProvider(id);
    if (!existing) {
      throw new BlockmateError('CONFIG_VALIDATION_ERROR', `Provider not found: ${id}`);
    }
    this.db.transaction(() => {
      this.db.db.prepare('UPDATE ai_providers SET is_active = 0').run();
      this.db.db.prepare('UPDATE ai_providers SET is_active = 1 WHERE id = ?').run(id);
    });
    this.reloadClients();
    this.emitChange();
    return this.getProvider(id)!;
  }

  async testProvider(id: string): Promise<AIProviderStatus> {
    const client = this.clients.get(id);
    if (!client) {
      throw new BlockmateError('CONFIG_VALIDATION_ERROR', `Provider not found: ${id}`);
    }
    const status = await client.testConnection();
    this.statuses.set(id, status);
    if (status.reachable) {
      this.backoffUntil.delete(id);
    }
    return status;
  }

  async generateForRole(
    role: AITaskRole,
    request: GenerateRequest,
    routing: AIModelRouting = {},
    tokenBudget = 3072,
    dedupeKey?: string,
  ): Promise<GenerateResponse> {
    const active = this.getActiveProvider();
    const route = resolveModelRoute(role, active?.id ?? null, active?.model ?? '', routing);
    if (!route) {
      throw new BlockmateError('AI_PROVIDER_UNAVAILABLE', 'No active AI provider configured');
    }

    // Never silently switch providers; strictly honor the resolved provider.
    const client = this.clients.get(route.providerId);
    if (!client) {
      throw new BlockmateError(
        'AI_PROVIDER_UNAVAILABLE',
        `Configured provider ${route.providerId} is missing`,
      );
    }

    const backoff = this.backoffUntil.get(route.providerId);
    if (backoff && Date.now() < backoff.until) {
      throw new BlockmateError(
        'AI_PROVIDER_UNAVAILABLE',
        `Provider temporarily paused after failure: ${backoff.reason}`,
      );
    }

    if (dedupeKey && this.inFlight.has(dedupeKey)) {
      return this.inFlight.get(dedupeKey)!;
    }

    const trimmedMessages = trimMessagesToBudget(request.messages, tokenBudget);

    const execPromise = this.limiter.run(async () => {
      this.metrics.requestsTotal++;
      try {
        const res = await client.generate({
          ...request,
          model: request.model ?? route.model,
          messages: trimmedMessages,
        });
        this.backoffUntil.delete(route.providerId);
        this.latencySamples++;
        this.metrics.avgLatencyMs =
          this.metrics.avgLatencyMs + (res.latencyMs - this.metrics.avgLatencyMs) / this.latencySamples;
        this.metrics.promptTokens += res.promptTokens;
        this.metrics.completionTokens += res.completionTokens;
        return res;
      } catch (err) {
        this.metrics.requestsFailed++;
        const prev = this.backoffUntil.get(route.providerId);
        const failures = (prev?.failures ?? 0) + 1;
        const delayMs = Math.min(30000, 1500 * Math.pow(2, failures - 1));
        const reason = err instanceof Error ? err.message : String(err);
        this.backoffUntil.set(route.providerId, {
          until: Date.now() + delayMs,
          failures,
          reason,
        });
        this.logger?.warn('AI provider request failed; backing off', {
          providerId: route.providerId,
          role,
          failures,
          retryInMs: delayMs,
          error: reason,
        });
        throw err;
      }
    }, request.signal);

    if (dedupeKey) {
      this.inFlight.set(dedupeKey, execPromise);
      execPromise.finally(() => this.inFlight.delete(dedupeKey)).catch(() => undefined);
    }

    return execPromise;
  }
}
