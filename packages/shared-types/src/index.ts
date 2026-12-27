import { z } from 'zod';

// ---------------------------------------------------------------------------
// Connection Lifecycle & World Discovery
// ---------------------------------------------------------------------------

export const CONNECTION_STATES = [
  'DISCONNECTED',
  'DISCOVERING',
  'SERVER_SELECTED',
  'AUTHENTICATING',
  'CONNECTING',
  'SPAWNING',
  'INITIALIZING',
  'CONNECTED',
  'RECONNECTING',
  'FAILED',
] as const;

export type ConnectionState = (typeof CONNECTION_STATES)[number];

export type TransportType = 'auto' | 'raknet' | 'nethernet';
export type ResolvedTransport = 'raknet' | 'nethernet';

export interface DiscoveredServer {
  id: string;
  name: string;
  subMotd?: string;
  host: string;
  port: number;
  edition: 'MCPE' | 'MCEE' | 'BEDROCK';
  protocolVersion?: number;
  version?: string;
  playerCount?: number;
  maxPlayers?: number;
  gameMode?: string;
  serverId?: string;
  networkId?: string;
  transport: ResolvedTransport;
  latencyMs?: number;
  firstSeenAt: number;
  lastSeenAt: number;
  source: 'lan-raknet' | 'lan-nethernet' | 'manual';
}

export interface ConnectionHistoryEntry {
  id: string;
  name: string;
  host: string;
  port: number;
  transport: TransportType;
  version?: string;
  offline: boolean;
  lastConnectedAt: number;
  lastSuccessAt?: number;
  lastError?: string;
}

export interface ConnectionTarget {
  name?: string;
  host: string;
  port: number;
  transport?: TransportType;
  version?: string;
  networkId?: string;
  offline?: boolean;
  username?: string;
}

export interface ConnectionStatus {
  state: ConnectionState;
  target: ConnectionTarget | null;
  transport: ResolvedTransport | null;
  connectedSince: number | null;
  reconnectAttempt: number;
  latencyMs: number | null;
  error: StructuredError | null;
  spawnConfirmed: boolean;
  protocolVersion: string | null;
  movementAuthority: 'client' | 'server' | 'server_with_rewind' | 'unknown';
}

// ---------------------------------------------------------------------------
// Authentication
// ---------------------------------------------------------------------------

export type AuthStatusKind =
  | 'unauthenticated'
  | 'awaiting_device_code'
  | 'authenticating'
  | 'authenticated'
  | 'expired'
  | 'error';

export interface DeviceCodePrompt {
  userCode: string;
  verificationUri: string;
  message: string;
  expiresAt: number;
}

export interface BotAccountProfile {
  gamertag: string;
  xuid: string;
  userHash?: string;
  entitlementVerified: boolean;
  entitlementNote: string;
  tokenExpiresAt?: number;
  authenticatedAt: number;
  storageBackend: 'os-keychain' | 'encrypted-file';
}

export interface AuthState {
  status: AuthStatusKind;
  profile: BotAccountProfile | null;
  deviceCode: DeviceCodePrompt | null;
  error: StructuredError | null;
}

// ---------------------------------------------------------------------------
// Structured Errors
// ---------------------------------------------------------------------------

export type ErrorCode =
  | 'AUTH_FAILED'
  | 'AUTH_EXPIRED'
  | 'AUTH_DEVICE_CODE_TIMEOUT'
  | 'AUTH_ENTITLEMENT_MISSING'
  | 'AUTH_STORAGE_ERROR'
  | 'DISCOVERY_FAILED'
  | 'DISCOVERY_INTERFACE_ERROR'
  | 'CONNECTION_FAILED'
  | 'CONNECTION_REFUSED'
  | 'CONNECTION_TIMEOUT'
  | 'CONNECTION_LOST'
  | 'PROTOCOL_MISMATCH'
  | 'TRANSPORT_UNSUPPORTED'
  | 'SPAWN_FAILED'
  | 'AI_PROVIDER_UNAVAILABLE'
  | 'AI_PROVIDER_TIMEOUT'
  | 'AI_INVALID_RESPONSE'
  | 'AI_AUTH_FAILED'
  | 'AI_RATE_LIMITED'
  | 'AI_MODEL_NOT_FOUND'
  | 'SKILL_NOT_FOUND'
  | 'SKILL_VALIDATION_FAILED'
  | 'SKILL_PRECONDITION_FAILED'
  | 'SKILL_EXECUTION_FAILED'
  | 'SKILL_TIMEOUT'
  | 'SKILL_CANCELLED'
  | 'SKILL_UNSUPPORTED'
  | 'PATHFINDING_FAILED'
  | 'PATHFINDING_STUCK'
  | 'INVENTORY_ERROR'
  | 'DATABASE_ERROR'
  | 'CONFIG_VALIDATION_ERROR'
  | 'SECURITY_VIOLATION'
  | 'INTERNAL_ERROR';

export interface StructuredError {
  code: ErrorCode;
  message: string;
  details?: string;
  recoverable: boolean;
  timestamp: number;
}

// ---------------------------------------------------------------------------
// Minecraft World State & Entities
// ---------------------------------------------------------------------------

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface PlayerInfo {
  runtimeId: string;
  uniqueId?: string;
  username: string;
  uuid?: string;
  xuid?: string;
  position: Vec3;
  yaw: number;
  pitch: number;
  distance?: number;
  lastSeenAt: number;
}

export interface EntityInfo {
  runtimeId: string;
  uniqueId?: string;
  type: string;
  name?: string;
  position: Vec3;
  velocity?: Vec3;
  yaw: number;
  pitch: number;
  isHostile: boolean;
  isPlayer: boolean;
  distance?: number;
  lastSeenAt: number;
}

export interface InventoryItem {
  slot: number;
  name: string;
  runtimeId: number;
  count: number;
  damage?: number;
  customName?: string;
}

export interface WorldSnapshot {
  connected: boolean;
  dimension: string;
  timeOfDay: number;
  isNight: boolean;
  gameMode: string;
  position: Vec3;
  yaw: number;
  pitch: number;
  onGround: boolean;
  health: number;
  maxHealth: number;
  hunger: number;
  maxHunger: number;
  oxygen: number;
  selectedSlot: number;
  inventory: InventoryItem[];
  nearbyPlayers: PlayerInfo[];
  nearbyEntities: EntityInfo[];
  trackedBlockCount: number;
  updatedAt: number;
}

// ---------------------------------------------------------------------------
// AI Providers & Routing
// ---------------------------------------------------------------------------

export type AIProviderType = 'ollama' | 'openai-compatible';
export type AITaskRole = 'conversation' | 'planning' | 'reasoning' | 'classification';

export interface AIProviderCapabilities {
  streaming: boolean;
  toolCalling: boolean;
  structuredOutput: boolean;
}

export interface AIProviderConfig {
  id: string;
  name: string;
  type: AIProviderType;
  baseUrl: string;
  model: string;
  hasApiKey: boolean;
  timeoutMs: number;
  contextLength?: number;
  temperature: number;
  topP: number;
  maxOutputTokens: number;
  capabilities: AIProviderCapabilities;
  isActive: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface AIProviderStatus {
  id: string;
  reachable: boolean;
  lastCheckedAt: number;
  latencyMs?: number;
  availableModels: string[];
  detectedCapabilities?: Partial<AIProviderCapabilities>;
  error?: string;
}

export interface AIModelRouting {
  conversation?: { providerId: string; model: string };
  planning?: { providerId: string; model: string };
  reasoning?: { providerId: string; model: string };
  classification?: { providerId: string; model: string };
}

export const AIProviderCreateSchema = z.object({
  name: z.string().min(1).max(80),
  type: z.enum(['ollama', 'openai-compatible']),
  baseUrl: z.string().url().max(300),
  model: z.string().min(1).max(160),
  apiKey: z.string().max(500).optional(),
  timeoutMs: z.number().int().min(1000).max(300000).default(60000),
  contextLength: z.number().int().min(256).max(262144).optional(),
  temperature: z.number().min(0).max(2).default(0.4),
  topP: z.number().min(0).max(1).default(0.9),
  maxOutputTokens: z.number().int().min(64).max(32768).default(1024),
  capabilities: z
    .object({
      streaming: z.boolean().default(true),
      toolCalling: z.boolean().default(false),
      structuredOutput: z.boolean().default(false),
    })
    .default({ streaming: true, toolCalling: false, structuredOutput: false }),
});

export type AIProviderCreateInput = z.infer<typeof AIProviderCreateSchema>;

export const AIProviderUpdateSchema = AIProviderCreateSchema.partial().extend({
  clearApiKey: z.boolean().optional(),
});

export type AIProviderUpdateInput = z.infer<typeof AIProviderUpdateSchema>;

// ---------------------------------------------------------------------------
// Skills, Tasks & Planning
// ---------------------------------------------------------------------------

export type SkillCategory =
  | 'movement'
  | 'perception'
  | 'gathering'
  | 'crafting'
  | 'building'
  | 'survival'
  | 'combat'
  | 'interaction';

export type SupportStatus = 'implemented' | 'experimental' | 'unsupported';

export interface SkillMetadata {
  id: string;
  name: string;
  description: string;
  category: SkillCategory;
  supportStatus: SupportStatus;
  limitations?: string;
  timeoutMs: number;
  parametersSchema: Record<string, unknown>;
}

export interface SkillResult {
  skillId: string;
  success: boolean;
  message: string;
  data?: unknown;
  error?: StructuredError;
  durationMs: number;
  verified: boolean;
}

export const TASK_PRIORITIES = {
  SAFETY: 1,
  SURVIVAL: 2,
  USER_INSTRUCTION: 3,
  PROJECT: 4,
  AUTONOMOUS: 5,
} as const;

export type TaskPriority = (typeof TASK_PRIORITIES)[keyof typeof TASK_PRIORITIES];

export type TaskStatus =
  | 'pending'
  | 'running'
  | 'paused'
  | 'completed'
  | 'failed'
  | 'cancelled';

export interface AgentTask {
  id: string;
  title: string;
  description: string;
  priority: TaskPriority;
  status: TaskStatus;
  skillId?: string;
  parameters?: Record<string, unknown>;
  parentGoalId?: string;
  progress: number;
  message?: string;
  attempts: number;
  maxAttempts: number;
  createdAt: number;
  startedAt?: number;
  finishedAt?: number;
  error?: string;
}

export interface AgentGoal {
  id: string;
  userPrompt: string;
  title: string;
  status: TaskStatus;
  tasks: AgentTask[];
  createdAt: number;
  updatedAt: number;
}

// ---------------------------------------------------------------------------
// Autonomy & Companion
// ---------------------------------------------------------------------------

export type AutonomyMode = 'manual' | 'assistant' | 'companion' | 'autonomous';

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  source: 'dashboard' | 'minecraft' | 'agent';
  speakerName?: string;
  timestamp: number;
  metadata?: {
    intent?: string;
    taskId?: string;
    providerId?: string;
    model?: string;
    latencyMs?: number;
    fallbackUsed?: boolean;
  };
}

export interface CompanionActivity {
  id: string;
  kind: 'chat' | 'task' | 'skill' | 'survival' | 'navigation' | 'memory' | 'system';
  summary: string;
  detail?: string;
  status: 'info' | 'success' | 'warning' | 'error';
  timestamp: number;
}

export interface CompanionStatus {
  autonomyMode: AutonomyMode;
  activeTask: AgentTask | null;
  queuedTasks: AgentTask[];
  activeGoal: AgentGoal | null;
  followingPlayer: string | null;
  aiAvailable: boolean;
  aiPausedReason: string | null;
  activeProviderId: string | null;
  activeProviderName: string | null;
  activeModel: string | null;
  lastDecisionAt: number | null;
  metrics: PerformanceMetrics;
}

export interface PerformanceMetrics {
  uptimeMs: number;
  cpuPercent: number;
  memoryRssMb: number;
  heapUsedMb: number;
  llmRequestsTotal: number;
  llmRequestsFailed: number;
  llmAvgLatencyMs: number;
  llmTokensPrompt: number;
  llmTokensCompletion: number;
  packetsReceived: number;
  packetsSent: number;
  activeTaskCount: number;
}

// ---------------------------------------------------------------------------
// Persistent Memory
// ---------------------------------------------------------------------------

export type MemoryCategory = 'user' | 'world' | 'project' | 'episodic';

export interface MemoryEntry {
  id: string;
  category: MemoryCategory;
  key: string;
  title: string;
  content: string;
  location?: Vec3;
  dimension?: string;
  tags: string[];
  importance: number; // 1-10
  createdAt: number;
  updatedAt: number;
  lastAccessedAt: number;
}

export const MemoryCreateSchema = z.object({
  category: z.enum(['user', 'world', 'project', 'episodic']),
  key: z.string().min(1).max(120),
  title: z.string().min(1).max(200),
  content: z.string().min(1).max(4000),
  location: z
    .object({ x: z.number(), y: z.number(), z: z.number() })
    .optional(),
  dimension: z.string().max(64).optional(),
  tags: z.array(z.string().max(40)).max(20).default([]),
  importance: z.number().int().min(1).max(10).default(5),
});

export type MemoryCreateInput = z.infer<typeof MemoryCreateSchema>;

// ---------------------------------------------------------------------------
// Logging
// ---------------------------------------------------------------------------

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export type LogSubsystem =
  | 'system'
  | 'auth'
  | 'discovery'
  | 'network'
  | 'protocol'
  | 'ai'
  | 'agent'
  | 'planner'
  | 'skills'
  | 'navigation'
  | 'perception'
  | 'memory'
  | 'storage'
  | 'security';

export interface LogEntry {
  id: string;
  timestamp: number;
  level: LogLevel;
  subsystem: LogSubsystem;
  message: string;
  context?: Record<string, unknown>;
}

// ---------------------------------------------------------------------------
// Application Configuration
// ---------------------------------------------------------------------------

export const AppConfigSchema = z.object({
  application: z
    .object({
      name: z.string().default('BLOCKMATE'),
      theme: z.enum(['dark', 'light']).default('dark'),
      language: z.string().default('en'),
    })
    .default({}),
  minecraft: z
    .object({
      edition: z.literal('bedrock').default('bedrock'),
      autoReconnect: z.boolean().default(true),
      discoveryEnabled: z.boolean().default(true),
      discoveryIntervalMs: z.number().int().min(2000).max(60000).default(8000),
      defaultTransport: z.enum(['auto', 'raknet', 'nethernet']).default('auto'),
      targetVersion: z.string().optional(),
      allowOfflineJoin: z.boolean().default(true),
    })
    .default({}),
  ai: z
    .object({
      provider: z.enum(['ollama', 'openai-compatible']).default('ollama'),
      activeProviderId: z.string().nullable().default(null),
      model: z.string().default('qwen2.5:7b'),
      temperature: z.number().min(0).max(2).default(0.4),
      maxConcurrentRequests: z.number().int().min(1).max(8).default(1),
      requestTimeout: z.number().int().min(1000).max(300000).default(60000),
      maxHistoryMessages: z.number().int().min(4).max(100).default(20),
      tokenBudgetPerRequest: z.number().int().min(256).max(32768).default(3072),
      routing: z
        .object({
          conversation: z.object({ providerId: z.string(), model: z.string() }).optional(),
          planning: z.object({ providerId: z.string(), model: z.string() }).optional(),
          reasoning: z.object({ providerId: z.string(), model: z.string() }).optional(),
          classification: z.object({ providerId: z.string(), model: z.string() }).optional(),
        })
        .default({}),
    })
    .default({}),
  agent: z
    .object({
      autonomy: z.enum(['manual', 'assistant', 'companion', 'autonomous']).default('assistant'),
      followDistance: z.number().min(1.5).max(16).default(3),
      survivalEnabled: z.boolean().default(true),
      memoryEnabled: z.boolean().default(true),
      personality: z
        .string()
        .max(500)
        .default('Helpful, friendly, concise gaming partner who speaks naturally and stays honest about what worked.'),
      chatFrequency: z.enum(['quiet', 'normal', 'talkative']).default('normal'),
      respondToInGameChat: z.boolean().default(true),
      ownerUsername: z.string().max(64).default(''),
      explorationRadius: z.number().int().min(8).max(256).default(48),
    })
    .default({}),
  performance: z
    .object({
      observationInterval: z.number().int().min(250).max(10000).default(1000),
      maxTaskConcurrency: z.number().int().min(1).max(4).default(2),
      enableDebugLogging: z.boolean().default(false),
      maxTrackedBlocks: z.number().int().min(500).max(50000).default(8000),
      maxMemoryEntries: z.number().int().min(50).max(5000).default(500),
    })
    .default({}),
});

export type AppConfig = z.infer<typeof AppConfigSchema>;

// ---------------------------------------------------------------------------
// WebSocket Events (Backend -> Dashboard)
// ---------------------------------------------------------------------------

export type ServerEvent =
  | { type: 'snapshot'; data: DashboardSnapshot }
  | { type: 'log'; data: LogEntry }
  | { type: 'auth.state'; data: AuthState }
  | { type: 'discovery.servers'; data: DiscoveredServer[] }
  | { type: 'connection.status'; data: ConnectionStatus }
  | { type: 'world.state'; data: WorldSnapshot }
  | { type: 'companion.status'; data: CompanionStatus }
  | { type: 'companion.activity'; data: CompanionActivity }
  | { type: 'chat.message'; data: ChatMessage }
  | { type: 'providers.updated'; data: AIProviderConfig[] }
  | { type: 'memory.updated'; data: { action: 'upsert' | 'delete' | 'clear'; id?: string } }
  | { type: 'config.updated'; data: AppConfig }
  | { type: 'error'; data: StructuredError };

export interface DashboardSnapshot {
  version: string;
  config: AppConfig;
  auth: AuthState;
  connection: ConnectionStatus;
  discoveredServers: DiscoveredServer[];
  world: WorldSnapshot;
  companion: CompanionStatus;
  providers: AIProviderConfig[];
  skills: SkillMetadata[];
  recentChat: ChatMessage[];
  recentActivities: CompanionActivity[];
  recentLogs: LogEntry[];
}
