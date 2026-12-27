import { generateKeyPairSync } from 'node:crypto';
import prismarineAuth, {
  type Authflow as AuthflowType,
  type Cache,
  type CacheFactory,
  type ServerDeviceCodeResponse,
} from 'prismarine-auth';

const { Authflow, Titles } = prismarineAuth;
import type {
  AuthState,
  BotAccountProfile,
  DeviceCodePrompt,
} from '@blockmate/shared-types';
import { BlockmateError, toStructuredError, type SecretVault } from '@blockmate/core';
import type { BlockmateDatabase } from '@blockmate/storage';
import type { SubsystemLogger } from '@blockmate/logging';

const PROFILE_SETTING_KEY = 'auth_profile_v1';
const ACCOUNT_ID_KEY = 'auth_account_id_v1';
const CACHE_PREFIX = 'prismarine_auth:';

/**
 * Encrypted prismarine-auth CacheFactory backed by SecretVault (AES-256-GCM in SQLite).
 * Prevents storing plaintext Microsoft/Xbox tokens on disk.
 */
export function createEncryptedCacheFactory(
  vault: SecretVault,
  onKeyTracked?: (fullKey: string) => void,
): CacheFactory {
  return ({ username, cacheName }) => {
    const key = `${CACHE_PREFIX}${username}:${cacheName}`;
    onKeyTracked?.(key);

    const cache: Cache = {
      async reset(): Promise<void> {
        vault.deleteSecret(key);
      },
      async getCached(): Promise<unknown> {
        const raw = vault.getSecret(key);
        if (!raw) return {};
        try {
          return JSON.parse(raw);
        } catch {
          return {};
        }
      },
      async setCached(value: unknown): Promise<void> {
        vault.setSecret(key, JSON.stringify(value));
      },
      async setCachedPartial(value: unknown): Promise<void> {
        const current = (await cache.getCached()) as Record<string, unknown>;
        const merged = {
          ...current,
          ...(value && typeof value === 'object' ? (value as Record<string, unknown>) : {}),
        };
        vault.setSecret(key, JSON.stringify(merged));
      },
    };

    return cache;
  };
}

export interface AuthManagerOptions {
  vault: SecretVault;
  db: BlockmateDatabase;
  logger?: SubsystemLogger;
  fetchImpl?: typeof fetch;
}

export class AuthManager {
  private readonly vault: SecretVault;
  private readonly db: BlockmateDatabase;
  private readonly logger?: SubsystemLogger;
  private readonly fetchImpl: typeof fetch;
  private readonly listeners = new Set<(state: AuthState) => void>();
  private readonly trackedCacheKeys = new Set<string>();

  private state: AuthState;
  private activeFlow: AuthflowType | null = null;
  private loginInFlight: Promise<BotAccountProfile> | null = null;
  private accountId: string;

  constructor(options: AuthManagerOptions) {
    this.vault = options.vault;
    this.db = options.db;
    this.logger = options.logger;
    this.fetchImpl = options.fetchImpl ?? fetch;

    this.accountId = this.db.getSetting<string>(ACCOUNT_ID_KEY) ?? 'blockmate-bot';
    const savedKeys = this.db.getSetting<string[]>('auth_cache_keys_v1') ?? [];
    for (const k of savedKeys) this.trackedCacheKeys.add(k);

    const savedProfile = this.db.getSetting<BotAccountProfile>(PROFILE_SETTING_KEY);
    if (savedProfile) {
      const expired =
        typeof savedProfile.tokenExpiresAt === 'number' &&
        savedProfile.tokenExpiresAt < Date.now();
      this.state = {
        status: expired ? 'expired' : 'authenticated',
        profile: { ...savedProfile, storageBackend: this.vault.backend },
        deviceCode: null,
        error: expired
          ? {
              code: 'AUTH_EXPIRED',
              message: 'Cached Xbox/Microsoft session expired. Please refresh or sign in again.',
              recoverable: true,
              timestamp: Date.now(),
            }
          : null,
      };
    } else {
      this.state = {
        status: 'unauthenticated',
        profile: null,
        deviceCode: null,
        error: null,
      };
    }
  }

  onChange(listener: (state: AuthState) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  getState(): AuthState {
    return structuredClone(this.state);
  }

  getAccountId(): string {
    return this.accountId;
  }

  /**
   * Returns an Authflow bound to BLOCKMATE's encrypted token cache so
   * bedrock-protocol can reuse the authenticated session directly.
   */
  getAuthflow(onMsaCode?: (data: ServerDeviceCodeResponse) => void): AuthflowType {
    const cacheFactory = createEncryptedCacheFactory(this.vault, (k) => {
      if (!this.trackedCacheKeys.has(k)) {
        this.trackedCacheKeys.add(k);
        this.db.setSetting('auth_cache_keys_v1', [...this.trackedCacheKeys]);
      }
    });

    const flow = new Authflow(
      this.accountId,
      cacheFactory,
      {
        flow: 'live',
        authTitle: Titles.MinecraftNintendoSwitch,
        deviceType: 'Nintendo',
      },
      (res) => {
        this.handleDeviceCode(res);
        onMsaCode?.(res);
      },
    );
    this.activeFlow = flow;
    return flow;
  }

  private setState(next: AuthState): void {
    this.state = next;
    for (const listener of this.listeners) {
      try {
        listener(this.getState());
      } catch {
        // isolate subscriber errors
      }
    }
  }

  private handleDeviceCode(res: ServerDeviceCodeResponse): void {
    const prompt: DeviceCodePrompt = {
      userCode: res.user_code,
      verificationUri: res.verification_uri,
      message: res.message,
      expiresAt: Date.now() + (res.expires_in ?? 900) * 1000,
    };
    this.logger?.info('Microsoft device authorization code ready', {
      verificationUri: prompt.verificationUri,
      expiresAt: prompt.expiresAt,
    });
    this.setState({
      ...this.state,
      status: 'awaiting_device_code',
      deviceCode: prompt,
      error: null,
    });
  }

  /**
   * Initiates or refreshes Microsoft/Xbox authentication via device code flow.
   * Validates Xbox identity (XUID, Gamertag) and checks Bedrock multiplayer token readiness.
   * Never requests or stores raw passwords and never logs tokens.
   */
  async signIn(options?: { forceRefresh?: boolean; switchAccountLabel?: string }): Promise<BotAccountProfile> {
    if (this.loginInFlight) {
      return this.loginInFlight;
    }

    if (options?.switchAccountLabel) {
      this.clearCachedTokens();
      this.accountId = options.switchAccountLabel.trim().slice(0, 64) || `blockmate-${Date.now()}`;
      this.db.setSetting(ACCOUNT_ID_KEY, this.accountId);
    } else if (options?.forceRefresh) {
      this.clearCachedTokens();
    }

    this.setState({
      status: 'authenticating',
      profile: this.state.profile,
      deviceCode: null,
      error: null,
    });

    const promise = (async (): Promise<BotAccountProfile> => {
      try {
        const flow = this.getAuthflow();
        const xboxToken = await flow.getXboxToken();

        // Fetch Xbox Gamertag using XSTS token (never log Authorization header)
        let gamertag = `Player-${xboxToken.userXUID.slice(-4)}`;
        try {
          const profileRes = await this.fetchImpl(
            `https://profile.xboxlive.com/users/xuid(${encodeURIComponent(xboxToken.userXUID)})/settings?settings=GameDisplayName`,
            {
              headers: {
                Authorization: `XBL3.0 x=${xboxToken.userHash};${xboxToken.XSTSToken}`,
                'x-xbl-contract-version': '2',
                Accept: 'application/json',
              },
              signal: AbortSignal.timeout(10000),
            },
          );
          if (profileRes.ok) {
            const json = (await profileRes.json()) as {
              profileUsers?: Array<{ settings?: Array<{ id?: string; value?: string }> }>;
            };
            const name = json.profileUsers?.[0]?.settings?.find(
              (s) => s.id === 'GameDisplayName',
            )?.value;
            if (name && name.trim().length > 0) {
              gamertag = name.trim();
            }
          }
        } catch (err) {
          this.logger?.warn('Could not fetch Xbox Gamertag; falling back to XUID suffix', {
            error: err instanceof Error ? err.message : String(err),
          });
        }

        // Validate Minecraft Bedrock multiplayer token issuance (entitlement/permission check)
        let entitlementVerified = false;
        let entitlementNote = 'Xbox Live authenticated; Bedrock multiplayer token check not yet verified.';
        try {
          const kp = generateKeyPairSync('ec', { namedCurve: 'secp256r1' });
          const bedrockAuth = await flow.getMinecraftBedrockToken(kp.publicKey);
          if (bedrockAuth && (bedrockAuth.chain?.length > 0 || Boolean(bedrockAuth.token))) {
            entitlementVerified = true;
            entitlementNote = 'Minecraft Bedrock multiplayer token verified.';
          }
        } catch (entErr) {
          const msg = entErr instanceof Error ? entErr.message : String(entErr);
          entitlementNote = `Bedrock multiplayer check failed: ${msg}`;
          this.logger?.warn('Bedrock multiplayer token check failed', { reason: msg });
        }

        const profile: BotAccountProfile = {
          gamertag,
          xuid: xboxToken.userXUID,
          entitlementVerified,
          entitlementNote,
          tokenExpiresAt: typeof xboxToken.expiresOn === 'number' ? xboxToken.expiresOn : undefined,
          authenticatedAt: Date.now(),
          storageBackend: this.vault.backend,
        };

        this.db.setSetting(PROFILE_SETTING_KEY, profile);
        this.logger?.info('Bot account authenticated successfully', {
          gamertag: profile.gamertag,
          xuid: profile.xuid,
          entitlementVerified: profile.entitlementVerified,
          storageBackend: profile.storageBackend,
        });

        this.setState({
          status: 'authenticated',
          profile,
          deviceCode: null,
          error: null,
        });
        return profile;
      } catch (err) {
        const structured = toStructuredError(err, 'AUTH_FAILED');
        this.logger?.error('Microsoft/Xbox authentication failed', {
          code: structured.code,
          message: structured.message,
        });
        this.setState({
          status: 'error',
          profile: this.state.profile,
          deviceCode: null,
          error: structured,
        });
        throw new BlockmateError(structured.code, structured.message, { cause: err });
      } finally {
        this.loginInFlight = null;
      }
    })();

    this.loginInFlight = promise;
    return promise;
  }

  /**
   * Checks cached token health without triggering an interactive device login.
   */
  async validateSession(): Promise<AuthState> {
    if (!this.state.profile) {
      return this.getState();
    }
    if (
      typeof this.state.profile.tokenExpiresAt === 'number' &&
      this.state.profile.tokenExpiresAt < Date.now()
    ) {
      this.setState({
        status: 'expired',
        profile: this.state.profile,
        deviceCode: null,
        error: {
          code: 'AUTH_EXPIRED',
          message: 'Bot session has expired. Please sign in again.',
          recoverable: true,
          timestamp: Date.now(),
        },
      });
    }
    return this.getState();
  }

  private clearCachedTokens(): void {
    for (const key of this.trackedCacheKeys) {
      this.vault.deleteSecret(key);
    }
    this.trackedCacheKeys.clear();
    this.db.setSetting('auth_cache_keys_v1', []);
    this.activeFlow = null;
  }

  logout(): AuthState {
    this.clearCachedTokens();
    this.db.setSetting(PROFILE_SETTING_KEY, null);
    this.logger?.info('Logged out bot account and cleared encrypted token cache');
    this.setState({
      status: 'unauthenticated',
      profile: null,
      deviceCode: null,
      error: null,
    });
    return this.getState();
  }
}
