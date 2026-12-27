import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  TASK_PRIORITIES,
  type AppConfig,
  type AutonomyMode,
  type ChatMessage,
  type CompanionActivity,
  type CompanionStatus,
  type PerformanceMetrics,
  type WorldSnapshot,
} from '@blockmate/shared-types';
import type { MinecraftAdapter } from '@blockmate/minecraft';
import type { PerceptionStore } from '@blockmate/perception';
import type { MemoryStore } from '@blockmate/memory';
import { BedrockPathfinder } from '@blockmate/navigation';
import type { SkillRegistry } from '@blockmate/skills';
import { TaskScheduler } from '@blockmate/planner';
import {
  buildCompanionSystemPrompt,
  classifyFastIntent,
  type ConversationStore,
} from '@blockmate/conversation';
import { extractJsonFromText } from '@blockmate/ai-core';
import type { AIProviderManager } from '@blockmate/ai-providers';
import type { BlockmateDatabase } from '@blockmate/storage';
import type { ConfigManager } from '@blockmate/core';
import type { SubsystemLogger } from '@blockmate/logging';

const PlannedActionResponseSchema = z.object({
  reply: z.string().min(1).max(600),
  actions: z
    .array(
      z.object({
        skillId: z.string().min(1).max(64),
        params: z.record(z.unknown()).default({}),
      }),
    )
    .max(8)
    .default([]),
});

const SKILL_ALIASES: Record<string, string> = {
  follow: 'follow_player',
  come: 'follow_player',
  come_here: 'follow_player',
  move: 'move_forward',
  walk: 'move_forward',
  walk_forward: 'move_forward',
  back: 'move_backward',
  step_back: 'move_backward',
  stop: 'stop_moving',
  halt: 'stop_moving',
  sneak: 'crouch',
  look: 'look_at',
  face: 'look_at',
  turn: 'look_at',
  goto: 'navigate_to',
  go_to: 'navigate_to',
  walk_to: 'navigate_to',
  navigate: 'navigate_to',
  explore: 'wander_explore',
  scout: 'wander_explore',
  home: 'return_home',
  go_home: 'return_home',
  mine: 'mine_block',
  dig: 'mine_block',
  break: 'mine_block',
  break_block: 'mine_block',
  chop: 'chop_tree',
  gather: 'gather_block',
  collect: 'collect_items',
  pickup: 'collect_items',
  place: 'place_block',
  wall: 'build_wall',
  floor: 'build_floor',
  shelter: 'build_shelter',
  house: 'build_shelter',
  attack: 'attack_entity',
  hit: 'attack_entity',
  fight: 'attack_entity',
  defend: 'defend_player',
  protect: 'defend_player',
  run: 'escape_danger',
  flee: 'escape_danger',
  retreat: 'escape_danger',
  eat: 'eat_food',
  food: 'eat_food',
  equip: 'equip_item',
  hold: 'equip_item',
  drop: 'drop_item',
  give: 'drop_item',
  wave: 'swing_arm',
  swing: 'swing_arm',
  remember: 'remember_location',
  save_location: 'remember_location',
  inventory: 'inspect_inventory',
  health: 'inspect_health',
  surroundings: 'inspect_surroundings',
  inspect: 'inspect_surroundings',
  use: 'interact_with_block',
  interact: 'interact_with_block',
};

const QUERY_SKILLS = new Set<string>([
  'inspect_surroundings',
  'inspect_inventory',
  'inspect_health',
  'inspect_player',
  'find_block',
  'find_entity',
  'recall_locations',
  'organize_inventory',
]);

export interface AgentEvents {
  onStatus?: (status: CompanionStatus) => void;
  onActivity?: (activity: CompanionActivity) => void;
  onChat?: (msg: ChatMessage) => void;
  onWorldState?: (world: WorldSnapshot) => void;
}

export class CompanionAgent {
  public readonly pathfinder = new BedrockPathfinder();
  public readonly scheduler: TaskScheduler;

  private readonly startedAt = Date.now();
  private lastCpuUsage = process.cpuUsage();
  private lastCpuSampleAt = Date.now();
  private lastCpuPercent = 0;

  private packetsReceived = 0;
  private packetsSent = 0;
  private followingPlayer: string | null = null;
  private lastDecisionAt: number | null = null;
  private survivalTimer: NodeJS.Timeout | null = null;
  private observationTimer: NodeJS.Timeout | null = null;
  private unsubscribers: Array<() => void> = [];
  private activities: CompanionActivity[] = [];
  private lastSurvivalAlertAt = 0;
  private lastInGameChatSentAt = 0;

  constructor(
    private readonly db: BlockmateDatabase,
    private readonly configManager: ConfigManager,
    private readonly adapter: MinecraftAdapter,
    private readonly perception: PerceptionStore,
    private readonly memory: MemoryStore,
    private readonly skills: SkillRegistry,
    private readonly conversation: ConversationStore,
    private readonly providers: AIProviderManager,
    private readonly events: AgentEvents = {},
    private readonly logger?: SubsystemLogger,
  ) {
    this.scheduler = new TaskScheduler(
      db,
      skills,
      () => ({
        adapter: this.adapter,
        perception: this.perception,
        memory: this.memory,
        pathfinder: this.pathfinder,
        logger: this.logger,
      }),
      {
        onTaskUpdate: () => this.emitStatus(),
        onTaskComplete: (task, res) => {
          if (task.skillId === 'follow_player') this.followingPlayer = null;
          this.recordActivity(
            'skill',
            res.success ? `Completed: ${task.title}` : `Failed: ${task.title}`,
            res.message,
            res.success ? 'success' : task.status === 'cancelled' ? 'info' : 'warning',
          );
          if (task.status === 'failed' || (task.status === 'completed' && res.message)) {
            const cfg = this.configManager.get();
            if (cfg.agent.chatFrequency !== 'quiet' && task.priority <= TASK_PRIORITIES.USER_INSTRUCTION) {
              this.emitAgentChat(res.message, { taskId: task.id });
            }
          }
          this.emitStatus();
        },
        onQueueChange: () => this.emitStatus(),
      },
      logger,
    );

    this.loadRecentActivities();
  }

  start(): void {
    this.stop();
    this.perception.attach(this.adapter);

    this.unsubscribers.push(
      this.adapter.on('packetStats', (s) => {
        this.packetsReceived = s.received;
        this.packetsSent = s.sent;
      }),
      this.adapter.on('chat', (ev) => {
        const cfg = this.configManager.get();
        if (!cfg.agent.respondToInGameChat) return;
        const botName = this.adapter.getStatus().target?.username?.toLowerCase();
        if (ev.sourceName && botName && ev.sourceName.toLowerCase() === botName) return;
        if (!ev.sourceName) return; // ignore raw system banners
        void this.handleUserMessage(ev.message, 'minecraft', ev.sourceName);
      }),
      this.adapter.on('spawn', (ev) => {
        this.recordActivity(
          'system',
          `Spawned in ${ev.dimension} (${ev.gameMode})`,
          `Position (${ev.position.x.toFixed(1)}, ${ev.position.y.toFixed(1)}, ${ev.position.z.toFixed(1)})`,
          'success',
        );
        this.emitStatus();
      }),
      this.adapter.on('disconnect', (ev) => {
        if (!ev.expected) {
          this.scheduler.cancelAll('Disconnected from server');
          this.followingPlayer = null;
          this.recordActivity('system', 'Disconnected from world', ev.reason, 'warning');
        }
        this.emitStatus();
      }),
      this.configManager.onChange((cfg) => {
        this.providers.setMaxConcurrent(cfg.ai.maxConcurrentRequests);
        this.restartTimers(cfg);
        this.emitStatus();
      }),
    );

    this.restartTimers(this.configManager.get());
  }

  stop(): void {
    for (const unsub of this.unsubscribers) unsub();
    this.unsubscribers = [];
    if (this.survivalTimer) {
      clearInterval(this.survivalTimer);
      this.survivalTimer = null;
    }
    if (this.observationTimer) {
      clearInterval(this.observationTimer);
      this.observationTimer = null;
    }
    this.perception.detach();
  }

  shutdown(): void {
    this.scheduler.cancelAll('Application shutting down');
    this.adapter.stopMovement();
    this.stop();
  }

  private restartTimers(cfg: AppConfig): void {
    if (this.observationTimer) clearInterval(this.observationTimer);
    if (this.survivalTimer) clearInterval(this.survivalTimer);

    this.observationTimer = setInterval(() => {
      this.events.onWorldState?.(this.perception.getSnapshot());
      this.emitStatus();
    }, cfg.performance.observationInterval);
    this.observationTimer.unref?.();

    this.survivalTimer = setInterval(() => {
      this.runSurvivalCheck();
    }, 2000);
    this.survivalTimer.unref?.();
  }

  private runSurvivalCheck(): void {
    const cfg = this.configManager.get();
    if (!cfg.agent.survivalEnabled) return;
    if (cfg.agent.autonomy === 'manual') return;
    if (this.adapter.getStatus().state !== 'CONNECTED') return;

    const snap = this.perception.getSnapshot();
    const closeHostile = snap.nearbyEntities.find((e) => e.isHostile && (e.distance ?? 99) < 5.5);

    if (closeHostile && snap.health <= 10) {
      const now = Date.now();
      if (now - this.lastSurvivalAlertAt > 8000) {
        this.lastSurvivalAlertAt = now;
        this.recordActivity(
          'survival',
          'Low health near hostile mob — retreating',
          `${closeHostile.type} at ${(closeHostile.distance ?? 0).toFixed(1)}m, health ${snap.health}/${snap.maxHealth}`,
          'warning',
        );
        this.scheduler.enqueue({
          title: 'Escape danger',
          priority: TASK_PRIORITIES.SAFETY,
          skillId: 'escape_danger',
          parameters: { durationMs: 2500 },
        });
      }
    }
  }

  setAutonomyMode(mode: AutonomyMode): void {
    this.configManager.update({ agent: { ...this.configManager.get().agent, autonomy: mode } });
    this.recordActivity('system', `Autonomy mode set to ${mode}`, undefined, 'info');
  }

  interrupt(reason = 'Stopped by user'): void {
    this.scheduler.cancelAll(reason);
    this.adapter.stopMovement();
    this.followingPlayer = null;
    this.recordActivity('task', 'All tasks interrupted', reason, 'info');
    this.emitStatus();
  }

  getMetrics(): PerformanceMetrics {
    const now = Date.now();
    const elapsedMs = Math.max(1, now - this.lastCpuSampleAt);
    const diff = process.cpuUsage(this.lastCpuUsage);
    this.lastCpuUsage = process.cpuUsage();
    this.lastCpuSampleAt = now;
    this.lastCpuPercent = Math.min(100, ((diff.user + diff.system) / 1000 / elapsedMs) * 100);

    const mem = process.memoryUsage();
    const pm = this.providers.metrics;

    return {
      uptimeMs: now - this.startedAt,
      cpuPercent: Number(this.lastCpuPercent.toFixed(1)),
      memoryRssMb: Number((mem.rss / 1024 / 1024).toFixed(1)),
      heapUsedMb: Number((mem.heapUsed / 1024 / 1024).toFixed(1)),
      llmRequestsTotal: pm.requestsTotal,
      llmRequestsFailed: pm.requestsFailed,
      llmAvgLatencyMs: Number(pm.avgLatencyMs.toFixed(0)),
      llmTokensPrompt: pm.promptTokens,
      llmTokensCompletion: pm.completionTokens,
      packetsReceived: this.packetsReceived,
      packetsSent: this.packetsSent,
      activeTaskCount: (this.scheduler.getActiveTask() ? 1 : 0) + this.scheduler.getQueuedTasks().length,
    };
  }

  getStatus(): CompanionStatus {
    const activeProvider = this.providers.getActiveProvider();
    const availability = this.providers.getAvailability();
    return {
      autonomyMode: this.configManager.get().agent.autonomy,
      activeTask: this.scheduler.getActiveTask(),
      queuedTasks: this.scheduler.getQueuedTasks(),
      activeGoal: this.scheduler.getActiveGoal(),
      followingPlayer: this.followingPlayer,
      aiAvailable: availability.available,
      aiPausedReason: availability.reason,
      activeProviderId: activeProvider?.id ?? null,
      activeProviderName: activeProvider?.name ?? null,
      activeModel: activeProvider?.model ?? null,
      lastDecisionAt: this.lastDecisionAt,
      metrics: this.getMetrics(),
    };
  }

  getRecentActivities(limit = 50): CompanionActivity[] {
    return this.activities.slice(-limit);
  }

  async handleUserMessage(
    text: string,
    source: 'dashboard' | 'minecraft',
    speakerName?: string,
  ): Promise<ChatMessage> {
    const clean = text.trim();
    const userMsg = this.conversation.addMessage({
      role: 'user',
      content: clean,
      source,
      speakerName,
    });
    this.events.onChat?.(userMsg);
    this.lastDecisionAt = Date.now();

    const cfg = this.configManager.get();
    const intent = classifyFastIntent(clean);

    // Immediate safety interruption: ALWAYS halt physical movement/tasks in 0ms
    // before calling the LLM so the user can always stop the bot instantly.
    if (intent.kind === 'stop' || intent.kind === 'stay') {
      this.interrupt(intent.kind === 'stay' ? 'Staying in place' : 'Stopped on request');
    }

    // Primary path: ALWAYS route natural messages to the real active AI / LLM
    // (Ollama or OpenAI-compatible) so replies come from the actual model.
    const activeProvider = this.providers.getActiveProvider();
    const useNativeTools = activeProvider ? activeProvider.capabilities.toolCalling : true;
    const promptMode: 'tools' | 'json' = useNativeTools ? 'tools' : 'json';

    const availableSkills = this.skills
      .list(true)
      .map((s) => ({
        id: s.id,
        description: s.description,
        parametersSchema: s.parametersSchema,
      }));

    const llmTools = availableSkills.map((s) => ({
      name: s.id,
      description: s.description,
      parameters: s.parametersSchema,
    }));

    const speakerContext = speakerName
      ? `\nCurrent speaker in ${source}: ${speakerName}`
      : `\nCurrent message source: ${source}`;

    const systemPrompt = buildCompanionSystemPrompt({
      personality: cfg.agent.personality,
      worldSummary: this.perception.summarizeForLLM() + speakerContext,
      memorySummary: cfg.agent.memoryEnabled ? this.memory.buildPromptContext(10) : 'Memory disabled.',
      availableSkills,
      autonomyMode: cfg.agent.autonomy,
      activeTaskTitle: this.scheduler.getActiveTask()?.title,
      mode: promptMode,
    });

    const loopMessages: Array<{
      role: 'system' | 'user' | 'assistant' | 'tool';
      content: string;
      name?: string;
      toolCallId?: string;
      toolCalls?: Array<{ id: string; name: string; arguments: Record<string, unknown> }>;
    }> = [
      { role: 'system', content: systemPrompt },
      ...this.conversation.toLLMMessages(cfg.ai.maxHistoryMessages),
    ];

    // Flexibly normalize JSON shapes from models that reply with JSON instead of native tool_calls
    const normalizeActionItem = (item: unknown): { skillId: string; params: Record<string, unknown> } | null => {
      if (typeof item === 'string' && item.trim()) {
        return { skillId: item.trim(), params: {} };
      }
      if (!item || typeof item !== 'object') return null;
      const o = item as Record<string, unknown>;
      const rawId = o['skillId'] ?? o['skill_id'] ?? o['skill'] ?? o['name'] ?? o['tool'] ?? o['action'];
      if (typeof rawId !== 'string' || !rawId.trim()) return null;
      const rawParams = o['params'] ?? o['parameters'] ?? o['args'] ?? o['arguments'];
      const params =
        rawParams && typeof rawParams === 'object' && !Array.isArray(rawParams)
          ? (rawParams as Record<string, unknown>)
          : {};
      return { skillId: rawId.trim(), params };
    };

    const resolveCanonicalSkill = (rawId: string): string | null => {
      const rawKey = rawId.trim().toLowerCase();
      const canonicalId = this.skills.get(rawId) ? rawId : (SKILL_ALIASES[rawKey] ?? rawId);
      const s = this.skills.get(canonicalId);
      if (s && s.supportStatus !== 'unsupported') return canonicalId;
      return null;
    };

    try {
      let lastResponse: Awaited<ReturnType<AIProviderManager['generateForRole']>> | null = null;
      let replyText = '';
      const validActions: Array<{ skillId: string; params: Record<string, unknown> }> = [];
      const droppedActions: string[] = [];
      let totalNativeToolCalls = 0;

      // Mindcraft-style closed-loop tool execution: up to 2 rounds so query tools
      // (inspect_inventory, find_entity, etc.) feed real world results back to the LLM.
      for (let round = 0; round < 2; round++) {
        const response = await this.providers.generateForRole(
          'conversation',
          {
            messages: loopMessages,
            jsonMode: !useNativeTools,
            tools: useNativeTools ? llmTools : undefined,
            timeoutMs: cfg.ai.requestTimeout,
          },
          cfg.ai.routing,
          cfg.ai.tokenBudgetPerRequest,
        );
        lastResponse = response;
        totalNativeToolCalls += response.toolCalls.length;

        const roundActions: Array<{ id: string; skillId: string; params: Record<string, unknown>; fromNative: boolean }> = [];

        if (response.toolCalls.length > 0) {
          this.logger?.info('LLM returned native tool calls', {
            round: round + 1,
            model: response.model,
            calls: response.toolCalls.map((tc) => ({ name: tc.name, args: tc.arguments })),
          });
          for (const tc of response.toolCalls) {
            roundActions.push({ id: tc.id, skillId: tc.name, params: tc.arguments ?? {}, fromNative: true });
          }
          if (response.content.trim()) {
            replyText = response.content.trim();
          }
        } else {
          // Non-native fallback: parse JSON envelope {"reply": ..., "actions": [...]} if present
          let parsedJson = false;
          try {
            const json = extractJsonFromText(response.content);
            parsedJson = true;
            const validated = PlannedActionResponseSchema.safeParse(json);
            if (validated.success) {
              replyText = validated.data.reply;
              for (const a of validated.data.actions) {
                roundActions.push({ id: randomUUID(), skillId: a.skillId, params: a.params, fromNative: false });
              }
            } else if (json && typeof json === 'object') {
              const obj = json as Record<string, unknown>;
              if (typeof obj['reply'] === 'string' && obj['reply'].trim()) {
                replyText = obj['reply'].trim();
              } else if (typeof obj['message'] === 'string' && obj['message'].trim()) {
                replyText = obj['message'].trim();
              }
              const rawList = obj['actions'] ?? obj['tool_calls'] ?? (obj['action'] ? [obj['action']] : []);
              if (Array.isArray(rawList)) {
                for (const item of rawList.slice(0, 8)) {
                  const norm = normalizeActionItem(item);
                  if (norm) {
                    roundActions.push({ id: randomUUID(), skillId: norm.skillId, params: norm.params, fromNative: false });
                  }
                }
              }
            }
          } catch {
            replyText = response.content.trim();
            if (!useNativeTools) {
              this.logger?.warn('JSON-mode AI response could not be parsed as actions', {
                model: response.model,
                finishReason: response.finishReason,
                preview: response.content.slice(0, 180),
              });
            }
          }
          if (!parsedJson && !replyText) {
            this.logger?.warn('AI returned empty content and zero tool calls', {
              model: response.model,
              finishReason: response.finishReason,
              useNativeTools,
            });
          }
        }

        // Partition into inline read-only queries vs queued physical actions
        const inlineQueries: Array<{ id: string; skillId: string; params: Record<string, unknown> }> = [];
        for (const a of roundActions) {
          const canonical = resolveCanonicalSkill(a.skillId);
          if (!canonical) {
            droppedActions.push(a.skillId);
            continue;
          }
          if (a.fromNative && round === 0 && QUERY_SKILLS.has(canonical)) {
            inlineQueries.push({ id: a.id, skillId: canonical, params: a.params });
          } else {
            validActions.push({ skillId: canonical, params: a.params });
          }
        }

        if (inlineQueries.length === 0) {
          break;
        }

        // Execute inline query skills immediately and feed real results back to the LLM
        loopMessages.push({
          role: 'assistant',
          content: response.content.trim(),
          toolCalls: response.toolCalls,
        });
        for (const q of inlineQueries) {
          const abort = new AbortController();
          const res = await this.skills.execute(q.skillId, q.params, {
            adapter: this.adapter,
            perception: this.perception,
            memory: this.memory,
            pathfinder: this.pathfinder,
            signal: abort.signal,
            logger: this.logger,
          });
          this.logger?.info('Executed inline query tool', {
            skillId: q.skillId,
            success: res.success,
            summary: res.message.slice(0, 160),
          });
          loopMessages.push({
            role: 'tool',
            toolCallId: q.id,
            name: q.skillId,
            content: res.message,
          });
        }
        // Any remaining tool_calls from round 0 that were queued as physical actions
        // still need a tool response so OpenAI-compatible APIs accept the follow-up turn.
        for (const tc of response.toolCalls) {
          if (!inlineQueries.some((q) => q.id === tc.id)) {
            loopMessages.push({
              role: 'tool',
              toolCallId: tc.id,
              name: tc.name,
              content: `Queued action "${tc.name}" for execution.`,
            });
          }
        }
      }

      if (droppedActions.length > 0) {
        this.logger?.warn('Dropped unknown or unsupported LLM tool calls', { droppedActions });
      }

      this.logger?.info('AI brain reply generated', {
        providerId: lastResponse?.providerId,
        model: lastResponse?.model,
        mode: promptMode,
        latencyMs: lastResponse?.latencyMs,
        nativeToolCalls: totalNativeToolCalls,
        actionCount: validActions.length,
        actions: validActions.map((a) => a.skillId),
      });

      // Avoid re-starting tasks right after an explicit stop/stay command
      if (intent.kind !== 'stop' && intent.kind !== 'stay') {
        if (validActions.length === 1) {
          const act = validActions[0]!;
          if (act.skillId === 'follow_player') {
            this.followingPlayer = String(act.params['playerName'] ?? speakerName ?? 'nearest player');
          }
          this.scheduler.enqueue({
            title: `Execute ${act.skillId}`,
            priority: TASK_PRIORITIES.USER_INSTRUCTION,
            skillId: act.skillId,
            parameters: act.params,
          });
        } else if (validActions.length > 1) {
          this.scheduler.createGoal(
            clean,
            (replyText || validActions.map((a) => a.skillId).join(', ')).slice(0, 80),
            validActions.map((a) => ({
              title: `Execute ${a.skillId}`,
              priority: TASK_PRIORITIES.USER_INSTRUCTION,
              skillId: a.skillId,
              parameters: a.params,
            })),
          );
        }
      }

      // Normal OpenAI/Ollama behavior: tool_calls often come with empty content "".
      // Give a clean confirmation of what was queued instead of "didn't get a clear response."
      if (!replyText && validActions.length > 0) {
        replyText = `On it: ${validActions.map((a) => a.skillId.replace(/_/g, ' ')).join(', ')}.`;
      } else if (!replyText && droppedActions.length > 0) {
        replyText = `I tried to use ${droppedActions.join(', ')}, but that skill isn't available.`;
      }

      return this.emitAgentChat(replyText || "I heard you, but didn't get a clear response.", {
        providerId: lastResponse?.providerId,
        model: lastResponse?.model,
        latencyMs: lastResponse?.latencyMs,
      });
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      this.logger?.warn('AI provider unavailable; falling back to offline deterministic handler', { error: reason });
      this.recordActivity('system', 'AI provider unavailable', reason, 'warning');
      return this.handleOfflineFallback(intent, speakerName, cfg);
    }
  }

  /**
   * Used ONLY when the configured AI provider (Ollama / OpenAI-compatible) is
   * unreachable, so emergency stops and basic actions still function safely.
   */
  private handleOfflineFallback(
    intent: ReturnType<typeof classifyFastIntent>,
    speakerName: string | undefined,
    cfg: AppConfig,
  ): ChatMessage {
    if (intent.kind === 'stop' || intent.kind === 'stay') {
      return this.emitAgentChat(
        intent.kind === 'stay' ? 'Staying right here.' : 'Stopped everything.',
        { intent: intent.kind, fallbackUsed: true },
      );
    }

    if (intent.kind === 'status') {
      const conn = this.adapter.getStatus();
      const task = this.scheduler.getActiveTask();
      const snap = this.perception.getSnapshot();
      const msg =
        conn.state !== 'CONNECTED'
          ? `Currently ${conn.state}. Ready when you connect me to a world.`
          : `I'm in ${snap.dimension} at (${snap.position.x.toFixed(0)}, ${snap.position.y.toFixed(0)}, ${snap.position.z.toFixed(0)}), HP ${snap.health}/${snap.maxHealth}, hunger ${snap.hunger}/${snap.maxHunger}. ${task ? `Working on: ${task.title}.` : 'Idle.'}`;
      return this.emitAgentChat(msg, { intent: 'status', fallbackUsed: true });
    }

    if (intent.kind === 'remember_location') {
      const snap = this.perception.getSnapshot();
      const label = intent.label;
      this.memory.upsert({
        category: 'world',
        key: label.toLowerCase().replace(/\s+/g, '_'),
        title: label,
        content: `Saved location "${label}" in ${snap.dimension}`,
        location: snap.position,
        dimension: snap.dimension,
        tags: ['location', label.toLowerCase()],
        importance: 9,
      });
      return this.emitAgentChat(
        `Saved "${label}" at (${snap.position.x.toFixed(0)}, ${snap.position.y.toFixed(0)}, ${snap.position.z.toFixed(0)}).`,
        { intent: 'remember_location', fallbackUsed: true },
      );
    }

    if (intent.kind === 'go_to_location') {
      const mem = this.memory.findLocation(intent.label);
      if (mem?.location && this.adapter.getStatus().state === 'CONNECTED') {
        const task = this.scheduler.enqueue({
          title: `Navigate to ${mem.title}`,
          priority: TASK_PRIORITIES.USER_INSTRUCTION,
          skillId: 'navigate_to',
          parameters: { locationName: mem.title },
        });
        return this.emitAgentChat(`Heading to ${mem.title}.`, {
          intent: 'go_to_location',
          taskId: task.id,
          fallbackUsed: true,
        });
      }
    }

    if ((intent.kind === 'follow' || intent.kind === 'come_here') && this.adapter.getStatus().state === 'CONNECTED') {
      const targetName = intent.target ?? speakerName ?? (cfg.agent.ownerUsername || undefined);
      this.followingPlayer = targetName ?? 'nearest player';
      const task = this.scheduler.enqueue({
        title: `Follow ${this.followingPlayer}`,
        priority: TASK_PRIORITIES.USER_INSTRUCTION,
        skillId: 'follow_player',
        parameters: { playerName: targetName, distance: cfg.agent.followDistance },
      });
      return this.emitAgentChat(`Following ${this.followingPlayer}.`, {
        intent: intent.kind,
        taskId: task.id,
        fallbackUsed: true,
      });
    }

    if (intent.kind === 'jump' && this.adapter.getStatus().state === 'CONNECTED') {
      const task = this.scheduler.enqueue({
        title: 'Jump',
        priority: TASK_PRIORITIES.USER_INSTRUCTION,
        skillId: 'jump',
      });
      return this.emitAgentChat('Jumping!', { intent: 'jump', taskId: task.id, fallbackUsed: true });
    }

    if (intent.kind === 'look_at_me' && this.adapter.getStatus().state === 'CONNECTED') {
      const targetName = speakerName ?? (cfg.agent.ownerUsername || undefined);
      const task = this.scheduler.enqueue({
        title: `Look at ${targetName ?? 'player'}`,
        priority: TASK_PRIORITIES.USER_INSTRUCTION,
        skillId: 'look_at',
        parameters: { playerName: targetName },
      });
      return this.emitAgentChat('Looking your way!', { intent: 'look_at_me', taskId: task.id, fallbackUsed: true });
    }

    if (intent.kind === 'attack_nearest' && this.adapter.getStatus().state === 'CONNECTED') {
      const task = this.scheduler.enqueue({
        title: 'Attack nearest hostile',
        priority: TASK_PRIORITIES.SAFETY,
        skillId: 'attack_entity',
        parameters: { nearestHostile: true },
      });
      return this.emitAgentChat('Attacking nearest hostile!', {
        intent: 'attack_nearest',
        taskId: task.id,
        fallbackUsed: true,
      });
    }

    return this.emitAgentChat(
      'AI provider offline — check AI Providers in the dashboard to enable full LLM chat.',
      { fallbackUsed: true },
    );
  }

  private emitAgentChat(content: string, metadata?: ChatMessage['metadata']): ChatMessage {
    const msg = this.conversation.addMessage({
      role: 'assistant',
      content,
      source: 'agent',
      speakerName: 'BLOCKMATE',
      metadata,
    });
    this.events.onChat?.(msg);

    if (this.adapter.getStatus().state === 'CONNECTED') {
      // Rate-limit outbound in-game chat slightly to avoid server anti-spam kicks.
      const now = Date.now();
      const waitMs = Math.max(0, 1200 - (now - this.lastInGameChatSentAt));
      this.lastInGameChatSentAt = now + waitMs;
      const singleLine = content.replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 220);
      if (singleLine) {
        const dispatch = () => {
          if (this.adapter.getStatus().state === 'CONNECTED') {
            void this.adapter.sendChat(singleLine).catch((err) => {
              this.logger?.warn('Could not send reply to in-game chat', {
                error: err instanceof Error ? err.message : String(err),
              });
            });
          }
        };
        if (waitMs > 0) setTimeout(dispatch, waitMs).unref?.();
        else dispatch();
      }
    }
    return msg;
  }

  private recordActivity(
    kind: CompanionActivity['kind'],
    summary: string,
    detail: string | undefined,
    status: CompanionActivity['status'],
  ): void {
    const item: CompanionActivity = {
      id: randomUUID(),
      kind,
      summary,
      detail,
      status,
      timestamp: Date.now(),
    };
    this.activities.push(item);
    if (this.activities.length > 150) {
      this.activities.splice(0, this.activities.length - 150);
    }
    try {
      this.db.db
        .prepare(
          `INSERT INTO activities (id, kind, summary, detail, status, timestamp)
           VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .run(item.id, item.kind, item.summary, item.detail ?? null, item.status, item.timestamp);
    } catch {
      // ignore non-critical activity write errors
    }
    this.events.onActivity?.(item);
  }

  private loadRecentActivities(): void {
    try {
      const rows = this.db.db
        .prepare('SELECT * FROM activities ORDER BY timestamp DESC LIMIT 50')
        .all() as unknown as Array<{
        id: string;
        kind: CompanionActivity['kind'];
        summary: string;
        detail: string | null;
        status: CompanionActivity['status'];
        timestamp: number;
      }>;
      this.activities = rows.reverse().map((r) => ({
        id: r.id,
        kind: r.kind,
        summary: r.summary,
        detail: r.detail ?? undefined,
        status: r.status,
        timestamp: r.timestamp,
      }));
    } catch {
      this.activities = [];
    }
  }

  private emitStatus(): void {
    this.events.onStatus?.(this.getStatus());
  }
}
