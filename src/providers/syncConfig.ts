export const COMPACTION_CONFIG = {
  MAX_DELTA_FILE_COUNT: 100,
  MAX_DAYS_INTERVAL: 14,
  COMPACTION_LEASE_DURATION_MS: 5 * 60 * 1000,
  ARCHIVE_GRACE_PERIOD_MS: 24 * 60 * 60 * 1000,
};

export const VAULT_CONFIG = {
  MAX_DAILY_SNAPSHOTS: 14,
  MAX_MANUAL_SNAPSHOTS: 5,
  MAX_PRE_RESTORE_SNAPSHOTS: 2,
  MAX_STORAGE_CAP_BYTES: 50 * 1024 * 1024,
  PRE_SYNC_SNAPSHOT_NAME: 'snapshot_immediate_pre_sync.sqlite',
  DAILY_SNAPSHOT_PREFIX: 'snapshot_daily_',
  PRE_RESTORE_SNAPSHOT_PREFIX: 'snapshot_before_restore_',
  MANUAL_SNAPSHOT_PREFIX: 'snapshot_manual_',
  VAULT_MANIFEST_NAME: 'vault_manifest.json',
} as const;

export const SYNC_POLL_CONFIG = {
  DEFAULT_POLL_INTERVAL_MS: 5 * 60 * 1000,
  MIN_POLL_INTERVAL_MS: 10 * 1000,
};

export interface ISyncConstants {
  DIR_DATA: string;
  DIR_DELTAS: string;
  DIR_ARCHIVE: string;
  DIR_ATTACHMENTS: string;
  DIR_BACKUPS: string;
  FILE_VAULT_MANIFEST_JSON: string;
  FILE_LOCAL_BASELINE_JSON: string;
  FILE_LOCAL_BASELINE_SQLITE: string;
  FILE_DRIVE_MASTER_SQLITE: string;
  FILE_DRIVE_MANIFEST_JSON: string;
  PROBE_FILENAME: string;
}

export function createSyncConstants(
  appName: string,
  storagePrefix: string,
): ISyncConstants {
  return {
    DIR_DATA: `${appName}_Data`,
    DIR_DELTAS: 'deltas',
    DIR_ARCHIVE: 'archive',
    DIR_ATTACHMENTS: 'attachments',
    DIR_BACKUPS: 'backups',
    FILE_VAULT_MANIFEST_JSON: 'vault_manifest.json',
    FILE_LOCAL_BASELINE_JSON: 'baseline.json',
    FILE_LOCAL_BASELINE_SQLITE: `${storagePrefix}_database.sqlite`,
    FILE_DRIVE_MASTER_SQLITE: `${storagePrefix}_master.sqlite`,
    FILE_DRIVE_MANIFEST_JSON: 'manifest.json',
    PROBE_FILENAME: `.${storagePrefix}-connectivity-probe.json`,
  };
}

const cachedDynamicIntervals = new Map<string, number>();

export function getDynamicPollIntervalMs(storagePrefix = 'client_sync'): number {
  const cached = cachedDynamicIntervals.get(storagePrefix);
  if (cached != null) return cached;
  if (typeof localStorage !== 'undefined') {
    const stored = Number(
      localStorage.getItem(`${storagePrefix}_remote_config_interval`) || 0,
    );
    if (stored >= SYNC_POLL_CONFIG.MIN_POLL_INTERVAL_MS) {
      cachedDynamicIntervals.set(storagePrefix, stored);
      return stored;
    }
  }
  return SYNC_POLL_CONFIG.DEFAULT_POLL_INTERVAL_MS;
}

export async function fetchRemoteAppConfig(
  storagePrefix = 'client_sync',
  configUrl = '/app-config.json',
): Promise<number> {
  try {
    if (typeof fetch === 'function') {
      const res = await fetch(configUrl, { cache: 'no-cache' });
      if (res.ok) {
        const data = await res.json();
        const ms = Number(data.syncPollIntervalMs);
        if (!isNaN(ms) && ms >= SYNC_POLL_CONFIG.MIN_POLL_INTERVAL_MS) {
          cachedDynamicIntervals.set(storagePrefix, ms);
          if (typeof localStorage !== 'undefined') {
            localStorage.setItem(`${storagePrefix}_remote_config_interval`, String(ms));
          }
          return ms;
        }
      }
    }
  } catch (e) {
    console.warn('[client-sync] Remote config fetch notice:', e);
  }
  return getDynamicPollIntervalMs(storagePrefix);
}
