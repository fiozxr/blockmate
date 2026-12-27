export type ConnectionState =
  | 'DISCONNECTED'
  | 'DISCOVERING'
  | 'SERVER_SELECTED'
  | 'AUTHENTICATING'
  | 'CONNECTING'
  | 'SPAWNING'
  | 'INITIALIZING'
  | 'CONNECTED'
  | 'RECONNECTING'
  | 'FAILED';

export type TransportType = 'auto' | 'raknet' | 'nethernet';
export type AutonomyMode = 'manual' | 'assistant' | 'companion' | 'autonomous';
export type MemoryCategory = 'user' | 'world' | 'project' | 'episodic';
export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export interface StructuredError {
  code: string;
  message: string;
  details?: string;
  recoverable: boolean;
  timestamp: number;
}

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface DiscoveredServer {
  id: string;
  name: string;
  subMotd?: string;
  host: string;
  port: number;
  edition: string;
  protocolVersion?: number;
  version?: string;
  playerCount?: number;
  maxPlayers?: number;
  gameMode?: string;
  networkId?: string;
  transport: 'raknet' | 'nethernet';
  latencyMs?: number;
  firstSeenAt: number;
  lastSeenAt: number;
  source: string;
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

export interface ConnectionStatus {
  state: ConnectionState;
  target: { name?: string; host: string; port: number; transport?: TransportType; offline?: boolean; version?: string; username?: string } | null;
  transport: 'raknet' | 'nethernet' | null;
  connectedSince: number | null;
  reconnectAttempt: number;
  latencyMs: number | null;
  error: StructuredError | null;
  spawnConfirmed: boolean;
  protocolVersion: string | null;
  movementAuthority: string;
}

export interface AuthState {
  status: 'unauthenticated' | 'awaiting_device_code' | 'authenticating' | 'authenticated' | 'expired' | 'error';
  profile: {
    gamertag: string;
    xuid: string;
    entitlementVerified: boolean;
    entitlementNote: string;
    tokenExpiresAt?: number;
    authenticatedAt: number;
    storageBackend: 'os-keychain' | 'encrypted-file';
  } | null;
  deviceCode: {
    userCode: string;
    verificationUri: string;
    message: string;
    expiresAt: number;
  } | null;
  error: StructuredError | null;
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
  inventory: Array<{ slot: number; name: string; count: number }>;
  nearbyPlayers: Array<{ runtimeId: string; username: string; distance?: number }>;
  nearbyEntities: Array<{ runtimeId: string; type: string; isHostile: boolean; distance?: number }>;
  trackedBlockCount: number;
  updatedAt: number;
}

export interface AIProviderStatus {
  id: string;
  reachable: boolean;
  lastCheckedAt: number;
  latencyMs?: number;
  availableModels: string[];
  error?: string;
}

export interface AIProviderConfig {
  id: string;
  name: string;
  type: 'ollama' | 'openai-compatible';
  baseUrl: string;
  model: string;
  hasApiKey: boolean;
  timeoutMs: number;
  contextLength?: number;
  temperature: number;
  topP: number;
  maxOutputTokens: number;
  capabilities: { streaming: boolean; toolCalling: boolean; structuredOutput: boolean };
  isActive: boolean;
  status?: AIProviderStatus | null;
}

export interface SkillMetadata {
  id: string;
  name: string;
  description: string;
  category: string;
  supportStatus: 'implemented' | 'experimental' | 'unsupported';
  limitations?: string;
  timeoutMs: number;
  parametersSchema: Record<string, unknown>;
}

export interface AgentTask {
  id: string;
  title: string;
  description: string;
  priority: number;
  status: string;
  skillId?: string;
  progress: number;
  message?: string;
  error?: string;
}

export interface PerformanceMetrics {
  uptimeMs: number;
  cpuPercent: number;
  memoryRssMb: number;
  heapUsedMb: number;
  llmRequestsTotal: number;
  llmRequestsFailed: number;
  llmAvgLatencyMs: number;
  packetsReceived: number;
  packetsSent: number;
  activeTaskCount: number;
}

export interface CompanionStatus {
  autonomyMode: AutonomyMode;
  activeTask: AgentTask | null;
  queuedTasks: AgentTask[];
  followingPlayer: string | null;
  aiAvailable: boolean;
  aiPausedReason: string | null;
  activeProviderId: string | null;
  activeProviderName: string | null;
  activeModel: string | null;
  metrics: PerformanceMetrics;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  source: string;
  speakerName?: string;
  timestamp: number;
  metadata?: { intent?: string; taskId?: string; model?: string; latencyMs?: number; fallbackUsed?: boolean };
}

export interface CompanionActivity {
  id: string;
  kind: string;
  summary: string;
  detail?: string;
  status: 'info' | 'success' | 'warning' | 'error';
  timestamp: number;
}

export interface MemoryEntry {
  id: string;
  category: MemoryCategory;
  key: string;
  title: string;
  content: string;
  location?: Vec3;
  dimension?: string;
  tags: string[];
  importance: number;
  updatedAt: number;
}

export interface LogEntry {
  id: string;
  timestamp: number;
  level: LogLevel;
  subsystem: string;
  message: string;
  context?: Record<string, unknown>;
}

export interface AppConfig {
  application: { name: string; theme: 'dark' | 'light'; language: string };
  minecraft: {
    edition: 'bedrock';
    autoReconnect: boolean;
    discoveryEnabled: boolean;
    discoveryIntervalMs: number;
    defaultTransport: TransportType;
    targetVersion?: string;
    allowOfflineJoin: boolean;
  };
  ai: {
    provider: 'ollama' | 'openai-compatible';
    activeProviderId: string | null;
    model: string;
    temperature: number;
    maxConcurrentRequests: number;
    requestTimeout: number;
    maxHistoryMessages: number;
    tokenBudgetPerRequest: number;
  };
  agent: {
    autonomy: AutonomyMode;
    followDistance: number;
    survivalEnabled: boolean;
    memoryEnabled: boolean;
    personality: string;
    chatFrequency: 'quiet' | 'normal' | 'talkative';
    respondToInGameChat: boolean;
    ownerUsername: string;
    explorationRadius: number;
  };
  performance: {
    observationInterval: number;
    maxTaskConcurrency: number;
    enableDebugLogging: boolean;
    maxTrackedBlocks: number;
    maxMemoryEntries: number;
  };
}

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
