export const MAX_SYNC_HISTORY_ENTRIES = 20;

export type SyncAttemptType =
  | 'BOOT_HYDRATION'
  | 'BOOT_RENEWAL'
  | 'MANUAL_CONNECT'
  | 'MANUAL_SYNC';

export type SyncAttemptOutcome =
  | 'SUCCESS'
  | 'ERROR'
  | 'RENEWAL_NEEDED'
  | 'DISABLED'
  | 'SKIPPED';

export interface ISyncAttemptRecord {
  timestamp: string;
  attemptType: SyncAttemptType;
  outcome: SyncAttemptOutcome;
  detail?: string;
  provider?: 'local' | 'drive';
}

export interface IDiagnosticStatusSnapshot {
  gisSdkLoaded: boolean;
  clientIdPresent: boolean;
  tokenStatus: 'valid' | 'expired' | 'absent';
  syncState: string;
}

export function createSyncDiagnostics(
  appName: string,
  storagePrefix: string,
  scopeKey?: string,
) {
  const normalizedScope = scopeKey?.trim();
  const scopeSuffix =
    normalizedScope && normalizedScope !== 'default' ? `_${normalizedScope}` : '';
  const storageKey = `${storagePrefix}_drive_sync_history${scopeSuffix}`;

  function getSyncHistory(): ISyncAttemptRecord[] {
    try {
      if (typeof localStorage === 'undefined') return [];
      const stored = localStorage.getItem(storageKey);
      if (!stored) return [];
      const parsed: unknown = JSON.parse(stored);
      return Array.isArray(parsed)
        ? (parsed as ISyncAttemptRecord[]).slice(-MAX_SYNC_HISTORY_ENTRIES)
        : [];
    } catch {
      return [];
    }
  }

  function recordSyncAttempt(
    attemptType: SyncAttemptType | string,
    outcome: SyncAttemptOutcome,
    detail?: string,
    provider: 'local' | 'drive' = 'drive',
  ): void {
    try {
      if (typeof localStorage === 'undefined') return;
      const record: ISyncAttemptRecord = {
        timestamp: new Date().toISOString(),
        attemptType: attemptType as SyncAttemptType,
        outcome,
        ...(detail === undefined ? {} : { detail }),
        provider,
      };
      const history = [...getSyncHistory(), record].slice(-MAX_SYNC_HISTORY_ENTRIES);
      localStorage.setItem(storageKey, JSON.stringify(history));
    } catch {}
  }

  function generateDiagnosticSummary(status: IDiagnosticStatusSnapshot): string {
    const recentHistory = getSyncHistory().slice(-5);
    const historyLines = recentHistory.length
      ? recentHistory.map(
          (entry) =>
            `- ${entry.timestamp} | ${entry.provider === 'local' ? '[Local] ' : ''}${entry.attemptType} | ${entry.outcome}${entry.detail ? ` | ${entry.detail}` : ''}`,
        )
      : ['- none'];
    return [
      `${appName} Sync Diagnostics`,
      `GIS SDK: ${status.gisSdkLoaded ? 'loaded' : 'not loaded'}`,
      `Client ID: ${status.clientIdPresent ? 'present' : 'absent'}`,
      `Token: ${status.tokenStatus}`,
      `Sync state: ${status.syncState}`,
      'Recent attempts:',
      ...historyLines,
    ].join('\n');
  }

  return {
    getSyncHistory,
    recordSyncAttempt,
    generateDiagnosticSummary,
  };
}
