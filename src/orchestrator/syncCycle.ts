import type { ClientDbEngine } from '../db/clientDbEngine.js';
import type { createDivergenceGuard } from '../providers/compactionAndConflict.js';
import type { ISyncTransport } from '../providers/transport.js';
import type { IDeltaLog, IRecordConflict } from '../providers/types.js';
import { shouldSyncTable } from '../tables/tableFilter.js';
import type {
  IsTableEnabledPredicate,
  ISyncStore,
  SyncProviderChannel,
  SyncedTableDefinition,
} from '../types/index.js';

export interface ISyncCycleConflictPayload {
  provider: 'local' | 'drive';
  appliedDeltasStorageKey?: string;
  conflicts: IRecordConflict[];
  autoMergedCount: number;
  autoMergeableDeltas: IDeltaLog[];
  safeRemoteDeltas: IDeltaLog[];
  localOnlyDeltas: IDeltaLog[];
  conflictedRemoteDeltas: IDeltaLog[];
}

export interface RunSyncCycleParams {
  transport: ISyncTransport;
  engine: ClientDbEngine;
  store: ISyncStore;
  tables: SyncedTableDefinition[];
  isTableEnabled?: IsTableEnabledPredicate;
  divergenceGuard: ReturnType<typeof createDivergenceGuard>;
  hydratedFlagKey: string;
  autoCompact: boolean;
  onBeforeHydrate?: () => Promise<void>;
}

export type SyncCycleResult =
  | { status: 'CONFLICTS'; payload: ISyncCycleConflictPayload }
  | { status: 'SYNCED'; pushedCount: number; appliedCount: number };

function filterDeltasByScope(
  deltas: IDeltaLog[],
  tables: SyncedTableDefinition[],
  isTableEnabled: IsTableEnabledPredicate | undefined,
  channel: SyncProviderChannel,
  mode: 'push' | 'pull',
): IDeltaLog[] {
  return deltas.filter((delta) => {
    const tableDef = tables.find((t) => t.name === delta.table);
    const target = tableDef ?? { name: delta.table, syncPolicy: 'always' as const };
    return shouldSyncTable(target, isTableEnabled, { channel, mode });
  });
}

function countDomainRows(
  tables: SyncedTableDefinition[],
  queryRows: ClientDbEngine['queryRows'],
): number {
  let count = 0;
  for (const t of tables) {
    if (t.name === 'settings') continue;
    try {
      const rows = queryRows<{ c: number }>(`SELECT COUNT(*) as c FROM ${t.name}`);
      count += Number(rows[0]?.c ?? 0);
    } catch {}
  }
  return count;
}

async function hydrateFromMasterIfEmpty(
  params: RunSyncCycleParams,
): Promise<void> {
  const { transport, engine, store, tables, hydratedFlagKey, onBeforeHydrate } = params;
  const alreadyHydrated =
    typeof localStorage !== 'undefined' &&
    localStorage.getItem(hydratedFlagKey) === '1';

  const domainRowCount = countDomainRows(tables, engine.queryRows);
  if (domainRowCount > 0 || alreadyHydrated) {
    return;
  }

  const masterBytes = await transport.readMasterBaseline();
  if (!masterBytes) {
    return;
  }

  const settingsTable = tables.find((t) => t.name === 'settings');
  let preservedSettings: Record<string, unknown>[] = [];
  if (settingsTable) {
    try {
      preservedSettings = settingsTable.exportRows(engine.queryRows);
    } catch {}
  }

  if (onBeforeHydrate) {
    await onBeforeHydrate();
  }
  await engine.importDatabaseBuffer(masterBytes, store);

  if (settingsTable && preservedSettings.length > 0) {
    try {
      if (settingsTable.exportRows(engine.queryRows).length === 0) {
        settingsTable.importRows(preservedSettings, engine.executeSql, store);
        store.notify();
      }
    } catch {}
  }

  if (typeof localStorage !== 'undefined') {
    localStorage.setItem(hydratedFlagKey, '1');
  }
}

export async function runSyncCycle(
  params: RunSyncCycleParams,
): Promise<SyncCycleResult> {
  const { transport, engine, tables, isTableEnabled, divergenceGuard, autoCompact } = params;
  const channel = transport.channel;
  const appliedSet = divergenceGuard.getAppliedDeltaSet(transport.appliedDeltasStorageKey);

  await hydrateFromMasterIfEmpty(params);

  const remoteEntries = await transport.listRemoteDeltas(appliedSet);
  const myClientId = engine.getClientId();
  const foreignDeltas = remoteEntries
    .map((e) => e.delta)
    .filter((d) => d.client_id !== myClientId);

  const scopedForeign = filterDeltasByScope(
    foreignDeltas,
    tables,
    isTableEnabled,
    channel,
    'pull',
  );
  const allPending = engine.getPendingDeltas(channel);
  const scopedPending: IDeltaLog[] = [];
  for (const delta of allPending) {
    const tableDef = tables.find((t) => t.name === delta.table);
    const target = tableDef ?? { name: delta.table, syncPolicy: 'always' as const };
    if (shouldSyncTable(target, isTableEnabled, { channel, mode: 'push' })) {
      scopedPending.push(delta);
    } else {
      engine.removePendingDelta(channel, delta.id);
    }
  }

  let pendingToPush = scopedPending;
  let foreignToApply = scopedForeign;

  if (scopedForeign.length > 0 && scopedPending.length > 0) {
    const detection = divergenceGuard.detectDeltaConflicts(
      scopedPending,
      scopedForeign,
      undefined,
      tables,
    );
    if (detection.conflicts.length > 0) {
      return {
        status: 'CONFLICTS',
        payload: {
          provider: channel as 'local' | 'drive',
          appliedDeltasStorageKey: transport.appliedDeltasStorageKey,
          conflicts: detection.conflicts,
          autoMergedCount: detection.autoMergeableDeltas.length,
          autoMergeableDeltas: detection.autoMergeableDeltas,
          safeRemoteDeltas: detection.safeRemoteDeltas,
          localOnlyDeltas: detection.localOnlyDeltas,
          conflictedRemoteDeltas: detection.conflictedRemoteDeltas,
        },
      };
    }
    const supersededSet = new Set(detection.supersededLocalKeys ?? []);
    if (supersededSet.size > 0) {
      for (const d of scopedPending) {
        if (supersededSet.has(`${d.table}:${d.data?.id}`)) {
          engine.removePendingDelta(channel, d.id);
        }
      }
    }
    pendingToPush = detection.localOnlyDeltas;
    foreignToApply = [
      ...detection.safeRemoteDeltas,
      ...detection.autoMergeableDeltas,
    ];
  }

  let pushedCount = 0;
  for (const delta of pendingToPush) {
    const tokens = await transport.pushDelta(delta);
    for (const token of tokens) appliedSet.add(token);
    engine.removePendingDelta(channel, delta.id);
    pushedCount++;
  }

  let appliedCount = 0;
  if (foreignToApply.length > 0) {
    appliedCount = divergenceGuard.applyDeltaList(foreignToApply, channel);
  }

  const tokensByDeltaId = new Map(remoteEntries.map((e) => [e.delta.id, e.trackingTokens]));
  for (const d of foreignDeltas) {
    for (const token of tokensByDeltaId.get(d.id) ?? [d.id]) {
      appliedSet.add(token);
    }
  }
  divergenceGuard.saveAppliedDeltaSet(transport.appliedDeltasStorageKey, appliedSet);

  if (autoCompact && remoteEntries.length > 0 && transport.shouldCompact && transport.compact) {
    try {
      if (await transport.shouldCompact(remoteEntries.length)) {
        await transport.compact();
      }
    } catch (err) {
      console.warn('[client-sync] Compaction notice:', err);
    }
  }

  return { status: 'SYNCED', pushedCount, appliedCount };
}
