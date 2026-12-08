import sqlite3InitModule, { type Sqlite3Static } from '@sqlite.org/sqlite-wasm';
import { PendingDeltaQueue } from '../deltas/pendingDeltaQueue.js';
import { setDefaultTableQueryRunner } from '../tables/syncedTableAdapter.js';
import { filterSyncableTables, shouldSyncTable } from '../tables/tableFilter.js';
import type {
  DbBootStatus,
  IDeltaQueueItem,
  IEngineStorageKeys,
  ISqliteDb,
  ISyncEngineConfig,
  ISyncStore,
  SyncProviderChannel,
  SyncedTableDefinition,
} from '../types/index.js';
import { computeContentDigestFromTables } from './contentDigest.js';

type MigrationDatabase = ISqliteDb & {
  close(): void;
  pointer?: number;
};

type MigrationDatabaseConstructor = new (
  filename: string,
  flags?: string,
) => MigrationDatabase;

const CORE_META_DDL = `
CREATE TABLE IF NOT EXISTS _client_sync_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS deleted_records (
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL PRIMARY KEY,
  deleted_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
`;

export function resolveEngineStorageKeys(
  config: Pick<
    ISyncEngineConfig,
    | 'storagePrefix'
    | 'scopeKey'
    | 'databaseFilename'
    | 'indexedDbStoreName'
    | 'indexedDbStorageKey'
    | 'pendingDeltasPrefix'
    | 'pendingDeltasChangedEvent'
  >,
): IEngineStorageKeys {
  const prefix = config.storagePrefix.trim();
  const normalizedScope = config.scopeKey?.trim();
  const hasScope = Boolean(normalizedScope && normalizedScope !== 'default');
  const scopeSuffix = hasScope ? `_${normalizedScope}` : '';

  return {
    databaseFilename:
      config.databaseFilename ?? `${prefix}${scopeSuffix}_database.sqlite`,
    indexedDbStoreName:
      config.indexedDbStoreName ?? `${prefix}StoreDB${scopeSuffix}`,
    indexedDbStorageKey:
      config.indexedDbStorageKey ?? `${prefix}_db_bytes${scopeSuffix}`,
    pendingDeltasPrefix:
      config.pendingDeltasPrefix ?? `${prefix}_pending_deltas${scopeSuffix}`,
    pendingDeltasChangedEvent:
      config.pendingDeltasChangedEvent ?? `${prefix}_pending_deltas_changed`,
  };
}

function saveToIndexedDB(
  storeName: string,
  key: string,
  data: Uint8Array,
): Promise<void> {
  return new Promise((resolve) => {
    try {
      if (typeof indexedDB === 'undefined') return resolve();
      const request = indexedDB.open(storeName, 1);
      request.onupgradeneeded = () => {
        try {
          request.result.createObjectStore('kv');
        } catch {}
      };
      request.onsuccess = () => {
        try {
          const db = request.result;
          const tx = db.transaction('kv', 'readwrite');
          tx.objectStore('kv').put(data, key);
          tx.oncomplete = () => resolve();
          tx.onerror = () => resolve();
        } catch {
          resolve();
        }
      };
      request.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

function loadFromIndexedDB(
  storeName: string,
  key: string,
): Promise<Uint8Array | null> {
  return new Promise((resolve) => {
    try {
      if (typeof indexedDB === 'undefined') return resolve(null);
      const request = indexedDB.open(storeName, 1);
      request.onupgradeneeded = () => {
        try {
          request.result.createObjectStore('kv');
        } catch {}
      };
      request.onsuccess = () => {
        try {
          const db = request.result;
          const tx = db.transaction('kv', 'readonly');
          const getReq = tx.objectStore('kv').get(key);
          getReq.onsuccess = () => {
            const result = getReq.result;
            if (result instanceof Uint8Array) return resolve(result);
            if (result instanceof ArrayBuffer) return resolve(new Uint8Array(result));
            resolve(null);
          };
          getReq.onerror = () => resolve(null);
        } catch {
          resolve(null);
        }
      };
      request.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

function clearIndexedDBEntry(storeName: string, key: string): Promise<void> {
  return new Promise((resolve) => {
    try {
      if (typeof indexedDB === 'undefined') return resolve();
      const request = indexedDB.open(storeName, 1);
      request.onsuccess = () => {
        try {
          const db = request.result;
          const tx = db.transaction('kv', 'readwrite');
          tx.objectStore('kv').delete(key);
          tx.oncomplete = () => resolve();
          tx.onerror = () => resolve();
        } catch {
          resolve();
        }
      };
      request.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

async function copyDatabaseBytes(
  sqlite3: Sqlite3Static,
  DatabaseConstructor: MigrationDatabaseConstructor,
  destinationPath: string,
  bytes: Uint8Array,
  isOpfs: boolean,
): Promise<void> {
  const sqlite = sqlite3 as any;
  if (isOpfs && typeof (DatabaseConstructor as any).importDb === 'function') {
    await (DatabaseConstructor as any).importDb(destinationPath, bytes);
    return;
  }
  if (typeof sqlite?.capi?.sqlite3_js_posix_create_file === 'function') {
    sqlite.capi.sqlite3_js_posix_create_file(destinationPath, bytes, bytes.byteLength);
    return;
  }
  if (typeof sqlite?.capi?.sqlite3_js_vfs_create_file === 'function') {
    sqlite.capi.sqlite3_js_vfs_create_file(0, destinationPath, bytes, bytes.byteLength);
    return;
  }
  throw new Error('SQLite VFS does not expose a database file copy capability');
}

export class ClientDbEngine {
  private config: ISyncEngineConfig;
  private keys: IEngineStorageKeys;
  private deltaQueue: PendingDeltaQueue;
  private dbInstance: ISqliteDb | null = null;
  private initPromise: Promise<ISqliteDb> | null = null;
  private sqlite3Instance: Sqlite3Static | null = null;
  private dbBootStatus: DbBootStatus = 'IDLE';
  private vfsEngineUsed = 'Unknown';
  private autoSaveTimer: ReturnType<typeof setTimeout> | null = null;
  private activeTransactionCallbacks: Array<() => void> | null = null;

  constructor(config: ISyncEngineConfig) {
    this.config = config;
    this.keys = resolveEngineStorageKeys(config);
    this.deltaQueue = new PendingDeltaQueue({
      pendingDeltasPrefix: this.keys.pendingDeltasPrefix,
      pendingDeltasChangedEvent: this.keys.pendingDeltasChangedEvent,
      legacyPendingDeltasKey: config.legacyPendingDeltasKey,
      channels: config.channels,
      tables: () => this.getTables(),
      isTableEnabled: config.isTableEnabled,
    });
  }

  private getTables(): SyncedTableDefinition[] {
    return typeof this.config.tables === 'function'
      ? this.config.tables()
      : this.config.tables;
  }

  public getStorageKeys(): IEngineStorageKeys {
    return { ...this.keys };
  }

  public getBootStatus(): DbBootStatus {
    return this.dbBootStatus;
  }

  public isDbReady(): boolean {
    return this.dbBootStatus === 'READY' && this.dbInstance !== null;
  }

  public getVfsEngineUsed(): string {
    return this.vfsEngineUsed;
  }

  public getDb(): ISqliteDb | null {
    return this.dbInstance;
  }

  public getClientId(): string {
    return this.deltaQueue.getClientId();
  }

  public queryRows = <T = Record<string, unknown>>(
    sql: string,
    bind: unknown[] = [],
  ): T[] => {
    if (!this.dbInstance) throw new Error('SQLite WASM DB not initialized');
    const results: T[] = [];
    this.dbInstance.exec({
      sql,
      bind,
      rowMode: 'object',
      callback: (row) => {
        results.push(row as T);
      },
    });
    return results;
  };

  public scheduleAutoSave = (): void => {
    if (this.autoSaveTimer) clearTimeout(this.autoSaveTimer);
    this.autoSaveTimer = setTimeout(() => {
      try {
        const bytes = this.exportDatabaseBuffer();
        void saveToIndexedDB(
          this.keys.indexedDbStoreName,
          this.keys.indexedDbStorageKey,
          bytes,
        );
      } catch (e) {
        console.warn('[client-sync] Failed auto-persisting IndexedDB snapshot:', e);
      }
    }, 1000);
  };

  public executeSql = (sql: string, bind: unknown[] = []): void => {
    if (!this.dbInstance) throw new Error('SQLite WASM DB not initialized');
    this.dbInstance.exec({ sql, bind });

    const upperSql = sql.trim().toUpperCase();
    if (
      upperSql.startsWith('INSERT') ||
      upperSql.startsWith('UPDATE') ||
      upperSql.startsWith('DELETE') ||
      upperSql.startsWith('CREATE') ||
      upperSql.startsWith('DROP')
    ) {
      this.scheduleAutoSave();
    }
  };

  private applySchemaAndMigrations(): void {
    if (!this.dbInstance) return;
    this.dbInstance.exec({ sql: CORE_META_DDL });
    if (this.config.baseSchemaDdl) {
      this.dbInstance.exec({ sql: this.config.baseSchemaDdl });
    }

    const existingVersionRow = this.queryRows<{ value: string }>(
      "SELECT value FROM _client_sync_meta WHERE key = 'schema_version' LIMIT 1",
    )[0];
    const currentVersion = existingVersionRow ? Number(existingVersionRow.value) : 0;

    const sortedMigrations = [...(this.config.migrations ?? [])].sort(
      (a, b) => a.version - b.version,
    );
    for (const migration of sortedMigrations) {
      if (migration.version > currentVersion && migration.version <= this.config.schemaVersion) {
        migration.up(this.executeSql, this.queryRows);
      }
    }

    if (this.config.onAfterMigrations) {
      this.config.onAfterMigrations(this.executeSql, this.queryRows);
    }

    this.executeSql(
      "INSERT OR REPLACE INTO _client_sync_meta (key, value) VALUES ('schema_version', ?)",
      [String(this.config.schemaVersion)],
    );
  }

  public async initSqliteDb(storeOverride?: ISyncStore): Promise<ISqliteDb> {
    const store = storeOverride ?? this.config.store;
    if (this.dbInstance && this.dbBootStatus === 'READY') return this.dbInstance;
    if (this.initPromise) return this.initPromise;

    this.initPromise = (async () => {
      try {
        this.dbBootStatus = 'BOOTING';
        setDefaultTableQueryRunner(this.queryRows);

        if (this.config.onBeforeInit) {
          await this.config.onBeforeInit();
        }

        const initModule = (this.config.sqlite3InitModule ?? sqlite3InitModule) as unknown as (opts?: {
          print?: () => void;
          printErr?: (...args: unknown[]) => void;
        }) => Promise<Sqlite3Static>;
        const sqlite3 = await initModule({
          print: () => {},
          printErr: console.error,
        });
        this.sqlite3Instance = sqlite3;

        const dbPath = `/${this.keys.databaseFilename}`;

        if ('opfs' in sqlite3) {
          try {
            const OpfsDatabase = sqlite3.oo1
              .OpfsDb as unknown as MigrationDatabaseConstructor;
            if (this.config.onBeforeOpenDb) {
              await this.config.onBeforeOpenDb({
                sqlite3,
                DatabaseConstructor: OpfsDatabase,
                isOpfs: true,
                databasePath: dbPath,
              });
            }
            this.dbInstance = new OpfsDatabase(dbPath, 'ct');
            this.vfsEngineUsed = 'OPFS';
          } catch (opfsErr) {
            if (
              opfsErr instanceof Error &&
              opfsErr.name === 'DatabasePathMigrationError'
            ) {
              throw opfsErr;
            }
            console.warn('[client-sync] OPFS unavailable, using Memory VFS:', opfsErr);
          }
        }

        if (!this.dbInstance) {
          const MemoryDatabase = sqlite3.oo1
            .DB as unknown as MigrationDatabaseConstructor;
          if (this.config.onBeforeOpenDb) {
            await this.config.onBeforeOpenDb({
              sqlite3,
              DatabaseConstructor: MemoryDatabase,
              isOpfs: false,
              databasePath: dbPath,
            });
          }
          this.dbInstance = new MemoryDatabase(dbPath, 'ct');
          this.vfsEngineUsed = 'Memory VFS';
        }

        this.applySchemaAndMigrations();

        try {
          const storedBytes = await loadFromIndexedDB(
            this.keys.indexedDbStoreName,
            this.keys.indexedDbStorageKey,
          );
          if (storedBytes) {
            await this.importDatabaseBuffer(storedBytes, store);
          }
        } catch (e) {
          console.warn('[client-sync] Stored IndexedDB snapshot restore notice:', e);
        }

        if (this.config.onAfterInit) {
          await this.config.onAfterInit(this.executeSql, this.queryRows, store);
        }

        this.dbBootStatus = 'READY';
        if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
          window.dispatchEvent(new CustomEvent('db_ready'));
        }
        return this.dbInstance;
      } catch (err) {
        if (
          this.dbInstance &&
          typeof (this.dbInstance as unknown as { close?: () => void }).close === 'function'
        ) {
          try {
            (this.dbInstance as unknown as { close: () => void }).close();
          } catch {}
        }
        this.dbInstance = null;
        this.initPromise = null;
        this.dbBootStatus = 'ERROR';
        throw err;
      }
    })();

    return this.initPromise;
  }

  public exportDatabaseBuffer(channel?: SyncProviderChannel): Uint8Array {
    if (!this.dbInstance) throw new Error('SQLite WASM DB not initialized');
    const sqlite3 = this.sqlite3Instance as any;
    const allTables = this.getTables();
    const exportableTables = filterSyncableTables(
      allTables,
      this.config.isTableEnabled,
      { channel, mode: 'export' },
    );
    const hasExcludedTables = exportableTables.length < allTables.length;
    let buffer: Uint8Array | null = null;

    if (!hasExcludedTables && typeof sqlite3?.capi?.sqlite3_js_db_export === 'function') {
      try {
        buffer = sqlite3.capi.sqlite3_js_db_export(
          this.dbInstance.pointer ?? this.dbInstance,
        );
      } catch (e) {
        console.warn('[client-sync] sqlite3_js_db_export notice:', e);
      }
    }

    if (!buffer) {
      const dumpData: Record<string, any[]> = {};
      for (const table of exportableTables) {
        dumpData[table.name] = table.exportRows(this.queryRows);
      }
      try {
        dumpData.settings = this.queryRows('SELECT * FROM settings');
      } catch {}
      buffer = new TextEncoder().encode(JSON.stringify(dumpData));
    }

    if (!hasExcludedTables && !channel) {
      void saveToIndexedDB(
        this.keys.indexedDbStoreName,
        this.keys.indexedDbStorageKey,
        buffer,
      ).catch(() => {});
    }

    return buffer;
  }

  public async importDatabaseBuffer(
    buffer: Uint8Array,
    storeOverride?: ISyncStore,
  ): Promise<void> {
    if (!this.dbInstance) return;
    const store = storeOverride ?? this.config.store;
    try {
      const isSqliteBinary =
        buffer.byteLength >= 16 &&
        buffer[0] === 0x53 &&
        buffer[1] === 0x51 &&
        buffer[2] === 0x4c &&
        buffer[3] === 0x69;

      if (isSqliteBinary && this.sqlite3Instance) {
        try {
          if (typeof (this.dbInstance as any).close === 'function') {
            try {
              (this.dbInstance as any).close();
            } catch {}
          }
          const isOpfs = this.vfsEngineUsed === 'OPFS';
          const DatabaseConstructor = isOpfs
            ? (this.sqlite3Instance.oo1 as any).OpfsDb
            : (this.sqlite3Instance.oo1 as any).DB;

          const dbPath = `/${this.keys.databaseFilename}`;
          await copyDatabaseBytes(
            this.sqlite3Instance,
            DatabaseConstructor,
            dbPath,
            buffer,
            isOpfs,
          );

          this.dbInstance = new DatabaseConstructor(dbPath, 'ct');
          this.applySchemaAndMigrations();

          store.clear();
          for (const table of this.getTables()) {
            table.hydrateStore(this.queryRows, store);
          }
          store.notify();
          void saveToIndexedDB(
            this.keys.indexedDbStoreName,
            this.keys.indexedDbStorageKey,
            buffer,
          ).catch(() => {});
          return;
        } catch (err) {
          console.warn('[client-sync] Binary database import notice:', err);
        }
      }

      const text = new TextDecoder().decode(buffer);
      if (text.startsWith('{')) {
        const parsed = JSON.parse(text);
        const importableTables = filterSyncableTables(
          this.getTables(),
          this.config.isTableEnabled,
          { mode: 'import' },
        );
        store.clear();
        this.executeSql('BEGIN TRANSACTION;');
        for (const table of importableTables) {
          const rows = parsed[table.name];
          if (Array.isArray(rows)) {
            table.importRows(rows, this.executeSql, store);
          }
        }
        this.executeSql('COMMIT;');
        if (this.config.onAfterImport) {
          this.config.onAfterImport(this.executeSql, this.queryRows, store);
        }
        store.notify();
        void saveToIndexedDB(
          this.keys.indexedDbStoreName,
          this.keys.indexedDbStorageKey,
          buffer,
        ).catch(() => {});
      }
    } catch (e) {
      console.warn('[client-sync] importDatabaseBuffer notice:', e);
    }
  }

  public logLocalMutation(
    action: 'UPSERT' | 'DELETE',
    table: string,
    data: { id: string; [key: string]: unknown },
  ): IDeltaQueueItem {
    const deltaItem = this.deltaQueue.enqueueMutation(action, table, data);
    if (this.dbInstance) {
      try {
        if (action === 'DELETE') {
          this.dbInstance.exec({
            sql: 'INSERT OR REPLACE INTO deleted_records (entity_type, entity_id, deleted_at) VALUES (?, ?, ?)',
            bind: [table, data.id, deltaItem.timestamp],
          });
        } else {
          this.dbInstance.exec({
            sql: 'DELETE FROM deleted_records WHERE entity_type = ? AND entity_id = ?',
            bind: [table, data.id],
          });
        }
      } catch (e) {
        console.warn('[client-sync] Failed to update tombstone:', e);
      }
    }
    return deltaItem;
  }

  public applyRemoteDelta(
    delta: Pick<IDeltaQueueItem, 'action' | 'table' | 'data'>,
    channel?: SyncProviderChannel,
    storeOverride?: ISyncStore,
  ): boolean {
    const tableDef = this.getTables().find((t) => t.name === delta.table);
    if (!tableDef) return false;
    if (
      !shouldSyncTable(tableDef, this.config.isTableEnabled, {
        channel,
        mode: 'pull',
      })
    ) {
      return false;
    }

    const store = storeOverride ?? this.config.store;
    if (delta.action === 'UPSERT') {
      tableDef.applyRemoteUpsert(delta.data, this.executeSql, store);
      return true;
    }
    if (delta.action === 'DELETE') {
      tableDef.applyRemoteDelete(delta.data.id, this.executeSql, store, delta.data);
      return true;
    }
    return false;
  }

  public getPendingDeltas(channel: SyncProviderChannel = 'local'): IDeltaQueueItem[] {
    return this.deltaQueue.getPendingDeltas(channel);
  }

  public removePendingDelta(channel: SyncProviderChannel, deltaId: string): void {
    this.deltaQueue.removePendingDelta(channel, deltaId);
  }

  public clearPendingDeltas(channel?: SyncProviderChannel): void {
    this.deltaQueue.clearPendingDeltas(channel);
  }

  public async computeContentDigest(): Promise<string> {
    return computeContentDigestFromTables(
      this.queryRows,
      this.getTables(),
      this.config.isTableEnabled,
    );
  }

  public clearAllData(): void {
    if (!this.dbInstance) return;
    try {
      if (this.config.onClearAllData) {
        this.config.onClearAllData(this.executeSql);
      } else {
        for (const table of this.getTables()) {
          this.dbInstance.exec(`DELETE FROM ${table.name};`);
        }
        this.dbInstance.exec('DELETE FROM deleted_records;');
      }
      this.clearPendingDeltas();
      void clearIndexedDBEntry(
        this.keys.indexedDbStoreName,
        this.keys.indexedDbStorageKey,
      );
    } catch (e) {
      console.warn('[client-sync] clearAllData warning:', e);
    }
  }

  public clearIndexedDBStorage(): Promise<void> {
    return clearIndexedDBEntry(
      this.keys.indexedDbStoreName,
      this.keys.indexedDbStorageKey,
    );
  }

  public isInTransaction(): boolean {
    return this.activeTransactionCallbacks !== null;
  }

  public registerPostCommitCallback(cb: () => void): void {
    if (this.activeTransactionCallbacks !== null) {
      this.activeTransactionCallbacks.push(cb);
    } else {
      cb();
    }
  }

  public runInTransaction<T>(fn: () => T): T {
    if (!this.dbInstance) throw new Error('SQLite WASM DB not initialized');
    const isOuterTransaction = this.activeTransactionCallbacks === null;
    if (isOuterTransaction) {
      this.activeTransactionCallbacks = [];
    }

    let result!: T;
    let committedCallbacks: Array<() => void> | null = null;

    try {
      if (isOuterTransaction) {
        this.executeSql('BEGIN TRANSACTION;');
      }
      result = fn();
      if (isOuterTransaction) {
        this.executeSql('COMMIT;');
        committedCallbacks = this.activeTransactionCallbacks;
        this.activeTransactionCallbacks = null;
      }
    } catch (error) {
      if (isOuterTransaction) {
        const wasTimerPending = this.autoSaveTimer !== null;
        this.activeTransactionCallbacks = null;
        try {
          this.executeSql('ROLLBACK;');
        } catch (rollbackError) {
          console.error('[client-sync] Transaction rollback failed:', rollbackError);
        }
        if (wasTimerPending) {
          this.scheduleAutoSave();
        }
      }
      throw error;
    }

    if (committedCallbacks) {
      const callbackErrors: unknown[] = [];
      for (const cb of committedCallbacks) {
        try {
          cb();
        } catch (err) {
          callbackErrors.push(err);
        }
      }
      if (callbackErrors.length > 0) {
        throw callbackErrors[0];
      }
    }

    return result;
  }
}

export function createClientSyncEngine(config: ISyncEngineConfig): ClientDbEngine {
  return new ClientDbEngine(config);
}
