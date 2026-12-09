import { buildPartialUpdateSql } from '../db/sqlUpdateBuilder.js';
import type {
  ISyncStore,
  SqlQueryRunner,
  SyncedTableAdapterOptions,
  SyncedTableColumnDefinition,
  SyncedTableDefinition,
} from '../types/index.js';

let defaultQueryRunner: SqlQueryRunner | null = null;

export function setDefaultTableQueryRunner(runner: SqlQueryRunner | null): void {
  defaultQueryRunner = runner;
}

function resolveQueryRunner(explicit?: SqlQueryRunner): SqlQueryRunner {
  if (explicit) return explicit;
  if (defaultQueryRunner) return defaultQueryRunner;
  throw new Error('SQLite queryRows runner is not configured for syncedTableAdapter');
}

function normalizeColumns(
  columns: (string | SyncedTableColumnDefinition)[],
): SyncedTableColumnDefinition[] {
  return columns.map((col) => (typeof col === 'string' ? { name: col } : col));
}

function resolveColumnValue(
  col: SyncedTableColumnDefinition,
  record: Record<string, unknown>,
  fallbackToDefault: boolean,
): unknown {
  let val = record[col.name];
  if (val === undefined && col.aliases) {
    for (const alias of col.aliases) {
      if (record[alias] !== undefined) {
        val = record[alias];
        break;
      }
    }
  }
  if (val === undefined && fallbackToDefault) {
    val = col.defaultValue !== undefined ? col.defaultValue : null;
  }
  if (col.transformIncoming) {
    val = col.transformIncoming(val, record);
  }
  if (col.isJson && val !== undefined && val !== null) {
    val = typeof val === 'string' ? val : JSON.stringify(val);
  }
  if (col.isBoolean && val !== undefined && val !== null) {
    val = val ? 1 : 0;
  }
  return val;
}

export function createSyncedTableAdapter<T extends { id: string }>(
  options: SyncedTableAdapterOptions<T> & { queryRows?: SqlQueryRunner },
): SyncedTableDefinition {
  const {
    name,
    syncPolicy = 'always',
    autoMergeFields,
    conflictStrategy,
    columns: rawColumns,
    parseColumns = false,
    mapRowToEntity: explicitMapRowToEntity,
    getStoreMap,
    afterImport,
    beforeRemoteDelete,
    afterRemoteChange,
    changeEventName,
    createEventDetail,
    queryRows: explicitQueryRows,
  } = options;

  const cols = normalizeColumns(rawColumns);
  const columnNames = cols.map((c) => c.name);
  const mapRowToEntity =
    explicitMapRowToEntity ??
    ((row: Record<string, unknown>): T => {
      if (!parseColumns) return row as unknown as T;
      const mapped: Record<string, unknown> = { ...row };
      for (const col of cols) {
        const val = mapped[col.name];
        if (col.isJson && typeof val === 'string') {
          try {
            mapped[col.name] = JSON.parse(val);
          } catch {
            mapped[col.name] = col.defaultValue ?? val;
          }
        }
        if (col.isBoolean && val !== undefined && val !== null && typeof val !== 'boolean') {
          mapped[col.name] = val === 1 || val === '1' || val === 'true';
        }
      }
      return mapped as unknown as T;
    });

  return {
    name,
    syncPolicy,
    autoMergeFields,
    conflictStrategy,
    exportRows: (queryRowsFn) => queryRowsFn(`SELECT * FROM ${name}`),
    importRows: (rows, executeSql, store) => {
      executeSql(`DELETE FROM ${name};`);
      const placeholders = ['?'].concat(columnNames.map(() => '?')).join(', ');
      const insertSql = `INSERT OR IGNORE INTO ${name} (id, ${columnNames.join(', ')}) VALUES (${placeholders})`;

      for (const row of rows) {
        const bindValues: unknown[] = [row.id];
        for (const col of cols) {
          bindValues.push(resolveColumnValue(col, row, true));
        }
        executeSql(insertSql, bindValues);

        const storeMap = getStoreMap ? getStoreMap(store) : undefined;
        if (storeMap) {
          storeMap.set(row.id, mapRowToEntity(row));
        }
      }

      if (afterImport) {
        afterImport(executeSql, resolveQueryRunner(explicitQueryRows), store);
      }
      store.notify();
      if (changeEventName && typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent(changeEventName));
      }
    },
    applyRemoteUpsert: (data, executeSql, store) => {
      const queryRowsFn = resolveQueryRunner(explicitQueryRows);
      const tombstoned = queryRowsFn<{ deleted_at?: string }>(
        'SELECT deleted_at FROM deleted_records WHERE entity_type = ? AND entity_id = ? LIMIT 1',
        [name, data.id],
      );
      if (tombstoned.length > 0) {
        const deletedAt = tombstoned[0]?.deleted_at;
        const recordTimestamp = data?.updated_at || data?.created_at;
        const recordMs = recordTimestamp ? Date.parse(String(recordTimestamp)) : Number.NaN;
        const deletedMs = deletedAt ? Date.parse(String(deletedAt)) : Number.NaN;
        const isStale =
          !recordTimestamp ||
          !deletedAt ||
          (!Number.isNaN(recordMs) && !Number.isNaN(deletedMs)
            ? recordMs <= deletedMs
            : String(recordTimestamp) <= String(deletedAt));
        if (isStale) {
          return;
        }
        executeSql(
          'DELETE FROM deleted_records WHERE entity_type = ? AND entity_id = ?',
          [name, data.id],
        );
      }

      const existing = queryRowsFn(`SELECT * FROM ${name} WHERE id = ?`, [data.id])[0];
      if (existing) {
        const fields: Record<string, unknown> = {};
        for (const col of cols) {
          const hasProp =
            Object.prototype.hasOwnProperty.call(data, col.name) ||
            (col.aliases &&
              col.aliases.some((a) => Object.prototype.hasOwnProperty.call(data, a)));
          if (hasProp) {
            fields[col.name] = resolveColumnValue(col, data, false);
          }
        }
        const update = buildPartialUpdateSql(name, 'id', data.id, fields);
        if (update) {
          executeSql(update.sql, update.bind);
        }
        const updatedRow = queryRowsFn(`SELECT * FROM ${name} WHERE id = ?`, [data.id])[0];
        const storeMap = getStoreMap ? getStoreMap(store) : undefined;
        if (storeMap && updatedRow) {
          storeMap.set(data.id, mapRowToEntity(updatedRow));
        }
      } else {
        const placeholders = ['?'].concat(columnNames.map(() => '?')).join(', ');
        const insertSql = `INSERT OR REPLACE INTO ${name} (id, ${columnNames.join(', ')}) VALUES (${placeholders})`;
        const bindValues: unknown[] = [data.id];
        for (const col of cols) {
          bindValues.push(resolveColumnValue(col, data, true));
        }
        executeSql(insertSql, bindValues);
        const updatedRow = queryRowsFn(`SELECT * FROM ${name} WHERE id = ?`, [data.id])[0];
        const storeMap = getStoreMap ? getStoreMap(store) : undefined;
        if (storeMap && updatedRow) {
          storeMap.set(data.id, mapRowToEntity(updatedRow));
        } else if (storeMap) {
          storeMap.set(data.id, mapRowToEntity(data));
        }
      }

      if (afterRemoteChange) {
        afterRemoteChange(data.id, store, 'UPSERT');
      }
      store.notify();
      if (changeEventName && typeof window !== 'undefined') {
        const detail = createEventDetail ? createEventDetail(data, 'UPSERT') : undefined;
        window.dispatchEvent(new CustomEvent(changeEventName, { detail }));
      }
    },
    applyRemoteDelete: (id, executeSql, store, data) => {
      const queryRowsFn = resolveQueryRunner(explicitQueryRows);
      const deleteTs = data?._deltaTimestamp || data?.deleted_at || data?.updated_at;
      const deleteMs = deleteTs ? Date.parse(String(deleteTs)) : Number.NaN;
      if (Number.isFinite(deleteMs)) {
        const existing = queryRowsFn<{ updated_at?: string; created_at?: string }>(
          `SELECT * FROM ${name} WHERE id = ?`,
          [id],
        )[0];
        const existingTs = existing?.updated_at || existing?.created_at;
        const existingMs = existingTs ? Date.parse(String(existingTs)) : Number.NaN;
        if (Number.isFinite(existingMs) && existingMs > deleteMs) {
          return;
        }
      }
      if (beforeRemoteDelete) {
        beforeRemoteDelete(id, queryRowsFn, data);
      }
      executeSql(`DELETE FROM ${name} WHERE id = ?`, [id]);
      const recordedDeletedAt =
        deleteTs && Number.isFinite(deleteMs) ? String(deleteTs) : new Date().toISOString();
      executeSql(
        'INSERT OR REPLACE INTO deleted_records (entity_type, entity_id, deleted_at) VALUES (?, ?, ?)',
        [name, id, recordedDeletedAt],
      );
      const storeMap = getStoreMap ? getStoreMap(store) : undefined;
      if (storeMap) {
        storeMap.delete(id);
      }
      if (afterRemoteChange) {
        afterRemoteChange(id, store, 'DELETE');
      }
      store.notify();
      if (changeEventName && typeof window !== 'undefined') {
        const detail = createEventDetail ? createEventDetail(id, 'DELETE') : undefined;
        window.dispatchEvent(new CustomEvent(changeEventName, { detail }));
      }
    },
    hydrateStore: (queryRowsFn, store) => {
      const storeMap = getStoreMap ? getStoreMap(store) : undefined;
      if (storeMap) {
        const rows = queryRowsFn(`SELECT * FROM ${name}`);
        for (const r of rows) {
          storeMap.set(String(r.id), mapRowToEntity(r));
        }
      }
    },
  };
}
