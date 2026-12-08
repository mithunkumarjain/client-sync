import { shouldSyncTable } from '../tables/tableFilter.js';
import { COMPACTION_CONFIG } from './syncConfig.js';
import { generateDeltaFilename, parseDeltaTimestampFromFilename } from './deltaFilename.js';
import {
  resolveRuntimeTables,
  resolveScopedId,
  type ISyncProviderRuntime,
} from './runtime.js';
import type { ICompactionResult, IDeltaLog } from './types.js';

export interface ILocalSyncFolderHandle {
  handle: FileSystemDirectoryHandle | null;
  folderName: string;
  supportsLiveHandle: boolean;
}

export type LocalSyncPermissionState = 'granted' | 'denied' | 'prompt';

export interface ILocalSyncRestoreResult {
  folder: ILocalSyncFolderHandle | null;
  permission: LocalSyncPermissionState;
}

export interface IBaselineDescriptor {
  dataset_id: string;
  master_db_version: number;
  last_compacted_at: string;
  content_digest: string;
  master_checksum: string;
  updated_at: string;
  is_compacting?: boolean;
  compacting_client_id?: string | null;
  lease_expires_at?: string | null;
}

const STORE_NAME = 'folder_handles';
const HANDLE_KEY = 'local_sync_root_handle';

export function supportsLocalFileSystemAccess(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof (window as unknown as { showDirectoryPicker?: unknown }).showDirectoryPicker ===
      'function'
  );
}

async function computeSha256(bytes: Uint8Array): Promise<string> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const hashBuffer = await crypto.subtle.digest('SHA-256', copy);
  return Array.from(new Uint8Array(hashBuffer))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export function createLocalTransport(runtime: ISyncProviderRuntime) {
  const { constants, engine } = runtime;
  const dbName = resolveScopedId(`${runtime.storagePrefix}LocalSyncDB`, runtime.scopeKey);
  const appliedDeltasPrefix = resolveScopedId(
    `${runtime.storagePrefix}_local_sync_applied_deltas`,
    runtime.scopeKey,
  );
  const probeContent = JSON.stringify({ [runtime.storagePrefix]: 'local-sync-connectivity-probe' });

  function openHandleDb(): Promise<IDBDatabase | null> {
    return new Promise((resolve) => {
      if (typeof indexedDB === 'undefined') return resolve(null);
      try {
        const req = indexedDB.open(dbName, 1);
        req.onupgradeneeded = () => {
          try {
            if (!req.result.objectStoreNames.contains(STORE_NAME)) {
              req.result.createObjectStore(STORE_NAME);
            }
          } catch {}
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  }

  async function persistLocalSyncFolderHandle(
    handle: FileSystemDirectoryHandle,
  ): Promise<void> {
    const db = await openHandleDb();
    if (!db) return;
    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        tx.objectStore(STORE_NAME).put(handle, HANDLE_KEY);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch {
        resolve();
      }
    });
  }

  async function clearPersistedLocalSyncFolderHandle(): Promise<void> {
    const db = await openHandleDb();
    if (!db) return;
    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        tx.objectStore(STORE_NAME).delete(HANDLE_KEY);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch {
        resolve();
      }
    });
  }

  async function restoreLocalSyncFolderHandle(): Promise<ILocalSyncRestoreResult> {
    const db = await openHandleDb();
    if (!db) return { folder: null, permission: 'prompt' };
    const handle = await new Promise<FileSystemDirectoryHandle | null>((resolve) => {
      try {
        const tx = db.transaction(STORE_NAME, 'readonly');
        const req = tx.objectStore(STORE_NAME).get(HANDLE_KEY);
        req.onsuccess = () => resolve((req.result as FileSystemDirectoryHandle) || null);
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
    if (!handle) return { folder: null, permission: 'prompt' };

    let permission: LocalSyncPermissionState = 'prompt';
    try {
      const q = (handle as unknown as { queryPermission?: (opts: { mode: string }) => Promise<LocalSyncPermissionState> }).queryPermission;
      if (typeof q === 'function') {
        permission = await q.call(handle, { mode: 'readwrite' });
      }
    } catch {
      permission = 'prompt';
    }
    return {
      folder: {
        handle,
        folderName: handle.name,
        supportsLiveHandle: true,
      },
      permission,
    };
  }

  async function selectLocalSyncFolder(): Promise<ILocalSyncFolderHandle> {
    const picker = (
      window as unknown as {
        showDirectoryPicker: (opts?: { mode?: string }) => Promise<FileSystemDirectoryHandle>;
      }
    ).showDirectoryPicker;
    const handle = await picker({ mode: 'readwrite' });
    await persistLocalSyncFolderHandle(handle);
    return {
      handle,
      folderName: handle.name,
      supportsLiveHandle: true,
    };
  }

  async function requestLocalSyncPermission(
    folder: ILocalSyncFolderHandle,
  ): Promise<LocalSyncPermissionState> {
    if (!folder.handle) return 'denied';
    try {
      const req = (folder.handle as unknown as { requestPermission?: (opts: { mode: string }) => Promise<LocalSyncPermissionState> }).requestPermission;
      if (typeof req === 'function') {
        return await req.call(folder.handle, { mode: 'readwrite' });
      }
      return 'granted';
    } catch {
      return 'denied';
    }
  }

  async function ensureLocalSyncFolderStructure(
    folder: ILocalSyncFolderHandle,
  ): Promise<void> {
    if (!folder.handle) throw new Error('ERR-LOCAL-NO-HANDLE');
    const dataDir = await folder.handle.getDirectoryHandle(constants.DIR_DATA, {
      create: true,
    });
    await dataDir.getDirectoryHandle(constants.DIR_DELTAS, { create: true });
    await dataDir.getDirectoryHandle(constants.DIR_ARCHIVE, { create: true });
    await dataDir.getDirectoryHandle(constants.DIR_BACKUPS, { create: true });

    const probeHandle = await dataDir.getFileHandle(constants.PROBE_FILENAME, {
      create: true,
    });
    const writable = await probeHandle.createWritable();
    await writable.write(probeContent);
    await writable.close();
  }

  async function readLocalBaseline(
    folder: ILocalSyncFolderHandle,
  ): Promise<IBaselineDescriptor | null> {
    if (!folder.handle) return null;
    try {
      const dataDir = await folder.handle.getDirectoryHandle(constants.DIR_DATA, {
        create: false,
      });
      const fh = await dataDir.getFileHandle(constants.FILE_LOCAL_BASELINE_JSON, {
        create: false,
      });
      const file = await fh.getFile();
      return JSON.parse(await file.text()) as IBaselineDescriptor;
    } catch {
      return null;
    }
  }

  async function writeBaselineDescriptorJson(
    folder: ILocalSyncFolderHandle,
    descriptor: IBaselineDescriptor,
  ): Promise<void> {
    if (!folder.handle) throw new Error('ERR-LOCAL-NO-HANDLE');
    const dataDir = await folder.handle.getDirectoryHandle(constants.DIR_DATA, {
      create: true,
    });
    const fh = await dataDir.getFileHandle(constants.FILE_LOCAL_BASELINE_JSON, {
      create: true,
    });
    const writable = await fh.createWritable();
    await writable.write(JSON.stringify(descriptor, null, 2));
    await writable.close();
  }

  async function writeLocalBaseline(
    folder: ILocalSyncFolderHandle,
  ): Promise<IBaselineDescriptor> {
    if (!folder.handle) throw new Error('ERR-LOCAL-NO-HANDLE');
    await ensureLocalSyncFolderStructure(folder);
    const dataDir = await folder.handle.getDirectoryHandle(constants.DIR_DATA, {
      create: true,
    });
    const bytes = engine.exportDatabaseBuffer('local');
    const dbFh = await dataDir.getFileHandle(constants.FILE_LOCAL_BASELINE_SQLITE, {
      create: true,
    });
    const dbWritable = await dbFh.createWritable();
    await dbWritable.write(bytes as unknown as BufferSource);
    await dbWritable.close();

    const existing = await readLocalBaseline(folder);
    const now = new Date().toISOString();
    const descriptor: IBaselineDescriptor = {
      dataset_id: existing?.dataset_id || crypto.randomUUID(),
      master_db_version: (existing?.master_db_version || 0) + 1,
      last_compacted_at: now,
      content_digest: await engine.computeContentDigest(),
      master_checksum: await computeSha256(bytes),
      updated_at: now,
    };
    await writeBaselineDescriptorJson(folder, descriptor);
    return descriptor;
  }

  async function readLocalBaselineBuffer(
    folder: ILocalSyncFolderHandle,
  ): Promise<Uint8Array | null> {
    if (!folder.handle) return null;
    try {
      const dataDir = await folder.handle.getDirectoryHandle(constants.DIR_DATA, {
        create: false,
      });
      const dbFh = await dataDir.getFileHandle(constants.FILE_LOCAL_BASELINE_SQLITE, {
        create: false,
      });
      const file = await dbFh.getFile();
      return new Uint8Array(await file.arrayBuffer());
    } catch {
      return null;
    }
  }

  async function listLocalDeltaEntries(
    folder: ILocalSyncFolderHandle,
    appliedSet?: Set<string>,
  ): Promise<Array<{ delta: IDeltaLog; trackingTokens: string[] }>> {
    if (!folder.handle) return [];
    const dataDir = await folder.handle.getDirectoryHandle(constants.DIR_DATA, {
      create: false,
    });
    const deltasDir = await dataDir.getDirectoryHandle(constants.DIR_DELTAS, {
      create: false,
    });
    const entries: Array<{ name: string; handle: FileSystemFileHandle }> = [];
    for await (const entry of (
      deltasDir as unknown as { values(): AsyncIterable<FileSystemHandle> }
    ).values()) {
      if (
        entry.kind === 'file' &&
        entry.name.endsWith('.json') &&
        !entry.name.endsWith('.tmp')
      ) {
        entries.push({
          name: entry.name,
          handle: entry as FileSystemFileHandle,
        });
      }
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));

    const results: Array<{ delta: IDeltaLog; trackingTokens: string[] }> = [];
    for (const entry of entries) {
      if (appliedSet && appliedSet.has(entry.name)) continue;
      try {
        const file = await entry.handle.getFile();
        const delta = JSON.parse(await file.text()) as IDeltaLog;
        if (!delta?.id || !delta.table || !delta.action || !delta.data?.id) continue;
        if (appliedSet && appliedSet.has(delta.id)) continue;
        results.push({ delta, trackingTokens: [entry.name, delta.id] });
      } catch (err) {
        console.warn(`[client-sync] Skipping unreadable local delta ${entry.name}:`, err);
      }
    }
    return results;
  }

  async function hydrateFromLocalBaseline(
    folder: ILocalSyncFolderHandle,
  ): Promise<boolean> {
    if (!folder.handle) return false;
    try {
      const dataDir = await folder.handle.getDirectoryHandle(constants.DIR_DATA, {
        create: false,
      });
      const dbFh = await dataDir.getFileHandle(constants.FILE_LOCAL_BASELINE_SQLITE, {
        create: false,
      });
      const file = await dbFh.getFile();
      const buf = new Uint8Array(await file.arrayBuffer());
      await engine.importDatabaseBuffer(buf, runtime.store);
      const baseline = await readLocalBaseline(folder);
      if (baseline?.dataset_id && typeof localStorage !== 'undefined') {
        localStorage.setItem(`${appliedDeltasPrefix}_${baseline.dataset_id}`, '[]');
      }
      runtime.store.notify();
      return true;
    } catch {
      return false;
    }
  }

  async function writeLocalDeltaLog(
    folder: ILocalSyncFolderHandle,
    delta: IDeltaLog,
  ): Promise<void> {
    if (!folder.handle) throw new Error('ERR-LOCAL-NO-HANDLE');
    const dataDir = await folder.handle.getDirectoryHandle(constants.DIR_DATA, {
      create: true,
    });
    const deltasDir = await dataDir.getDirectoryHandle(constants.DIR_DELTAS, {
      create: true,
    });
    const filename = generateDeltaFilename(delta);
    const fh = await deltasDir.getFileHandle(filename, { create: true });
    const writable = await fh.createWritable();
    await writable.write(JSON.stringify(delta));
    await writable.close();
  }

  async function pullAndApplyLocalDeltas(
    folder: ILocalSyncFolderHandle,
    datasetIdOverride?: string,
  ): Promise<{ applied: number; skipped: number; errors: number }> {
    if (!folder.handle) return { applied: 0, skipped: 0, errors: 0 };

    const baseline = datasetIdOverride ? null : await readLocalBaseline(folder);
    const datasetId = datasetIdOverride || baseline?.dataset_id || null;
    const trackingKey = datasetId ? `${appliedDeltasPrefix}_${datasetId}` : null;
    const appliedSet = new Set<string>(
      trackingKey && typeof localStorage !== 'undefined'
        ? (JSON.parse(localStorage.getItem(trackingKey) || '[]') as string[])
        : [],
    );

    const dataDir = await folder.handle.getDirectoryHandle(constants.DIR_DATA, {
      create: false,
    });
    const deltasDir = await dataDir.getDirectoryHandle(constants.DIR_DELTAS, {
      create: false,
    });

    const entries: Array<{ name: string; handle: FileSystemFileHandle }> = [];
    for await (const entry of (
      deltasDir as unknown as { values(): AsyncIterable<FileSystemHandle> }
    ).values()) {
      if (
        entry.kind === 'file' &&
        entry.name.endsWith('.json') &&
        !entry.name.endsWith('.tmp')
      ) {
        entries.push({
          name: entry.name,
          handle: entry as FileSystemFileHandle,
        });
      }
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));

    const myClientId = engine.getClientId();
    const tables = resolveRuntimeTables(runtime.tables);
    let applied = 0;
    let skipped = 0;
    let errors = 0;

    for (const entry of entries) {
      if (appliedSet.has(entry.name)) {
        skipped++;
        continue;
      }
      try {
        const file = await entry.handle.getFile();
        const delta = JSON.parse(await file.text()) as IDeltaLog;
        if (!delta?.id || !delta.table || !delta.action || !delta.data?.id) {
          errors++;
          continue;
        }
        if (delta.client_id === myClientId || runtime.isDeltaResolved?.(delta)) {
          appliedSet.add(entry.name);
          skipped++;
          continue;
        }
        const tableDef = tables.find((t) => t.name === delta.table);
        if (
          !tableDef ||
          !shouldSyncTable(tableDef, runtime.isTableEnabled, {
            channel: 'local',
            mode: 'pull',
          })
        ) {
          appliedSet.add(entry.name);
          skipped++;
          continue;
        }
        if (delta.action === 'UPSERT') {
          tableDef.applyRemoteUpsert(delta.data, engine.executeSql, runtime.store);
          applied++;
        } else if (delta.action === 'DELETE') {
          tableDef.applyRemoteDelete(
            delta.data.id,
            engine.executeSql,
            runtime.store,
            delta.data,
          );
          applied++;
        }
        appliedSet.add(entry.name);
      } catch {
        errors++;
      }
    }

    if (trackingKey && typeof localStorage !== 'undefined') {
      localStorage.setItem(trackingKey, JSON.stringify(Array.from(appliedSet)));
    }
    if (applied > 0) {
      runtime.store.notify();
    }
    return { applied, skipped, errors };
  }

  function isLocalCompactionRequired(
    baseline: IBaselineDescriptor | null,
    activeDeltaCount: number,
  ): boolean {
    const maxCount =
      runtime.compactionConfig?.maxDeltaFileCount ?? COMPACTION_CONFIG.MAX_DELTA_FILE_COUNT;
    const maxDays =
      runtime.compactionConfig?.maxDaysInterval ?? COMPACTION_CONFIG.MAX_DAYS_INTERVAL;
    if (activeDeltaCount >= maxCount) return true;
    if (!baseline?.last_compacted_at) return false;
    const elapsedDays =
      (Date.now() - new Date(baseline.last_compacted_at).getTime()) /
      (24 * 60 * 60 * 1000);
    return activeDeltaCount > 0 && elapsedDays >= maxDays;
  }

  async function compactLocalDeltas(
    folder: ILocalSyncFolderHandle,
  ): Promise<ICompactionResult> {
    if (!folder.handle) return { deletedCount: 0 };
    const baseline = await readLocalBaseline(folder);
    const myClientId = engine.getClientId();
    if (
      baseline?.is_compacting &&
      baseline.compacting_client_id &&
      baseline.compacting_client_id !== myClientId &&
      baseline.lease_expires_at &&
      new Date(baseline.lease_expires_at).getTime() > Date.now()
    ) {
      return { deletedCount: 0, yielded: true };
    }

    await writeLocalBaseline(folder);
    const dataDir = await folder.handle.getDirectoryHandle(constants.DIR_DATA, {
      create: false,
    });
    const deltasDir = await dataDir.getDirectoryHandle(constants.DIR_DELTAS, {
      create: false,
    });
    const archiveDir = await dataDir.getDirectoryHandle(constants.DIR_ARCHIVE, {
      create: true,
    });

    const graceMs = runtime.compactionConfig?.archiveGracePeriodMs ?? 60_000;
    let archivedCount = 0;
    for await (const entry of (
      deltasDir as unknown as { values(): AsyncIterable<FileSystemHandle> }
    ).values()) {
      if (entry.kind !== 'file' || !entry.name.endsWith('.json')) continue;
      const ts = parseDeltaTimestampFromFilename(entry.name);
      if (ts !== null && ts > 0 && Date.now() - ts < graceMs) continue;
      const srcFile = await (entry as FileSystemFileHandle).getFile();
      const destHandle = await archiveDir.getFileHandle(entry.name, { create: true });
      const writable = await destHandle.createWritable();
      await writable.write(await srcFile.text());
      await writable.close();
      await deltasDir.removeEntry(entry.name);
      archivedCount++;
    }
    return { deletedCount: archivedCount };
  }

  return {
    supportsLocalFileSystemAccess,
    persistLocalSyncFolderHandle,
    clearPersistedLocalSyncFolderHandle,
    restoreLocalSyncFolderHandle,
    selectLocalSyncFolder,
    requestLocalSyncPermission,
    ensureLocalSyncFolderStructure,
    readLocalBaseline,
    readLocalBaselineBuffer,
    writeBaselineDescriptorJson,
    writeLocalBaseline,
    hydrateFromLocalBaseline,
    listLocalDeltaEntries,
    writeLocalDeltaLog,
    pullAndApplyLocalDeltas,
    isLocalCompactionRequired,
    compactLocalDeltas,
  };
}
