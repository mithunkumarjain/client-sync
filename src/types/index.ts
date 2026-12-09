export type SyncProviderChannel = 'local' | 'drive' | 'dropbox' | 'onedrive' | (string & {});

export type SyncPolicy = 'always' | 'optional' | 'local_only';

export type ConflictStrategy = 'prompt' | 'lww';

export type TableSyncMode = 'push' | 'pull' | 'export' | 'import' | 'digest';

export interface TableSyncContext {
  channel?: SyncProviderChannel;
  mode: TableSyncMode;
}

export type IsTableEnabledPredicate = (
  tableName: string,
  context?: TableSyncContext,
) => boolean;

export type SqlExecutor = (sql: string, bind?: unknown[]) => void;

export type SqlQueryRunner = <T = Record<string, unknown>>(
  sql: string,
  bind?: unknown[],
) => T[];

export interface ISyncStore {
  clear: () => void;
  notify: () => void;
  [collection: string]: any;
}

export interface ISqliteDb {
  exec(options: {
    sql: string;
    bind?: unknown[];
    rowMode?: 'object' | 'array';
    callback?: (row: unknown) => void;
  }): void;
  exec(sql: string): void;
  export?(): Uint8Array;
  pointer?: number;
}

export type DbBootStatus = 'IDLE' | 'BOOTING' | 'READY' | 'ERROR';

export interface IDeltaQueueItem {
  id: string;
  client_id: string;
  timestamp: string;
  action: 'UPSERT' | 'DELETE';
  table: string;
  data: { id: string; [key: string]: unknown };
}

export interface IMigrationStep {
  version: number;
  name?: string;
  up: (executeSql: SqlExecutor, queryRows: SqlQueryRunner) => void;
}

export interface SyncedTableDefinition {
  name: string;
  syncPolicy?: SyncPolicy;
  autoMergeFields?: string[];
  conflictStrategy?: ConflictStrategy;
  exportRows: (queryRows: SqlQueryRunner) => any[];
  importRows: (
    rows: any[],
    executeSql: SqlExecutor,
    store: ISyncStore,
  ) => void;
  applyRemoteUpsert: (
    data: any,
    executeSql: SqlExecutor,
    store: ISyncStore,
  ) => void;
  applyRemoteDelete: (
    id: string,
    executeSql: SqlExecutor,
    store: ISyncStore,
    data?: Record<string, any>,
  ) => void;
  hydrateStore: (
    queryRows: SqlQueryRunner,
    store: ISyncStore,
  ) => void;
}

export interface SyncedTableColumnDefinition {
  name: string;
  isJson?: boolean;
  isBoolean?: boolean;
  defaultValue?: unknown;
  aliases?: string[];
  transformIncoming?: (value: unknown, record: Record<string, unknown>) => unknown;
}

export interface SyncedTableAdapterOptions<T extends { id: string }> {
  name: string;
  syncPolicy?: SyncPolicy;
  autoMergeFields?: string[];
  conflictStrategy?: ConflictStrategy;
  columns: (string | SyncedTableColumnDefinition)[];
  parseColumns?: boolean;
  mapRowToEntity?: (row: Record<string, unknown>) => T;
  getStoreMap?: (store: ISyncStore) => Map<string, any> | undefined;
  afterImport?: (
    executeSql: SqlExecutor,
    queryRowsFn: SqlQueryRunner,
    store: ISyncStore,
  ) => void;
  beforeRemoteDelete?: (
    id: string,
    queryRowsFn: SqlQueryRunner,
    data?: Record<string, any>,
  ) => void;
  afterRemoteChange?: (
    id: string,
    store: ISyncStore,
    action: 'UPSERT' | 'DELETE',
  ) => void;
  changeEventName?: string;
  createEventDetail?: (
    data: any,
    action: 'UPSERT' | 'DELETE',
  ) => Record<string, unknown> | undefined;
}

export interface IEngineStorageKeys {
  databaseFilename: string;
  indexedDbStoreName: string;
  indexedDbStorageKey: string;
  pendingDeltasPrefix: string;
  pendingDeltasChangedEvent: string;
}

export interface ISyncEngineConfig {
  storagePrefix: string;
  scopeKey?: string;
  schemaVersion: number;
  baseSchemaDdl?: string;
  migrations?: IMigrationStep[];
  tables: SyncedTableDefinition[] | (() => SyncedTableDefinition[]);
  store: ISyncStore;
  sqlite3InitModule?: (opts?: {
    print?: () => void;
    printErr?: (...args: unknown[]) => void;
  }) => Promise<unknown>;
  isTableEnabled?: IsTableEnabledPredicate;
  channels?: SyncProviderChannel[];
  databaseFilename?: string;
  indexedDbStoreName?: string;
  indexedDbStorageKey?: string;
  pendingDeltasPrefix?: string;
  pendingDeltasChangedEvent?: string;
  legacyPendingDeltasKey?: string;
  onBeforeOpenDb?: (context: {
    sqlite3: unknown;
    DatabaseConstructor: unknown;
    isOpfs: boolean;
    databasePath: string;
  }) => Promise<void> | void;
  onBeforeInit?: () => Promise<void> | void;
  onAfterMigrations?: (
    executeSql: SqlExecutor,
    queryRows: SqlQueryRunner,
  ) => void;
  onAfterImport?: (
    executeSql: SqlExecutor,
    queryRows: SqlQueryRunner,
    store: ISyncStore,
  ) => void;
  onAfterInit?: (
    executeSql: SqlExecutor,
    queryRows: SqlQueryRunner,
    store: ISyncStore,
  ) => Promise<void> | void;
  onClearAllData?: (executeSql: SqlExecutor) => void;
}
