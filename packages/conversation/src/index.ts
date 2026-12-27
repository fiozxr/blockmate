import { randomUUID } from 'node:crypto';
import type { ChatMessage, MemoryCategory } from '@blockmate/shared-types';
import type { BlockmateDatabase } from '@blockmate/storage';
import type { ChatCompletionMessage } from '@blockmate/ai-core';

export type FastIntent =
  | { kind: 'stop' }
  | { kind: 'follow'; target?: string }
  | { kind: 'come_here'; target?: string }
  | { kind: 'stay' }
  | { kind: 'status' }
  | { kind: 'remember_location'; label: string }
  | { kind: 'go_to_location'; label: string }
  | { kind: 'jump' }
  | { kind: 'look_at_me' }
  | { kind: 'attack_nearest' }
  | { kind: 'greeting' }
  | { kind: 'llm_needed' };

/**
 * Deterministic fast-path classifier for immediate safety, interruption,
 * and trivial companion instructions — avoids unnecessary LLM calls.
 */
export function classifyFastIntent(text: string): FastIntent {
  const norm = text
    .trim()
    .toLowerCase()
    .replace(/[.!?,]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (
    /^(stop|halt|wait|freeze|cancel|abort|stop everything|stop now|never ?mind)$/.test(norm) ||
    /\b(stop moving|stop following|cancel task)\b/.test(norm)
  ) {
    return { kind: 'stop' };
  }

  if (/^(stay|stay here|hold position|wait here|don'?t move)$/.test(norm)) {
    return { kind: 'stay' };
  }

  if (/^(follow me|follow|come with me|hey follow me|tag along)$/.test(norm)) {
    return { kind: 'follow' };
  }

  const followMatch = /^follow\s+([a-z0-9_ ]{2,24})$/i.exec(norm);
  if (followMatch?.[1] && !['me', 'the', 'that'].includes(followMatch[1].trim())) {
    return { kind: 'follow', target: followMatch[1].trim() };
  }

  if (/^(come here|come to me|over here|get over here)$/.test(norm)) {
    return { kind: 'come_here' };
  }

  if (/^(status|how are you|what are you doing|report|health|where are you)\??$/.test(norm)) {
    return { kind: 'status' };
  }

  if (/^jump$/.test(norm)) {
    return { kind: 'jump' };
  }

  if (/^(look at me|face me|turn around)$/.test(norm)) {
    return { kind: 'look_at_me' };
  }

  if (/^(hi|hey|hello|yo|sup|heya|hi bot|hey bot|hello bot|hi blockmate|hey blockmate|good morning|good evening)$/.test(norm)) {
    return { kind: 'greeting' };
  }

  const rememberMatch =
    /remember\s+(?:this(?:\s+location|\s+spot|\s+place)?\s*(?:is|as|:)?\s*(?:our\s+|my\s+)?([a-z0-9_ -]{2,32}))/i.exec(
      norm,
    );
  if (rememberMatch?.[1]) {
    return { kind: 'remember_location', label: rememberMatch[1].trim() };
  }

  const goHomeMatch =
    /^(?:go|come|head|return)\s+(?:back\s+)?to\s+(?:our\s+|my\s+|the\s+)?(home|base|[a-z0-9_-]{2,24})$/i.exec(
      norm,
    );
  if (goHomeMatch?.[1]) {
    return { kind: 'go_to_location', label: goHomeMatch[1].trim() };
  }

  if (/^(defend me|protect me|kill (?:the )?(?:mob|zombie|skeleton|creeper)|attack)$/i.test(norm)) {
    return { kind: 'attack_nearest' };
  }

  return { kind: 'llm_needed' };
}

interface ChatRow {
  id: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  source: 'dashboard' | 'minecraft' | 'agent';
  speaker_name: string | null;
  metadata_json: string | null;
  timestamp: number;
}

export class ConversationStore {
  constructor(
    private readonly db: BlockmateDatabase,
    private readonly maxHistory = 200,
  ) {}

  addMessage(input: Omit<ChatMessage, 'id' | 'timestamp'>): ChatMessage {
    const msg: ChatMessage = {
      id: randomUUID(),
      timestamp: Date.now(),
      ...input,
    };
    this.db.db
      .prepare(
        `INSERT INTO chat_history (id, role, content, source, speaker_name, metadata_json, timestamp)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        msg.id,
        msg.role,
        msg.content,
        msg.source,
        msg.speakerName ?? null,
        msg.metadata ? JSON.stringify(msg.metadata) : null,
        msg.timestamp,
      );

    // Trim oldest rows if over retention cap
    const countRow = this.db.db
      .prepare('SELECT COUNT(*) AS cnt FROM chat_history')
      .get() as { cnt: number };
    const excess = countRow.cnt - this.maxHistory;
    if (excess > 0) {
      this.db.db
        .prepare(
          `DELETE FROM chat_history WHERE id IN (
             SELECT id FROM chat_history ORDER BY timestamp ASC LIMIT ?
           )`,
        )
        .run(excess);
    }

    return msg;
  }

  getRecent(limit = 30): ChatMessage[] {
    const rows = this.db.db
      .prepare('SELECT * FROM chat_history ORDER BY timestamp DESC LIMIT ?')
      .all(limit) as unknown as ChatRow[];
    return rows.reverse().map((r) => ({
      id: r.id,
      role: r.role,
      content: r.content,
      source: r.source,
      speakerName: r.speaker_name ?? undefined,
      metadata: r.metadata_json ? (JSON.parse(r.metadata_json) as ChatMessage['metadata']) : undefined,
      timestamp: r.timestamp,
    }));
  }

  clear(): void {
    this.db.db.prepare('DELETE FROM chat_history').run();
  }

  toLLMMessages(limit = 14): ChatCompletionMessage[] {
    return this.getRecent(limit)
      .filter((m) => m.role === 'user' || m.role === 'assistant')
      .map((m) => ({
        role: m.role,
        content: m.speakerName && m.role === 'user' ? `${m.speakerName}: ${m.content}` : m.content,
      }));
  }
}

export interface CompanionPromptParams {
  personality: string;
  worldSummary: string;
  memorySummary: string;
  availableSkills: Array<{ id: string; description: string; parametersSchema?: Record<string, unknown> }>;
  autonomyMode: string;
  activeTaskTitle?: string;
  mode?: 'tools' | 'json';
}

export function buildCompanionSystemPrompt(params: CompanionPromptParams): string {
  const mode = params.mode ?? 'json';
  const skillList = params.availableSkills
    .map((s) => {
      const props = (s.parametersSchema?.['properties'] ?? {}) as Record<string, { type?: string }>;
      const keys = Object.keys(props);
      const sig = keys.length > 0 ? `(${keys.map((k) => `${k}:${props[k]?.type ?? 'any'}`).join(', ')})` : '()';
      return `- ${s.id}${sig}: ${s.description}`;
    })
    .join('\n');

  if (mode === 'tools') {
    return [
      `You are BLOCKMATE, an autonomous AI companion player inside Minecraft Bedrock Edition.`,
      `Personality: ${params.personality}`,
      `Autonomy mode: ${params.autonomyMode}`,
      params.activeTaskTitle ? `Current active task: ${params.activeTaskTitle}` : `Current active task: idle`,
      ``,
      `RULES (use native tool calls — do NOT wrap replies in JSON):`,
      `1. Whenever the user asks you to move, follow, jump, wave, look, inspect, remember, gather, mine, place, build, eat, drop, equip, or fight, CALL the matching tool(s) immediately.`,
      `2. You may call multiple tools in one turn when helpful (e.g. look_at + swing_arm, equip_item + attack_entity).`,
      `3. Never pretend an action succeeded unless a tool actually executed and returned success.`,
      `4. Crafting, villager trading, and sleeping in a bed are not supported yet — say so honestly if asked.`,
      `5. When speaking to the player, reply like a friendly Minecraft teammate: 1 short natural sentence (under 200 chars).`,
      ``,
      `World observation:`,
      params.worldSummary,
      ``,
      `Relevant memories:`,
      params.memorySummary,
    ].join('\n');
  }

  return [
    `You are BLOCKMATE, an autonomous AI companion player inside Minecraft Bedrock Edition.`,
    `Personality: ${params.personality}`,
    `Autonomy mode: ${params.autonomyMode}`,
    params.activeTaskTitle ? `Current active task: ${params.activeTaskTitle}` : `Current active task: idle`,
    ``,
    `STRICT RULES:`,
    `1. Never pretend an action succeeded unless it actually ran and was verified.`,
    `2. Only use skillIds from Available Skills below with exact parameter names.`,
    `3. Reply like a real Minecraft gaming teammate: friendly, short (1 line, under 200 chars), natural.`,
    `4. Combine multiple skills when needed (e.g. equip_item -> eat_food, equip_item -> drop_item, look_at -> swing_arm).`,
    `5. If a task requires crafting, villager trading, or sleeping in a bed, explain honestly that it isn't supported yet.`,
    `6. ALWAYS respond with valid JSON matching:`,
    `   {"reply":"short natural single-line message","actions":[{"skillId":"exact_skill_id","params":{}}]}`,
    `   Example ("follow me"): {"reply":"On my way!","actions":[{"skillId":"follow_player","params":{}}]}`,
    `   Example ("jump and wave"): {"reply":"Hey!","actions":[{"skillId":"jump","params":{}},{"skillId":"swing_arm","params":{}}]}`,
    `   If no action is needed, use "actions": [].`,
    ``,
    `World observation:`,
    params.worldSummary,
    ``,
    `Relevant memories:`,
    params.memorySummary,
    ``,
    `Available Skills:`,
    skillList,
  ].join('\n');
}

export function suggestMemoryCategory(text: string): MemoryCategory {
  const lower = text.toLowerCase();
  if (lower.includes('house') || lower.includes('build') || lower.includes('project')) return 'project';
  if (lower.includes('prefer') || lower.includes('call me')) return 'user';
  if (lower.includes('home') || lower.includes('base') || lower.includes('mine') || lower.includes('village')) {
    return 'world';
  }
  return 'episodic';
}
