import { shouldSyncTable } from '../tables/tableFilter.js';
import type { createGDriveTransport } from './gdriveTransport.js';
import type {
  createLocalTransport,
  ILocalSyncFolderHandle,
} from './localTransport.js';
import { resolveRuntimeTables, type ISyncProviderRuntime } from './runtime.js';
import type {
  ConflictStrategy,
  SyncedTableDefinition,
  SyncProviderChannel,
} from '../types/index.js';
import type {
  DivergenceStatus,
  IDeltaLog,
  IFieldConflict,
  IRecordConflict,
} from './types.js';

export function evaluateDivergence(params: {
  pendingCount: number;
  remoteDeltasCount: number;
  conflictsCount: number;
}): DivergenceStatus {
  const { pendingCount, remoteDeltasCount, conflictsCount } = params;
  if (conflictsCount > 0) return 'CONFLICT_REVIEW_NEEDED';
  if (pendingCount === 0 && remoteDeltasCount === 0) return 'IN_SYNC';
  if (pendingCount === 0 && remoteDeltasCount > 0) return 'FAST_PULL';
  if (pendingCount > 0 && remoteDeltasCount === 0) return 'CLEAN_PUSH';
  return 'AUTO_MERGEABLE';
}

function sortDeltasChronologically(deltas: IDeltaLog[]): IDeltaLog[] {
  return deltas
    .map((delta, index) => ({ delta, index, ts: Date.parse(delta.timestamp) }))
    .sort((a, b) => {
      const aValid = Number.isFinite(a.ts);
      const bValid = Number.isFinite(b.ts);
      if (aValid && bValid && a.ts !== b.ts) return a.ts - b.ts;
      return a.index - b.index;
    })
    .map((entry) => entry.delta);
}

function coalesceDeltasByRecord(
  deltas: IDeltaLog[],
): Map<string, { merged: IDeltaLog; rawDeltas: IDeltaLog[] }> {
  const grouped = new Map<string, { merged: IDeltaLog; rawDeltas: IDeltaLog[] }>();
  for (const delta of sortDeltasChronologically(deltas)) {
    const key = `${delta.table}:${delta.data.id}`;
    const existing = grouped.get(key);
    if (!existing) {
      grouped.set(key, {
        merged: { ...delta, data: { ...delta.data } },
        rawDeltas: [delta],
      });
      continue;
    }
    existing.rawDeltas.push(delta);
    if (delta.action === 'DELETE' || existing.merged.action === 'DELETE') {
      existing.merged = { ...delta, data: { ...delta.data } };
    } else {
      existing.merged = {
        ...delta,
        data: { ...existing.merged.data, ...delta.data },
      };
    }
  }
  return grouped;
}

export function detectDeltaConflicts(
  localPending: IDeltaLog[],
  remoteDeltas: IDeltaLog[],
  isResolved: (delta: IDeltaLog) => boolean = () => false,
  tables: SyncedTableDefinition[] = [],
): {
  conflicts: IRecordConflict[];
  autoMergeableDeltas: IDeltaLog[];
  safeRemoteDeltas: IDeltaLog[];
  localOnlyDeltas: IDeltaLog[];
  conflictedRemoteDeltas: IDeltaLog[];
  supersededLocalKeys: string[];
} {
  const autoMergeByTable = new Map<string, Set<string>>();
  const conflictStrategyByTable = new Map<string, ConflictStrategy>();
  for (const t of tables) {
    if (t.autoMergeFields && t.autoMergeFields.length > 0) {
      autoMergeByTable.set(t.name, new Set(t.autoMergeFields));
    }
    if (t.conflictStrategy) {
      conflictStrategyByTable.set(t.name, t.conflictStrategy);
    }
  }

  const localByRecord = coalesceDeltasByRecord(localPending);
  const remoteByRecord = coalesceDeltasByRecord(
    remoteDeltas.filter((remote) => !isResolved(remote)),
  );

  const conflicts: IRecordConflict[] = [];
  const autoMergeableDeltas: IDeltaLog[] = [];
  const safeRemoteDeltas: IDeltaLog[] = [];
  const conflictedRemoteDeltas: IDeltaLog[] = [];
  const conflictedKeys = new Set<string>();
  const supersededLocalKeys = new Set<string>();

  for (const [key, { merged: remote, rawDeltas }] of remoteByRecord.entries()) {
    const localEntry = localByRecord.get(key);
    if (!localEntry) {
      safeRemoteDeltas.push(...rawDeltas);
      continue;
    }
    const local = localEntry.merged;

    if (conflictStrategyByTable.get(remote.table) === 'lww') {
      const remoteMs = Date.parse(remote.timestamp || '');
      const localMs = Date.parse(local.timestamp || '');
      const remoteWins =
        Number.isFinite(remoteMs) && Number.isFinite(localMs)
          ? remoteMs >= localMs
          : true;
      if (remoteWins) {
        autoMergeableDeltas.push(...rawDeltas);
        supersededLocalKeys.add(key);
      }
      continue;
    }

    const tableAutoMerge = autoMergeByTable.get(remote.table);
    const fieldConflicts: IFieldConflict[] = [];
    const allFields = new Set([
      ...Object.keys(local.data || {}),
      ...Object.keys(remote.data || {}),
    ]);
    for (const field of allFields) {
      if (field === 'id' || field === 'updated_at' || tableAutoMerge?.has(field)) continue;
      const lv = local.data[field];
      const rv = remote.data[field];
      if (lv !== undefined && rv !== undefined && JSON.stringify(lv) !== JSON.stringify(rv)) {
        fieldConflicts.push({
          fieldName: field,
          fieldLabel: field,
          localValue: lv,
          remoteValue: rv,
        });
      }
    }

    if (fieldConflicts.length > 0 || local.action !== remote.action) {
      conflictedKeys.add(key);
      conflictedRemoteDeltas.push(...rawDeltas);
      conflicts.push({
        table: remote.table,
        recordId: remote.data.id,
        displayTitle: String(
          remote.data.title ||
            remote.data.name ||
            remote.data.description ||
            remote.data.id,
        ),
        conflicts: fieldConflicts,
        localAction: local.action,
        remoteAction: remote.action,
        localData: local.data,
        remoteData: remote.data,
      });
    } else {
      autoMergeableDeltas.push(...rawDeltas);
    }
  }

  const localOnlyDeltas = localPending.filter((d) => {
    const k = `${d.table}:${d.data.id}`;
    return !conflictedKeys.has(k) && !supersededLocalKeys.has(k);
  });

  return {
    conflicts,
    autoMergeableDeltas,
    safeRemoteDeltas,
    localOnlyDeltas,
    conflictedRemoteDeltas,
    supersededLocalKeys: Array.from(supersededLocalKeys),
  };
}

export function getAppliedDeltaSet(storageKey: string | null): Set<string> {
  if (!storageKey || typeof localStorage === 'undefined') return new Set();
  try {
    const raw = localStorage.getItem(storageKey);
    return new Set(raw ? (JSON.parse(raw) as string[]) : []);
  } catch {
    return new Set();
  }
}

export function saveAppliedDeltaSet(
  storageKey: string | null,
  appliedSet: Set<string>,
): void {
  if (!storageKey || typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(storageKey, JSON.stringify(Array.from(appliedSet)));
  } catch (err) {
    console.warn('[client-sync] Failed to persist applied delta set:', err);
  }
}

export function createDivergenceGuard(runtime: ISyncProviderRuntime) {
  function applyDeltaList(
    deltas: IDeltaLog[],
    channel: SyncProviderChannel,
  ): number {
    const tables = resolveRuntimeTables(runtime.tables);
    let applied = 0;
    for (const delta of sortDeltasChronologically(deltas)) {
      const tableDef = tables.find((t) => t.name === delta.table);
      if (
        !tableDef ||
        !shouldSyncTable(tableDef, runtime.isTableEnabled, {
          channel,
          mode: 'pull',
        })
      ) {
        continue;
      }
      if (delta.action === 'UPSERT') {
        tableDef.applyRemoteUpsert(
          delta.data,
          runtime.engine.executeSql,
          runtime.store,
        );
        applied++;
      } else if (delta.action === 'DELETE') {
        tableDef.applyRemoteDelete(
          delta.data.id,
          runtime.engine.executeSql,
          runtime.store,
          { ...(delta.data ?? {}), _deltaTimestamp: delta.timestamp },
        );
        applied++;
      }
    }
    if (applied > 0) {
      runtime.store.notify();
    }
    return applied;
  }

  return {
    evaluateDivergence,
    detectDeltaConflicts: (
      localPending: IDeltaLog[],
      remoteDeltas: IDeltaLog[],
      isResolved?: (delta: IDeltaLog) => boolean,
      tables?: SyncedTableDefinition[],
    ) =>
      detectDeltaConflicts(
        localPending,
        remoteDeltas,
        isResolved,
        tables ?? resolveRuntimeTables(runtime.tables),
      ),
    getAppliedDeltaSet,
    saveAppliedDeltaSet,
    applyDeltaList,
  };
}

export function createUnifiedCompaction(
  localTransport: ReturnType<typeof createLocalTransport>,
  gdriveTransport: ReturnType<typeof createGDriveTransport>,
) {
  async function compactAll(options: {
    localFolder?: ILocalSyncFolderHandle | null;
    drive?: {
      dataFolderId: string;
      deltasFolderId: string;
      archiveFolderId: string;
      accessToken: string;
    } | null;
  }) {
    const results: {
      localDeleted: number;
      driveDeleted: number;
    } = { localDeleted: 0, driveDeleted: 0 };

    if (options.localFolder?.handle) {
      const res = await localTransport.compactLocalDeltas(options.localFolder);
      results.localDeleted = res.deletedCount;
    }
    if (options.drive) {
      const res = await gdriveTransport.compactRemoteDeltas(
        options.drive.dataFolderId,
        options.drive.deltasFolderId,
        options.drive.archiveFolderId,
        options.drive.accessToken,
      );
      results.driveDeleted = res.deletedCount;
    }
    return results;
  }

  return { compactAll };
}
