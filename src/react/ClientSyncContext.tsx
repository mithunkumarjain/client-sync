import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { ClientDbEngine } from '../db/clientDbEngine.js';
import {
  createDivergenceGuard,
  createGDriveTransport,
  createLocalTransport,
  createSyncConstants,
  createSyncDiagnostics,
  createVaultStore,
  getDynamicPollIntervalMs,
  hydrateDriveSyncOnBoot,
  requestGISSilentToken,
  requestGISToken,
  supportsLocalFileSystemAccess,
  VAULT_CONFIG,
  type IDeltaLog,
  type ILocalSyncFolderHandle,
  type IRecordConflict,
  type ISafeSyncSnapshotMetadata,
  type ISyncProviderRuntime,
  type ITokenSession,
  type IVaultEntry,
  type UnifiedSyncStatus,
} from '../providers/index.js';
import type {
  IsTableEnabledPredicate,
  ISyncStore,
  SyncedTableDefinition,
} from '../types/index.js';

export interface IClientSyncConflictPayload {
  provider: 'local' | 'drive';
  conflicts: IRecordConflict[];
  autoMergedCount: number;
  autoMergeableDeltas?: IDeltaLog[];
  safeRemoteDeltas: IDeltaLog[];
  localOnlyDeltas: IDeltaLog[];
  conflictedRemoteDeltas?: IDeltaLog[];
}

export interface IManualBackupResult {
  status: 'created' | 'already_exists';
  filename: string;
  matchedSnapshot?: ISafeSyncSnapshotMetadata;
}

export interface ClientSyncProviderProps {
  appName: string;
  storagePrefix: string;
  scopeKey?: string;
  vaultDbName?: string;
  engine: ClientDbEngine;
  tables: SyncedTableDefinition[] | (() => SyncedTableDefinition[]);
  store: ISyncStore;
  isTableEnabled?: IsTableEnabledPredicate;
  googleClientId?: string;
  localPollIntervalMs?: number;
  drivePollIntervalMs?: number;
  debouncePushMs?: number;
  getSnapshotMetrics?: () => { entityCounts?: Record<string, number> };
  onConflictsDetected?: (payload: IClientSyncConflictPayload) => void;
  onAfterSync?: (ctx: {
    provider: 'local' | 'drive';
    folder?: ILocalSyncFolderHandle;
    accessToken?: string;
    dataFolderId?: string;
  }) => Promise<void> | void;
  autoCompact?: boolean;
  compactionConfig?: {
    maxDeltaFileCount?: number;
    maxDaysInterval?: number;
    archiveGracePeriodMs?: number;
  };
  children: React.ReactNode;
}

export interface IClientSyncContextValue {
  appName: string;
  storagePrefix: string;
  isOnline: boolean;
  localEnabled: boolean;
  driveEnabled: boolean;
  localStatus: UnifiedSyncStatus;
  localFolderName: string | null;
  localPendingCount: number;
  lastLocalSyncAt: string | null;
  driveStatus: UnifiedSyncStatus;
  driveEmail: string | null;
  drivePendingCount: number;
  lastDriveSyncAt: string | null;
  totalPendingCount: number;
  overallStatus:
    | 'all-synced'
    | 'partial-synced'
    | 'needs-permission'
    | 'offline'
    | 'error'
    | 'off';
  lastError: string | null;
  supportsLocalFs: boolean;
  snapshots: ISafeSyncSnapshotMetadata[];
  snapshotsLoading: boolean;
  isBackingUp: boolean;
  localLastSnapshotDate: string | null;
  driveLastSnapshotDate: string | null;
  conflictPayload: IClientSyncConflictPayload | null;
  isResolvingConflicts: boolean;
  connectLocal: () => Promise<void>;
  changeLocalFolder: () => Promise<void>;
  grantLocalPermission: () => Promise<void>;
  disconnectLocal: () => Promise<void>;
  syncLocalNow: () => Promise<void>;
  setLocalSyncEnabled: (enabled: boolean) => Promise<void>;
  connectDrive: () => Promise<void>;
  disconnectDrive: () => void;
  syncDriveNow: () => Promise<void>;
  setDriveSyncEnabled: (enabled: boolean) => Promise<void>;
  syncAllNow: () => Promise<void>;
  loadSnapshots: () => Promise<ISafeSyncSnapshotMetadata[]>;
  createManualBackup: () => Promise<IManualBackupResult>;
  captureDailyMilestoneIfMissing: () => Promise<boolean>;
  restoreBackup: (filename: string) => Promise<{ restored: boolean; undoFilename: string | null }>;
  deleteBackup: (filename: string) => Promise<boolean>;
  readSnapshotBuffer: (filename: string) => Promise<Uint8Array | null>;
  exportActiveDatabaseBuffer: () => Uint8Array;
  downloadRawDatabase: () => void;
  resolveConflicts: (decisions: Record<string, 'LOCAL' | 'REMOTE'>) => Promise<void>;
  dismissConflicts: () => void;
  getDiagnosticSummary: () => string;
}

const ClientSyncContext = createContext<IClientSyncContextValue | null>(null);

const DEFAULT_LOCAL_POLL_MS = 10_000;
const DEFAULT_DEBOUNCE_PUSH_MS = 800;

function todayDateStr(): string {
  return new Date().toISOString().split('T')[0];
}

function toSnapshotMetadata(
  entry: IVaultEntry & { transactionCount?: number; categoryCount?: number },
): ISafeSyncSnapshotMetadata {
  let entityCounts = entry.entityCounts;
  if (!entityCounts || Object.keys(entityCounts).length === 0) {
    const legacy: Record<string, number> = {};
    if (typeof entry.transactionCount === 'number') legacy.transactions = entry.transactionCount;
    if (typeof entry.categoryCount === 'number') legacy.categories = entry.categoryCount;
    if (Object.keys(legacy).length > 0) entityCounts = legacy;
  }
  return {
    filename: entry.filename,
    type: entry.type,
    dateStr: entry.dateStr,
    timestampMs: entry.timestampMs,
    entityCounts,
    fileSizeBytes: entry.fileSizeBytes,
    contentDigest: entry.contentDigest,
  };
}

function mergeSnapshotMetadata(
  sources: ISafeSyncSnapshotMetadata[][],
): ISafeSyncSnapshotMetadata[] {
  const byName = new Map<string, ISafeSyncSnapshotMetadata>();
  for (const list of sources) {
    for (const item of list) {
      if (!item?.filename) continue;
      const existing = byName.get(item.filename);
      if (!existing) {
        byName.set(item.filename, item);
        continue;
      }
      const existingCounts = existing.entityCounts && Object.keys(existing.entityCounts).length > 0;
      const nextCounts = item.entityCounts && Object.keys(item.entityCounts).length > 0;
      byName.set(item.filename, {
        ...existing,
        ...item,
        entityCounts: nextCounts ? item.entityCounts : existingCounts ? existing.entityCounts : undefined,
      });
    }
  }
  return Array.from(byName.values()).sort((a, b) => b.timestampMs - a.timestampMs);
}

async function readLocalVaultManifestSnapshots(
  folder: ILocalSyncFolderHandle | null,
  dirData: string,
  dirBackups: string,
  manifestName: string,
): Promise<ISafeSyncSnapshotMetadata[]> {
  if (!folder?.handle) return [];
  try {
    const dataDir = await folder.handle.getDirectoryHandle(dirData, { create: false });
    const backupsDir = await dataDir.getDirectoryHandle(dirBackups, { create: false });
    try {
      const fh = await backupsDir.getFileHandle(manifestName, { create: false });
      const file = await fh.getFile();
      const parsed = JSON.parse(await file.text()) as { snapshots?: unknown[] };
      if (Array.isArray(parsed?.snapshots)) {
        return parsed.snapshots.map((s) => toSnapshotMetadata(s as IVaultEntry));
      }
    } catch {}
    const discovered: ISafeSyncSnapshotMetadata[] = [];
    for await (const entry of (backupsDir as unknown as { values(): AsyncIterable<FileSystemHandle> }).values()) {
      if (entry.kind === 'file' && entry.name.endsWith('.sqlite') && !entry.name.endsWith('.tmp')) {
        const file = await (entry as FileSystemFileHandle).getFile();
        const type: ISafeSyncSnapshotMetadata['type'] = entry.name.startsWith('manual_')
          ? 'manual'
          : entry.name.startsWith('pre_restore_')
            ? 'pre_restore'
            : entry.name.startsWith('pre_sync')
              ? 'pre_sync'
              : 'daily_milestone';
        const dateMatch = entry.name.match(/(\d{4}-\d{2}-\d{2})/);
        discovered.push({
          filename: entry.name,
          type,
          dateStr: dateMatch ? dateMatch[1] : new Date(file.lastModified).toISOString().split('T')[0],
          timestampMs: file.lastModified,
          fileSizeBytes: file.size,
          contentDigest: '',
        });
      }
    }
    return discovered;
  } catch {
    return [];
  }
}

async function readLocalBackupBuffer(
  folder: ILocalSyncFolderHandle | null,
  dirData: string,
  dirBackups: string,
  filename: string,
): Promise<Uint8Array | null> {
  if (!folder?.handle) return null;
  try {
    const dataDir = await folder.handle.getDirectoryHandle(dirData, { create: false });
    const backupsDir = await dataDir.getDirectoryHandle(dirBackups, { create: false });
    const fh = await backupsDir.getFileHandle(filename, { create: false });
    const file = await fh.getFile();
    return new Uint8Array(await file.arrayBuffer());
  } catch {
    return null;
  }
}

async function readDriveVaultManifestSnapshots(
  accessToken: string | undefined,
  backupsFolderId: string | undefined,
  manifestName: string,
): Promise<ISafeSyncSnapshotMetadata[]> {
  if (!accessToken || !backupsFolderId || typeof fetch === 'undefined') return [];
  try {
    const q = encodeURIComponent(`name = '${manifestName}' and '${backupsFolderId}' in parents and trashed = false`);
    const listRes = await fetch(
      `https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id,name)&spaces=drive`,
      { headers: { Authorization: `Bearer ${accessToken}` } },
    );
    if (!listRes.ok) return [];
    const data = (await listRes.json()) as { files?: { id: string }[] };
    const fileId = data.files?.[0]?.id;
    if (!fileId) return [];
    const fileRes = await fetch(
      `https://www.googleapis.com/drive/v3/files/${fileId}?alt=media`,
      { headers: { Authorization: `Bearer ${accessToken}` } },
    );
    if (!fileRes.ok) return [];
    const parsed = (await fileRes.json()) as { snapshots?: unknown[] };
    return Array.isArray(parsed?.snapshots)
      ? parsed.snapshots.map((s) => toSnapshotMetadata(s as IVaultEntry))
      : [];
  } catch {
    return [];
  }
}

async function readDriveBackupBuffer(
  accessToken: string | undefined,
  backupsFolderId: string | undefined,
  filename: string,
): Promise<Uint8Array | null> {
  if (!accessToken || !backupsFolderId || typeof fetch === 'undefined') return null;
  try {
    const q = encodeURIComponent(`name = '${filename}' and '${backupsFolderId}' in parents and trashed = false`);
    const listRes = await fetch(
      `https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id)&spaces=drive`,
      { headers: { Authorization: `Bearer ${accessToken}` } },
    );
    if (!listRes.ok) return null;
    const data = (await listRes.json()) as { files?: { id: string }[] };
    const fileId = data.files?.[0]?.id;
    if (!fileId) return null;
    const fileRes = await fetch(
      `https://www.googleapis.com/drive/v3/files/${fileId}?alt=media`,
      { headers: { Authorization: `Bearer ${accessToken}` } },
    );
    if (!fileRes.ok) return null;
    return new Uint8Array(await fileRes.arrayBuffer());
  } catch {
    return null;
  }
}

export function ClientSyncProvider({
  appName,
  storagePrefix,
  scopeKey,
  vaultDbName,
  engine,
  tables,
  store,
  isTableEnabled,
  googleClientId = '',
  localPollIntervalMs = DEFAULT_LOCAL_POLL_MS,
  drivePollIntervalMs,
  debouncePushMs = DEFAULT_DEBOUNCE_PUSH_MS,
  getSnapshotMetrics,
  onConflictsDetected,
  onAfterSync,
  autoCompact = true,
  compactionConfig,
  children,
}: ClientSyncProviderProps) {
  const localEnabledKey = `${storagePrefix}_local_sync_enabled`;
  const driveEnabledKey = `${storagePrefix}_drive_sync_enabled`;
  const localLastSyncKey = `${storagePrefix}_local_last_sync_at`;
  const driveLastSyncKey = `${storagePrefix}_drive_last_sync_at`;

  const [isOnline, setIsOnline] = useState(
    typeof navigator !== 'undefined' ? navigator.onLine : true,
  );
  const [localEnabled, setLocalEnabledState] = useState<boolean>(() => {
    if (typeof localStorage === 'undefined') return false;
    return localStorage.getItem(localEnabledKey) === 'true';
  });
  const [driveEnabled, setDriveEnabledState] = useState<boolean>(() => {
    if (typeof localStorage === 'undefined') return false;
    return localStorage.getItem(driveEnabledKey) === 'true';
  });
  const [localStatus, setLocalStatus] = useState<UnifiedSyncStatus>('OFF');
  const [localFolder, setLocalFolder] = useState<ILocalSyncFolderHandle | null>(null);
  const [lastLocalSyncAt, setLastLocalSyncAt] = useState<string | null>(() =>
    typeof localStorage !== 'undefined' ? localStorage.getItem(localLastSyncKey) : null,
  );
  const [driveStatus, setDriveStatus] = useState<UnifiedSyncStatus>('OFF');
  const [driveSession, setDriveSession] = useState<ITokenSession | null>(null);
  const [lastDriveSyncAt, setLastDriveSyncAt] = useState<string | null>(() =>
    typeof localStorage !== 'undefined' ? localStorage.getItem(driveLastSyncKey) : null,
  );
  const [lastError, setLastError] = useState<string | null>(null);
  const [localPendingCount, setLocalPendingCount] = useState(0);
  const [drivePendingCount, setDrivePendingCount] = useState(0);

  const [snapshots, setSnapshots] = useState<ISafeSyncSnapshotMetadata[]>([]);
  const [snapshotsLoading, setSnapshotsLoading] = useState(false);
  const [isBackingUp, setIsBackingUp] = useState(false);
  const [localLastSnapshotDate, setLocalLastSnapshotDate] = useState<string | null>(null);
  const [driveLastSnapshotDate, setDriveLastSnapshotDate] = useState<string | null>(null);

  const [conflictPayload, setConflictPayload] = useState<IClientSyncConflictPayload | null>(null);
  const conflictPayloadRef = useRef<IClientSyncConflictPayload | null>(null);
  conflictPayloadRef.current = conflictPayload;
  const [isResolvingConflicts, setIsResolvingConflicts] = useState(false);

  const renewalAttemptedRef = useRef(false);
  const hasBootedRef = useRef(false);
  const lastFocusSyncMsRef = useRef(0);
  const localSyncingRef = useRef(false);
  const driveSyncingRef = useRef(false);
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const tablesRef = useRef(tables);
  tablesRef.current = tables;
  const isTableEnabledRef = useRef(isTableEnabled);
  isTableEnabledRef.current = isTableEnabled;
  const getSnapshotMetricsRef = useRef(getSnapshotMetrics);
  getSnapshotMetricsRef.current = getSnapshotMetrics;
  const onConflictsDetectedRef = useRef(onConflictsDetected);
  onConflictsDetectedRef.current = onConflictsDetected;
  const onAfterSyncRef = useRef(onAfterSync);
  onAfterSyncRef.current = onAfterSync;
  const driveFoldersRef = useRef<{
    dataFolderId: string;
    deltasFolderId: string;
    archiveFolderId: string;
    backupsFolderId: string;
  } | null>(null);

  const constants = useMemo(
    () => createSyncConstants(appName, storagePrefix),
    [appName, storagePrefix],
  );
  const vaultStore = useMemo(
    () => createVaultStore(storagePrefix, scopeKey, vaultDbName),
    [storagePrefix, scopeKey, vaultDbName],
  );
  const diagnostics = useMemo(
    () => createSyncDiagnostics(appName, storagePrefix, scopeKey),
    [appName, storagePrefix, scopeKey],
  );

  const runtime = useMemo<ISyncProviderRuntime>(
    () => ({
      appName,
      storagePrefix,
      scopeKey,
      constants,
      engine,
      tables: () =>
        typeof tablesRef.current === 'function'
          ? tablesRef.current()
          : tablesRef.current,
      isTableEnabled: (name, ctx) =>
        isTableEnabledRef.current ? isTableEnabledRef.current(name, ctx) : true,
      store,
      vaultStore,
      diagnostics,
      compactionConfig,
    }),
    [appName, storagePrefix, scopeKey, constants, engine, store, vaultStore, diagnostics, compactionConfig],
  );

  const localTransport = useMemo(() => createLocalTransport(runtime), [runtime]);
  const gdriveTransport = useMemo(() => createGDriveTransport(runtime), [runtime]);
  const divergenceGuard = useMemo(() => createDivergenceGuard(runtime), [runtime]);

  const refreshCounts = useCallback(() => {
    setLocalPendingCount(engine.getPendingDeltas('local').length);
    setDrivePendingCount(engine.getPendingDeltas('drive').length);
  }, [engine]);

  const loadSnapshots = useCallback(async (): Promise<ISafeSyncSnapshotMetadata[]> => {
    setSnapshotsLoading(true);
    try {
      const [idbEntries, localEntries, driveEntries] = await Promise.all([
        vaultStore.listSnapshotsMetadata(),
        readLocalVaultManifestSnapshots(
          localFolder,
          constants.DIR_DATA,
          constants.DIR_BACKUPS,
          constants.FILE_VAULT_MANIFEST_JSON,
        ),
        readDriveVaultManifestSnapshots(
          driveSession?.accessToken,
          driveFoldersRef.current?.backupsFolderId,
          constants.FILE_VAULT_MANIFEST_JSON,
        ),
      ]);
      const sorted = mergeSnapshotMetadata([
        idbEntries.map(toSnapshotMetadata),
        localEntries,
        driveEntries,
      ]);
      setSnapshots(sorted);
      const latestDate = sorted.find((s) => s.type !== 'pre_sync')?.dateStr ?? sorted[0]?.dateStr ?? null;
      if (localFolder?.handle) {
        const localLatest =
          localEntries.find((s) => s.type !== 'pre_sync')?.dateStr ??
          localEntries[0]?.dateStr ??
          latestDate;
        setLocalLastSnapshotDate(localLatest);
      }
      if (driveSession) {
        const driveLatest =
          driveEntries.find((s) => s.type !== 'pre_sync')?.dateStr ??
          driveEntries[0]?.dateStr ??
          latestDate;
        setDriveLastSnapshotDate(driveLatest);
      }
      return sorted;
    } finally {
      setSnapshotsLoading(false);
    }
  }, [constants, driveSession, localFolder, vaultStore]);

  const createSnapshotEntry = useCallback(
    async (type: IVaultEntry['type'], filename: string): Promise<IVaultEntry> => {
      const buffer = engine.exportDatabaseBuffer();
      const contentDigest = await engine.computeContentDigest();
      const metrics = getSnapshotMetricsRef.current ? getSnapshotMetricsRef.current() : {};
      return {
        filename,
        type,
        dateStr: todayDateStr(),
        timestampMs: Date.now(),
        buffer,
        fileSizeBytes: buffer.byteLength,
        contentDigest,
        entityCounts: metrics.entityCounts,
      };
    },
    [engine],
  );

  const capturePreSyncSnapshot = useCallback(async () => {
    if (!engine.isDbReady()) return;
    setIsBackingUp(true);
    try {
      const entry = await createSnapshotEntry('pre_sync', VAULT_CONFIG.PRE_SYNC_SNAPSHOT_NAME);
      await vaultStore.saveSnapshot(entry);
    } finally {
      setIsBackingUp(false);
    }
  }, [createSnapshotEntry, engine, vaultStore]);

  const captureDailyMilestoneIfMissing = useCallback(async (): Promise<boolean> => {
    if (!engine.isDbReady()) return false;
    const today = todayDateStr();
    const existing = await vaultStore.listSnapshotsMetadata();
    if (existing.some((s) => s.type === 'daily_milestone' && s.dateStr === today)) {
      return false;
    }
    setIsBackingUp(true);
    try {
      const filename = `${VAULT_CONFIG.DAILY_SNAPSHOT_PREFIX}${today}.sqlite`;
      const entry = await createSnapshotEntry('daily_milestone', filename);
      await vaultStore.saveSnapshot(entry);
      await loadSnapshots();
      return true;
    } finally {
      setIsBackingUp(false);
    }
  }, [createSnapshotEntry, engine, loadSnapshots, vaultStore]);

  const createManualBackup = useCallback(async (): Promise<IManualBackupResult> => {
    const contentDigest = await engine.computeContentDigest();
    const existing = await vaultStore.listSnapshotsMetadata();
    const match = existing.find((s) => s.contentDigest === contentDigest);
    if (match) {
      return {
        status: 'already_exists',
        filename: match.filename,
        matchedSnapshot: toSnapshotMetadata(match),
      };
    }
    setIsBackingUp(true);
    try {
      const filename = `${VAULT_CONFIG.MANUAL_SNAPSHOT_PREFIX}${Date.now()}.sqlite`;
      const entry = await createSnapshotEntry('manual', filename);
      await vaultStore.saveSnapshot(entry);
      await loadSnapshots();
      return { status: 'created', filename };
    } finally {
      setIsBackingUp(false);
    }
  }, [createSnapshotEntry, engine, loadSnapshots, vaultStore]);

  const readSnapshotBuffer = useCallback(
    async (filename: string): Promise<Uint8Array | null> => {
      const fromIdb = await vaultStore.readSnapshot(filename);
      if (fromIdb) return fromIdb;
      const fromLocal = await readLocalBackupBuffer(
        localFolder,
        constants.DIR_DATA,
        constants.DIR_BACKUPS,
        filename,
      );
      if (fromLocal) return fromLocal;
      return readDriveBackupBuffer(
        driveSession?.accessToken,
        driveFoldersRef.current?.backupsFolderId,
        filename,
      );
    },
    [constants, driveSession, localFolder, vaultStore],
  );

  const restoreBackup = useCallback(
    async (filename: string): Promise<{ restored: boolean; undoFilename: string | null }> => {
      const targetBuffer = await readSnapshotBuffer(filename);
      if (!targetBuffer) {
        return { restored: false, undoFilename: null };
      }
      setIsBackingUp(true);
      let undoFilename: string | null = null;
      try {
        undoFilename = `${VAULT_CONFIG.PRE_RESTORE_SNAPSHOT_PREFIX}${Date.now()}.sqlite`;
        const preRestoreEntry = await createSnapshotEntry('pre_restore', undoFilename);
        await vaultStore.saveSnapshot(preRestoreEntry);
        await engine.importDatabaseBuffer(targetBuffer, store);
        store.notify();
        await loadSnapshots();
        return { restored: true, undoFilename };
      } finally {
        setIsBackingUp(false);
      }
    },
    [createSnapshotEntry, engine, loadSnapshots, readSnapshotBuffer, store, vaultStore],
  );

  const deleteBackup = useCallback(
    async (filename: string): Promise<boolean> => {
      await vaultStore.deleteSnapshot(filename);
      await loadSnapshots();
      return true;
    },
    [loadSnapshots, vaultStore],
  );

  const exportActiveDatabaseBuffer = useCallback(
    () => engine.exportDatabaseBuffer(),
    [engine],
  );

  const downloadRawDatabase = useCallback(() => {
    if (typeof document === 'undefined') return;
    const buffer = engine.exportDatabaseBuffer();
    const blob = new Blob([buffer as unknown as BlobPart], { type: 'application/x-sqlite3' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = engine.getStorageKeys().databaseFilename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  }, [engine]);

  const syncLocalFolder = useCallback(
    async (folder: ILocalSyncFolderHandle) => {
      if (localSyncingRef.current) return;
      localSyncingRef.current = true;
      setLocalStatus('SYNCING');
      try {
        await localTransport.ensureLocalSyncFolderStructure(folder);
        const pending = engine.getPendingDeltas('local');
        for (const delta of pending) {
          await localTransport.writeLocalDeltaLog(folder, delta);
          engine.removePendingDelta('local', delta.id);
        }

        const baseline = await localTransport.readLocalBaseline(folder);
        if (!baseline) {
          const created = await localTransport.writeLocalBaseline(folder);
          if (created?.dataset_id && typeof localStorage !== 'undefined') {
            localStorage.setItem(`${storagePrefix}_hydrated_baseline_${created.dataset_id}`, '1');
          }
        } else {
          const resolvedTables =
            typeof tablesRef.current === 'function'
              ? tablesRef.current()
              : tablesRef.current;
          let domainRowCount = 0;
          for (const t of resolvedTables) {
            if (t.name === 'settings') continue;
            try {
              const rows = engine.queryRows<{ c: number }>(`SELECT COUNT(*) as c FROM ${t.name}`);
              domainRowCount += Number(rows[0]?.c || 0);
            } catch {}
          }
          const hydratedKey = baseline.dataset_id
            ? `${storagePrefix}_hydrated_baseline_${baseline.dataset_id}`
            : null;
          const alreadyHydrated =
            hydratedKey && typeof localStorage !== 'undefined'
              ? localStorage.getItem(hydratedKey) === '1'
              : false;
          if (domainRowCount === 0 && !alreadyHydrated) {
            const settingsTable = resolvedTables.find((t) => t.name === 'settings');
            let preservedSettings: any[] = [];
            if (settingsTable) {
              try {
                preservedSettings = settingsTable.exportRows(engine.queryRows);
              } catch {}
            }
            await capturePreSyncSnapshot();
            await localTransport.hydrateFromLocalBaseline(folder);
            if (settingsTable && preservedSettings.length > 0) {
              try {
                const hydratedSettings = settingsTable.exportRows(engine.queryRows);
                if (hydratedSettings.length === 0) {
                  settingsTable.importRows(preservedSettings, engine.executeSql, store);
                  store.notify();
                }
              } catch {}
            }
            if (hydratedKey && typeof localStorage !== 'undefined') {
              localStorage.setItem(hydratedKey, '1');
            }
          }
          await localTransport.pullAndApplyLocalDeltas(folder, baseline.dataset_id);
          if (autoCompact) {
            try {
              const dataDir = await folder.handle?.getDirectoryHandle(constants.DIR_DATA, { create: false });
              const deltasDir = await dataDir?.getDirectoryHandle(constants.DIR_DELTAS, { create: false });
              let deltaCount = 0;
              if (deltasDir) {
                for await (const entry of (deltasDir as unknown as { values(): AsyncIterable<FileSystemHandle> }).values()) {
                  if (entry.kind === 'file' && entry.name.endsWith('.json') && !entry.name.endsWith('.tmp')) {
                    deltaCount++;
                  }
                }
              }
              if (localTransport.isLocalCompactionRequired(baseline, deltaCount)) {
                await localTransport.compactLocalDeltas(folder);
              }
            } catch {}
          }
        }

        if (onAfterSyncRef.current) {
          await onAfterSyncRef.current({ provider: 'local', folder });
        }
        void captureDailyMilestoneIfMissing();
        const nowIso = new Date().toISOString();
        setLastLocalSyncAt(nowIso);
        if (typeof localStorage !== 'undefined') {
          localStorage.setItem(localLastSyncKey, nowIso);
        }
        diagnostics.recordSyncAttempt('MANUAL_SYNC', 'SUCCESS', 'Local synced', 'local');
        setLocalStatus('SYNCED');
        setLastError(null);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (msg.includes('NotAllowedError')) {
          setLocalStatus('NEEDS_PERMISSION');
        } else {
          setLocalStatus('ERROR');
          setLastError(msg);
        }
        diagnostics.recordSyncAttempt('MANUAL_SYNC', 'ERROR', msg, 'local');
      } finally {
        localSyncingRef.current = false;
        refreshCounts();
      }
    },
    [
      autoCompact,
      captureDailyMilestoneIfMissing,
      capturePreSyncSnapshot,
      constants,
      diagnostics,
      engine,
      localLastSyncKey,
      localTransport,
      refreshCounts,
    ],
  );

  const syncDriveSession = useCallback(
    async (session: ITokenSession) => {
      if (!isOnline) {
        setDriveStatus('OFFLINE');
        return;
      }
      if (driveSyncingRef.current || conflictPayloadRef.current) return;
      driveSyncingRef.current = true;
      setDriveStatus('SYNCING');
      try {
        const folders =
          driveFoldersRef.current ??
          (await gdriveTransport.ensureDeltaAppFolders(session.accessToken));
        driveFoldersRef.current = folders;

        const appliedKey = `${storagePrefix}_gdrive_applied_deltas`;
        const appliedSet = divergenceGuard.getAppliedDeltaSet(appliedKey);
        const remoteDeltas = await gdriveTransport.fetchRemoteDeltas(
          folders.deltasFolderId,
          session.accessToken,
          appliedSet,
        );
        const myClientId = engine.getClientId();
        const unappliedForeign = remoteDeltas.filter((d) => d.client_id !== myClientId);
        const pending = engine.getPendingDeltas('drive');

        if (unappliedForeign.length > 0 && pending.length > 0) {
          const detection = divergenceGuard.detectDeltaConflicts(pending, unappliedForeign);
          if (detection.conflicts.length > 0) {
            const payload: IClientSyncConflictPayload = {
              provider: 'drive',
              conflicts: detection.conflicts,
              autoMergedCount: detection.autoMergeableDeltas.length,
              autoMergeableDeltas: detection.autoMergeableDeltas,
              safeRemoteDeltas: detection.safeRemoteDeltas,
              localOnlyDeltas: detection.localOnlyDeltas,
              conflictedRemoteDeltas: detection.conflictedRemoteDeltas,
            };
            setConflictPayload(payload);
            onConflictsDetectedRef.current?.(payload);
            setDriveStatus('SYNCED');
            return;
          }
        }

        for (const delta of pending) {
          const fileId = await gdriveTransport.uploadDeltaLog(
            folders.deltasFolderId,
            delta,
            session.accessToken,
          );
          appliedSet.add(fileId);
          engine.removePendingDelta('drive', delta.id);
        }

        if (unappliedForeign.length > 0) {
          divergenceGuard.applyDeltaList(unappliedForeign, 'drive');
          for (const d of unappliedForeign) {
            if (d._driveFileId) appliedSet.add(d._driveFileId);
            if (d._driveFileName) appliedSet.add(d._driveFileName);
            appliedSet.add(d.id);
          }
        }
        divergenceGuard.saveAppliedDeltaSet(appliedKey, appliedSet);

        if (autoCompact && remoteDeltas.length > 0) {
          try {
            const manifest = await gdriveTransport.readManifest(
              folders.dataFolderId,
              session.accessToken,
            );
            if (gdriveTransport.isCompactionRequired(manifest, remoteDeltas.length)) {
              await gdriveTransport.compactRemoteDeltas(
                folders.dataFolderId,
                folders.deltasFolderId,
                folders.archiveFolderId,
                session.accessToken,
              );
            }
          } catch {}
        }

        if (onAfterSyncRef.current) {
          await onAfterSyncRef.current({
            provider: 'drive',
            accessToken: session.accessToken,
            dataFolderId: folders.dataFolderId,
          });
        }
        void captureDailyMilestoneIfMissing();
        const nowIso = new Date().toISOString();
        setLastDriveSyncAt(nowIso);
        if (typeof localStorage !== 'undefined') {
          localStorage.setItem(driveLastSyncKey, nowIso);
        }
        diagnostics.recordSyncAttempt('MANUAL_SYNC', 'SUCCESS', 'Drive synced', 'drive');
        setDriveStatus('SYNCED');
        setLastError(null);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setDriveStatus('ERROR');
        setLastError(msg);
        diagnostics.recordSyncAttempt('MANUAL_SYNC', 'ERROR', msg, 'drive');
      } finally {
        driveSyncingRef.current = false;
        refreshCounts();
      }
    },
    [
      autoCompact,
      captureDailyMilestoneIfMissing,
      diagnostics,
      divergenceGuard,
      driveLastSyncKey,
      engine,
      gdriveTransport,
      isOnline,
      refreshCounts,
      storagePrefix,
    ],
  );

  const resolveConflicts = useCallback(
    async (decisions: Record<string, 'LOCAL' | 'REMOTE'>) => {
      if (!conflictPayload) return;
      setIsResolvingConflicts(true);
      try {
        await capturePreSyncSnapshot();
        const remoteWins: IDeltaLog[] = [];
        const remoteWinnerKeys = new Set<string>();
        for (const c of conflictPayload.conflicts) {
          if (decisions[c.recordId] === 'REMOTE') {
            remoteWinnerKeys.add(`${c.table}:${c.recordId}`);
            if (c.remoteAction !== 'DELETE') {
              try {
                engine.executeSql(
                  'DELETE FROM deleted_records WHERE entity_type = ? AND entity_id = ?',
                  [c.table, c.recordId],
                );
              } catch {}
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
        }
        divergenceGuard.applyDeltaList(
          [
            ...conflictPayload.safeRemoteDeltas,
            ...(conflictPayload.autoMergeableDeltas ?? []),
            ...remoteWins,
          ],
          conflictPayload.provider,
        );

        if (conflictPayload.provider === 'drive') {
          const appliedKey = `${storagePrefix}_gdrive_applied_deltas`;
          const appliedSet = divergenceGuard.getAppliedDeltaSet(appliedKey);
          const allRemoteDeltas = [
            ...conflictPayload.safeRemoteDeltas,
            ...(conflictPayload.autoMergeableDeltas ?? []),
            ...(conflictPayload.conflictedRemoteDeltas ?? []),
          ];
          for (const d of allRemoteDeltas) {
            const driveDelta = d as IDeltaLog & { _driveFileId?: string; _driveFileName?: string };
            if (driveDelta._driveFileId) appliedSet.add(driveDelta._driveFileId);
            if (driveDelta._driveFileName) appliedSet.add(driveDelta._driveFileName);
            appliedSet.add(d.id);
          }
          divergenceGuard.saveAppliedDeltaSet(appliedKey, appliedSet);

          const pendingDrive = engine.getPendingDeltas('drive');
          for (const pd of pendingDrive) {
            if (remoteWinnerKeys.has(`${pd.table}:${pd.data?.id}`)) {
              engine.removePendingDelta('drive', pd.id);
            }
          }
        }

        conflictPayloadRef.current = null;
        setConflictPayload(null);
        refreshCounts();
        if (conflictPayload.provider === 'drive' && driveSession && driveEnabled && isOnline) {
          void syncDriveSession(driveSession);
        }
      } finally {
        setIsResolvingConflicts(false);
      }
    },
    [
      capturePreSyncSnapshot,
      conflictPayload,
      divergenceGuard,
      driveEnabled,
      driveSession,
      engine,
      isOnline,
      refreshCounts,
      storagePrefix,
      syncDriveSession,
    ],
  );

  const dismissConflicts = useCallback(() => {
    conflictPayloadRef.current = null;
    setConflictPayload(null);
  }, []);

  useEffect(() => {
    refreshCounts();
    void loadSnapshots();
    const keys = engine.getStorageKeys();
    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => setIsOnline(false);
    const handleDeltaChanged = () => {
      refreshCounts();
      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
      }
      debounceTimerRef.current = setTimeout(() => {
        if (localFolder && localEnabled && localStatus !== 'NEEDS_PERMISSION') {
          void syncLocalFolder(localFolder);
        }
        if (driveSession && driveEnabled && isOnline) {
          void syncDriveSession(driveSession);
        }
      }, debouncePushMs);
    };

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    window.addEventListener(keys.pendingDeltasChangedEvent, handleDeltaChanged);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener(keys.pendingDeltasChangedEvent, handleDeltaChanged);
      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
      }
    };
  }, [
    debouncePushMs,
    driveEnabled,
    driveSession,
    engine,
    isOnline,
    loadSnapshots,
    localEnabled,
    localFolder,
    localStatus,
    refreshCounts,
    syncDriveSession,
    syncLocalFolder,
  ]);

  useEffect(() => {
    if (hasBootedRef.current) return;
    hasBootedRef.current = true;
    void (async () => {
      const restored = await localTransport.restoreLocalSyncFolderHandle();
      if (restored.folder) {
        setLocalFolder(restored.folder);
        if (restored.permission === 'granted') {
          await syncLocalFolder(restored.folder);
        } else {
          setLocalStatus('NEEDS_PERMISSION');
        }
      }

      if (typeof localStorage !== 'undefined') {
        const boot = hydrateDriveSyncOnBoot({
          storage: localStorage,
          hash: typeof window !== 'undefined' ? window.location.hash : '',
          getStoredClientId: () => googleClientId,
          isTokenExpired: (exp) => !exp || Date.now() + 5 * 60 * 1000 >= exp,
          currentTimeMs: Date.now(),
          renewalAttempted: renewalAttemptedRef,
        });
        if (boot.outcome === 'synced') {
          setDriveSession(boot.session);
          setDriveEnabledState(true);
          await syncDriveSession(boot.session);
        } else if (boot.outcome === 'renewal-needed') {
          requestGISSilentToken(
            boot.clientId,
            (session) => {
              setDriveSession(session);
              setDriveEnabledState(true);
              void syncDriveSession(session);
            },
            () => setDriveStatus('OFF'),
          );
        }
      }
    })();
  }, [googleClientId, localTransport, syncDriveSession, syncLocalFolder]);

  useEffect(() => {
    const localId = setInterval(() => {
      if (localFolder && localEnabled && localStatus !== 'NEEDS_PERMISSION') {
        void syncLocalFolder(localFolder);
      }
    }, localPollIntervalMs);

    const driveInterval = drivePollIntervalMs ?? getDynamicPollIntervalMs(storagePrefix);
    const driveId = setInterval(() => {
      if (driveSession && driveEnabled) {
        void syncDriveSession(driveSession);
      }
    }, driveInterval);

    const handleResume = () => {
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') {
        return;
      }
      const now = Date.now();
      if (now - lastFocusSyncMsRef.current > 5000) {
        lastFocusSyncMsRef.current = now;
        if (localFolder && localEnabled && localStatus !== 'NEEDS_PERMISSION') {
          void syncLocalFolder(localFolder);
        }
        if (driveSession && driveEnabled) {
          void syncDriveSession(driveSession);
        }
      }
    };

    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleResume);
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('focus', handleResume);
    }
    return () => {
      clearInterval(localId);
      clearInterval(driveId);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleResume);
      }
      if (typeof window !== 'undefined') {
        window.removeEventListener('focus', handleResume);
      }
    };
  }, [
    driveEnabled,
    drivePollIntervalMs,
    driveSession,
    localEnabled,
    localFolder,
    localPollIntervalMs,
    localStatus,
    storagePrefix,
    syncDriveSession,
    syncLocalFolder,
  ]);

  const connectLocal = useCallback(async () => {
    const folder = await localTransport.selectLocalSyncFolder();
    setLocalFolder(folder);
    setLocalEnabledState(true);
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(localEnabledKey, 'true');
    }
    await syncLocalFolder(folder);
  }, [localEnabledKey, localTransport, syncLocalFolder]);

  const changeLocalFolder = connectLocal;

  const grantLocalPermission = useCallback(async () => {
    if (!localFolder) return;
    const perm = await localTransport.requestLocalSyncPermission(localFolder);
    if (perm === 'granted') {
      await syncLocalFolder(localFolder);
    } else {
      setLocalStatus('NEEDS_PERMISSION');
    }
  }, [localFolder, localTransport, syncLocalFolder]);

  const disconnectLocal = useCallback(async () => {
    await localTransport.clearPersistedLocalSyncFolderHandle();
    setLocalFolder(null);
    setLocalEnabledState(false);
    setLocalStatus('OFF');
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(localEnabledKey, 'false');
    }
  }, [localEnabledKey, localTransport]);

  const setLocalSyncEnabled = useCallback(
    async (enabled: boolean) => {
      if (enabled) {
        if (localFolder?.handle) {
          setLocalEnabledState(true);
          if (typeof localStorage !== 'undefined') {
            localStorage.setItem(localEnabledKey, 'true');
          }
          await syncLocalFolder(localFolder);
        } else {
          await connectLocal();
        }
      } else {
        await disconnectLocal();
      }
    },
    [connectLocal, disconnectLocal, localEnabledKey, localFolder, syncLocalFolder],
  );

  const syncLocalNow = useCallback(async () => {
    if (localFolder) {
      await syncLocalFolder(localFolder);
    }
  }, [localFolder, syncLocalFolder]);

  const connectDrive = useCallback(async () => {
    if (!googleClientId.trim()) {
      setDriveStatus('ERROR');
      setLastError('Google Client ID is not configured (set VITE_GOOGLE_CLIENT_ID).');
      return;
    }
    setLastError(null);
    setDriveStatus('CONNECTING');
    requestGISToken(
      googleClientId,
      'select_account',
      (session) => {
        if (typeof localStorage !== 'undefined') {
          localStorage.setItem('gdrive_sync_enabled', 'true');
          localStorage.setItem(driveEnabledKey, 'true');
          localStorage.setItem('gdrive_token', session.accessToken);
          localStorage.setItem('gdrive_token_expires_at', String(session.expiresAtMs));
          localStorage.setItem('gdrive_email', session.userEmail);
        }
        setDriveSession(session);
        setDriveEnabledState(true);
        void syncDriveSession(session);
      },
      (err) => {
        setDriveStatus('ERROR');
        setLastError(err);
      },
    );
  }, [driveEnabledKey, googleClientId, syncDriveSession]);

  const disconnectDrive = useCallback(() => {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem('gdrive_sync_enabled', 'false');
      localStorage.setItem(driveEnabledKey, 'false');
      localStorage.removeItem('gdrive_token');
      localStorage.removeItem('gdrive_token_expires_at');
    }
    driveFoldersRef.current = null;
    setDriveSession(null);
    setDriveEnabledState(false);
    setDriveStatus('OFF');
    setLastError(null);
  }, [driveEnabledKey]);

  const setDriveSyncEnabled = useCallback(
    async (enabled: boolean) => {
      if (enabled) {
        await connectDrive();
      } else {
        disconnectDrive();
      }
    },
    [connectDrive, disconnectDrive],
  );

  const syncDriveNow = useCallback(async () => {
    if (driveSession) {
      await syncDriveSession(driveSession);
    }
  }, [driveSession, syncDriveSession]);

  const syncAllNow = useCallback(async () => {
    await Promise.all([
      localFolder && localEnabled ? syncLocalFolder(localFolder) : Promise.resolve(),
      driveSession && driveEnabled ? syncDriveSession(driveSession) : Promise.resolve(),
    ]);
  }, [driveEnabled, driveSession, localEnabled, localFolder, syncDriveSession, syncLocalFolder]);

  const getDiagnosticSummary = useCallback(() => {
    return diagnostics.generateDiagnosticSummary({
      gisSdkLoaded:
        typeof window !== 'undefined' &&
        Boolean((window as unknown as { google?: { accounts?: unknown } }).google?.accounts),
      clientIdPresent: Boolean(googleClientId),
      tokenStatus: driveSession ? 'valid' : 'absent',
      syncState: driveStatus,
    });
  }, [diagnostics, driveSession, driveStatus, googleClientId]);

  const overallStatus = useMemo<IClientSyncContextValue['overallStatus']>(() => {
    if (!isOnline && driveStatus !== 'OFF') return 'offline';
    if (localStatus === 'NEEDS_PERMISSION') return 'needs-permission';
    if (localStatus === 'ERROR' || driveStatus === 'ERROR') return 'error';
    const localActive = localStatus !== 'OFF';
    const driveActive = driveStatus !== 'OFF';
    if (localActive && driveActive) return 'all-synced';
    if (localActive || driveActive) return 'partial-synced';
    return 'off';
  }, [driveStatus, isOnline, localStatus]);

  const value = useMemo<IClientSyncContextValue>(
    () => ({
      appName,
      storagePrefix,
      isOnline,
      localEnabled,
      driveEnabled,
      localStatus,
      localFolderName: localFolder?.folderName ?? null,
      localPendingCount,
      lastLocalSyncAt,
      driveStatus,
      driveEmail: driveSession?.userEmail ?? null,
      drivePendingCount,
      lastDriveSyncAt,
      totalPendingCount:
        (localEnabled ? localPendingCount : 0) + (driveEnabled ? drivePendingCount : 0),
      overallStatus,
      lastError,
      supportsLocalFs: supportsLocalFileSystemAccess(),
      snapshots,
      snapshotsLoading,
      isBackingUp,
      localLastSnapshotDate,
      driveLastSnapshotDate,
      conflictPayload,
      isResolvingConflicts,
      connectLocal,
      changeLocalFolder,
      grantLocalPermission,
      disconnectLocal,
      syncLocalNow,
      setLocalSyncEnabled,
      connectDrive,
      disconnectDrive,
      syncDriveNow,
      setDriveSyncEnabled,
      syncAllNow,
      loadSnapshots,
      createManualBackup,
      captureDailyMilestoneIfMissing,
      restoreBackup,
      deleteBackup,
      readSnapshotBuffer,
      exportActiveDatabaseBuffer,
      downloadRawDatabase,
      resolveConflicts,
      dismissConflicts,
      getDiagnosticSummary,
    }),
    [
      appName,
      captureDailyMilestoneIfMissing,
      changeLocalFolder,
      conflictPayload,
      connectDrive,
      connectLocal,
      createManualBackup,
      deleteBackup,
      disconnectDrive,
      disconnectLocal,
      dismissConflicts,
      downloadRawDatabase,
      driveEnabled,
      driveLastSnapshotDate,
      drivePendingCount,
      driveSession,
      driveStatus,
      exportActiveDatabaseBuffer,
      getDiagnosticSummary,
      grantLocalPermission,
      isBackingUp,
      isOnline,
      isResolvingConflicts,
      lastDriveSyncAt,
      lastError,
      lastLocalSyncAt,
      loadSnapshots,
      localEnabled,
      localFolder,
      localLastSnapshotDate,
      localPendingCount,
      localStatus,
      overallStatus,
      readSnapshotBuffer,
      resolveConflicts,
      restoreBackup,
      setDriveSyncEnabled,
      setLocalSyncEnabled,
      snapshots,
      snapshotsLoading,
      storagePrefix,
      syncAllNow,
      syncDriveNow,
      syncLocalNow,
    ],
  );

  return (
    <ClientSyncContext.Provider value={value}>
      {children}
    </ClientSyncContext.Provider>
  );
}

export function useOptionalClientSync(): IClientSyncContextValue | null {
  return useContext(ClientSyncContext);
}

export function useClientSync(): IClientSyncContextValue {
  const ctx = useContext(ClientSyncContext);
  if (!ctx) {
    throw new Error('useClientSync must be used inside a <ClientSyncProvider>');
  }
  return ctx;
}
