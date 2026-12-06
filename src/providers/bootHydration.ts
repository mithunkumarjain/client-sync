import type { ITokenSession } from './types.js';

export type BootHydrationStorage = Pick<
  Storage,
  'getItem' | 'setItem' | 'removeItem'
>;

export type BootHydrationResult =
  | { outcome: 'synced'; session: ITokenSession; redirectHandled: boolean }
  | { outcome: 'renewal-needed'; clientId: string; redirectHandled: boolean }
  | { outcome: 'disabled'; redirectHandled: boolean }
  | { outcome: 'skipped-missing-client-id'; redirectHandled: boolean }
  | { outcome: 'skipped-renewal-already-attempted'; redirectHandled: boolean };

export interface BootHydrationInput {
  storage: BootHydrationStorage | null;
  hash?: string;
  getStoredClientId: () => string;
  isTokenExpired: (expiresAtMs: number) => boolean;
  currentTimeMs?: number;
  renewalAttempted: { current: boolean };
  legacyConfigKey?: string;
  newConfigKey?: string;
}

function parseHashParams(hash: string): Record<string, string> {
  const params: Record<string, string> = {};
  const regex = /([^&=]+)=([^&]*)/g;
  const cleanHash = hash.startsWith('#') ? hash.substring(1) : hash;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(cleanHash)) !== null) {
    params[decodeURIComponent(match[1])] = decodeURIComponent(match[2]);
  }
  return params;
}

function readConfigFallback(
  storage: BootHydrationStorage,
  newKey?: string,
  legacyKey?: string,
): string | null {
  if (newKey) {
    const current = storage.getItem(newKey);
    if (current !== null) return current;
    if (legacyKey) {
      const legacy = storage.getItem(legacyKey);
      if (legacy !== null) {
        storage.setItem(newKey, legacy);
        return storage.getItem(newKey);
      }
    }
  }
  return null;
}

export function hydrateDriveSyncOnBoot(
  input: BootHydrationInput,
): BootHydrationResult {
  const {
    storage,
    hash = '',
    getStoredClientId,
    isTokenExpired,
    currentTimeMs = Date.now(),
    renewalAttempted,
    legacyConfigKey,
    newConfigKey,
  } = input;
  let redirectHandled = false;

  if (storage && hash) {
    const params = parseHashParams(hash);
    if (params.access_token) {
      const expiresAtMs =
        currentTimeMs + parseInt(params.expires_in || '3600', 10) * 1000;
      storage.setItem('gdrive_sync_enabled', 'true');
      storage.setItem('gdrive_token', params.access_token);
      storage.setItem('gdrive_token_expires_at', expiresAtMs.toString());
      redirectHandled = true;
    }
  }

  const isSyncEnabled =
    storage !== null && storage.getItem('gdrive_sync_enabled') !== 'false';
  let token = storage?.getItem('gdrive_token') ?? null;
  let email = storage?.getItem('gdrive_email') || '';
  const savedExpiresAt = storage?.getItem('gdrive_token_expires_at');
  let expiresAtMs = savedExpiresAt ? parseInt(savedExpiresAt, 10) : 0;

  if (!token && storage) {
    const savedConfig = readConfigFallback(storage, newConfigKey, legacyConfigKey);
    if (savedConfig) {
      const parsed = JSON.parse(savedConfig) as {
        token?: string;
        email?: string;
        expiresAtMs?: number;
      };
      token = parsed.token ?? null;
      email = parsed.email || '';
      expiresAtMs = parsed.expiresAtMs || currentTimeMs + 3600000;
    }
  }

  if (token && !isTokenExpired(expiresAtMs)) {
    return {
      outcome: 'synced',
      session: { accessToken: token, expiresAtMs, userEmail: email },
      redirectHandled,
    };
  }

  storage?.removeItem('gdrive_token');
  storage?.removeItem('gdrive_token_expires_at');
  if (!isSyncEnabled) return { outcome: 'disabled', redirectHandled };

  const clientId = getStoredClientId();
  if (!clientId) return { outcome: 'skipped-missing-client-id', redirectHandled };
  if (renewalAttempted.current) {
    return { outcome: 'skipped-renewal-already-attempted', redirectHandled };
  }

  renewalAttempted.current = true;
  return { outcome: 'renewal-needed', clientId, redirectHandled };
}
