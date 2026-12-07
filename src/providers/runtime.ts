import type {
  IDeltaQueueItem,
  IsTableEnabledPredicate,
  ISyncStore,
  SqlExecutor,
  SqlQueryRunner,
  SyncedTableDefinition,
  SyncProviderChannel,
} from '../types/index.js';
import type { ISyncConstants } from './syncConfig.js';
import type { createSyncDiagnostics } from './syncDiagnostics.js';
import type { createVaultStore } from './vaultStore.js';

export interface ISyncEngineAdapter {
  queryRows: SqlQueryRunner;
  executeSql: SqlExecutor;
  exportDatabaseBuffer: (channel?: SyncProviderChannel) => Uint8Array;
  importDatabaseBuffer: (buffer: Uint8Array, store?: ISyncStore) => Promise<void>;
  getClientId: () => string;
  getPendingDeltas: (channel?: SyncProviderChannel) => IDeltaQueueItem[];
  removePendingDelta: (channel: SyncProviderChannel, deltaId: string) => void;
  clearPendingDeltas: (channel?: SyncProviderChannel) => void;
  isDbReady: () => boolean;
  computeContentDigest: () => Promise<string>;
}

export interface ISyncProviderRuntime {
  appName: string;
  storagePrefix: string;
  scopeKey?: string;
  eventPrefix?: string;
  constants: ISyncConstants;
  engine: ISyncEngineAdapter;
  tables: SyncedTableDefinition[] | (() => SyncedTableDefinition[]);
  isTableEnabled?: IsTableEnabledPredicate;
  store: ISyncStore;
  getSetting?: (key: string) => string | null;
  setSetting?: (key: string, value: string) => void;
  vaultStore?: ReturnType<typeof createVaultStore>;
  diagnostics?: ReturnType<typeof createSyncDiagnostics>;
  isDeltaResolved?: (delta: { id: string; table: string; data: { id: string } }) => boolean;
  compactionConfig?: {
    maxDeltaFileCount?: number;
    maxDaysInterval?: number;
    archiveGracePeriodMs?: number;
  };
}

export function resolveRuntimeTables(
  tables: SyncedTableDefinition[] | (() => SyncedTableDefinition[]),
): SyncedTableDefinition[] {
  return typeof tables === 'function' ? tables() : tables;
}

export function resolveScopedId(prefix: string, scopeKey?: string): string {
  const normalized = scopeKey?.trim();
  return normalized && normalized !== 'default' ? `${prefix}_${normalized}` : prefix;
}
