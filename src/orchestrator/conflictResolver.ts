import type { ClientDbEngine } from '../db/clientDbEngine.js';
import type { createDivergenceGuard } from '../providers/compactionAndConflict.js';
import type { IDeltaLog } from '../providers/types.js';
import type { ISyncCycleConflictPayload } from './syncCycle.js';

export interface ResolveConflictsParams {
  payload: ISyncCycleConflictPayload;
  decisions: Record<string, 'LOCAL' | 'REMOTE'>;
  storagePrefix: string;
  engine: ClientDbEngine;
  divergenceGuard: ReturnType<typeof createDivergenceGuard>;
  capturePreSyncSnapshot: () => Promise<void>;
}

function collectTrackingTokens(delta: IDeltaLog): string[] {
  const driveDelta = delta as IDeltaLog & {
    _driveFileId?: string;
    _driveFileName?: string;
  };
  const tokens = [delta.id];
  if (driveDelta._driveFileId) tokens.push(driveDelta._driveFileId);
  if (driveDelta._driveFileName) tokens.push(driveDelta._driveFileName);
  return tokens;
}

export async function resolveSyncConflicts(
  params: ResolveConflictsParams,
): Promise<void> {
  const {
    payload,
    decisions,
    storagePrefix,
    engine,
    divergenceGuard,
    capturePreSyncSnapshot,
  } = params;

  await capturePreSyncSnapshot();

  const remoteWins: IDeltaLog[] = [];
  const remoteWinnerKeys = new Set<string>();

  for (const c of payload.conflicts) {
    if (decisions[c.recordId] !== 'REMOTE') continue;
    remoteWinnerKeys.add(`${c.table}:${c.recordId}`);
    if (c.remoteAction !== 'DELETE') {
      try {
        engine.executeSql(
          'DELETE FROM deleted_records WHERE entity_type = ? AND entity_id = ?',
          [c.table, c.recordId],
        );
      } catch (err) {
        console.warn('[client-sync] Tombstone clear notice:', err);
      }
    }
    remoteWins.push({
      id: `resolved_${c.recordId}_${Date.now()}`,
      client_id: 'remote_resolution',
      timestamp: new Date().toISOString(),
      action: c.remoteAction ?? 'UPSERT',
      table: c.table,
      data: { id: c.recordId, ...c.remoteData },
    });
  }

  divergenceGuard.applyDeltaList(
    [
      ...payload.safeRemoteDeltas,
      ...(payload.autoMergeableDeltas ?? []),
      ...remoteWins,
    ],
    payload.provider,
  );

  const appliedKey =
    payload.appliedDeltasStorageKey ??
    (payload.provider === 'drive'
      ? `${storagePrefix}_gdrive_applied_deltas`
      : `${storagePrefix}_local_sync_applied_deltas`);
  const appliedSet = divergenceGuard.getAppliedDeltaSet(appliedKey);
  const allRemote = [
    ...payload.safeRemoteDeltas,
    ...(payload.autoMergeableDeltas ?? []),
    ...(payload.conflictedRemoteDeltas ?? []),
  ];
  for (const d of allRemote) {
    for (const token of collectTrackingTokens(d)) {
      appliedSet.add(token);
    }
  }
  divergenceGuard.saveAppliedDeltaSet(appliedKey, appliedSet);

  const pendingForChannel = engine.getPendingDeltas(payload.provider);
  for (const pd of pendingForChannel) {
    if (remoteWinnerKeys.has(`${pd.table}:${pd.data?.id}`)) {
      engine.removePendingDelta(payload.provider, pd.id);
    }
  }
}
