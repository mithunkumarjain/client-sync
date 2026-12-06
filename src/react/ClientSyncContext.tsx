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
  getDynamicPollIntervalMs,
  hydrateDriveSyncOnBoot,
  requestGISSilentToken,
  requestGISToken,
  supportsLocalFileSystemAccess,
  type ILocalSyncFolderHandle,
  type ISyncProviderRuntime,
  type ITokenSession,
  type UnifiedSyncStatus,
} from '../providers/index.js';
import type {
  IsTableEnabledPredicate,
  ISyncStore,
  SyncedTableDefinition,
} from '../types/index.js';

export interface ClientSyncProviderProps {
  appName: string;
  storagePrefix: string;
  scopeKey?: string;
  engine: ClientDbEngine;
  tables: SyncedTableDefinition[] | (() => SyncedTableDefinition[]);
  store: ISyncStore;
  isTableEnabled?: IsTableEnabledPredicate;
  googleClientId?: string;
  pollIntervalMs?: number;
  children: React.ReactNode;
}

export interface IClientSyncContextValue {
  isOnline: boolean;
  localStatus: UnifiedSyncStatus;
  localFolderName: string | null;
  localPendingCount: number;
  driveStatus: UnifiedSyncStatus;
  driveEmail: string | null;
  drivePendingCount: number;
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
  connectLocal: () => Promise<void>;
  grantLocalPermission: () => Promise<void>;
  disconnectLocal: () => Promise<void>;
  syncLocalNow: () => Promise<void>;
  connectDrive: () => Promise<void>;
  disconnectDrive: () => void;
  syncDriveNow: () => Promise<void>;
  syncAllNow: () => Promise<void>;
}

const ClientSyncContext = createContext<IClientSyncContextValue | null>(null);

export function ClientSyncProvider({
  appName,
  storagePrefix,
  scopeKey,
  engine,
  tables,
  store,
  isTableEnabled,
  googleClientId = '',
  pollIntervalMs,
  children,
}: ClientSyncProviderProps) {
  const [isOnline, setIsOnline] = useState(
    typeof navigator !== 'undefined' ? navigator.onLine : true,
  );
  const [localStatus, setLocalStatus] = useState<UnifiedSyncStatus>('OFF');
  const [localFolder, setLocalFolder] = useState<ILocalSyncFolderHandle | null>(null);
  const [driveStatus, setDriveStatus] = useState<UnifiedSyncStatus>('OFF');
  const [driveSession, setDriveSession] = useState<ITokenSession | null>(null);
  const [lastError, setLastError] = useState<string | null>(null);
  const [localPendingCount, setLocalPendingCount] = useState(0);
  const [drivePendingCount, setDrivePendingCount] = useState(0);

  const renewalAttemptedRef = useRef(false);
  const lastFocusSyncMsRef = useRef(0);
  const driveFoldersRef = useRef<{
    dataFolderId: string;
    deltasFolderId: string;
    archiveFolderId: string;
  } | null>(null);

  const runtime = useMemo<ISyncProviderRuntime>(
    () => ({
      appName,
      storagePrefix,
      scopeKey,
      constants: createSyncConstants(appName, storagePrefix),
      engine,
      tables,
      isTableEnabled,
      store,
      diagnostics: createSyncDiagnostics(appName, storagePrefix, scopeKey),
    }),
    [appName, storagePrefix, scopeKey, engine, tables, isTableEnabled, store],
  );

  const localTransport = useMemo(() => createLocalTransport(runtime), [runtime]);
  const gdriveTransport = useMemo(() => createGDriveTransport(runtime), [runtime]);
  const divergenceGuard = useMemo(() => createDivergenceGuard(runtime), [runtime]);

  const refreshCounts = useCallback(() => {
    setLocalPendingCount(engine.getPendingDeltas('local').length);
    setDrivePendingCount(engine.getPendingDeltas('drive').length);
  }, [engine]);

  useEffect(() => {
    refreshCounts();
    const keys = engine.getStorageKeys();
    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => setIsOnline(false);
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    window.addEventListener(keys.pendingDeltasChangedEvent, refreshCounts);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener(keys.pendingDeltasChangedEvent, refreshCounts);
    };
  }, [engine, refreshCounts]);

  const syncLocalFolder = useCallback(
    async (folder: ILocalSyncFolderHandle) => {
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
          await localTransport.writeLocalBaseline(folder);
        } else {
          await localTransport.pullAndApplyLocalDeltas(folder, baseline.dataset_id);
        }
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
      } finally {
        refreshCounts();
      }
    },
    [engine, localTransport, refreshCounts],
  );

  const syncDriveSession = useCallback(
    async (session: ITokenSession) => {
      if (!isOnline) {
        setDriveStatus('OFFLINE');
        return;
      }
      setDriveStatus('SYNCING');
      try {
        const folders =
          driveFoldersRef.current ??
          (await gdriveTransport.ensureDeltaAppFolders(session.accessToken));
        driveFoldersRef.current = folders;

        const appliedKey = `${storagePrefix}_gdrive_applied_deltas`;
        const appliedSet = divergenceGuard.getAppliedDeltaSet(appliedKey);
        const pending = engine.getPendingDeltas('drive');
        for (const delta of pending) {
          const fileId = await gdriveTransport.uploadDeltaLog(
            folders.deltasFolderId,
            delta,
            session.accessToken,
          );
          appliedSet.add(fileId);
          engine.removePendingDelta('drive', delta.id);
        }

        const remoteDeltas = await gdriveTransport.fetchRemoteDeltas(
          folders.deltasFolderId,
          session.accessToken,
          appliedSet,
        );
        const myClientId = engine.getClientId();
        const unappliedForeign = remoteDeltas.filter((d) => d.client_id !== myClientId);
        if (unappliedForeign.length > 0) {
          divergenceGuard.applyDeltaList(unappliedForeign, 'drive');
          for (const d of unappliedForeign) {
            if (d._driveFileId) appliedSet.add(d._driveFileId);
            if (d._driveFileName) appliedSet.add(d._driveFileName);
            appliedSet.add(d.id);
          }
        }
        divergenceGuard.saveAppliedDeltaSet(appliedKey, appliedSet);
        setDriveStatus('SYNCED');
        setLastError(null);
      } catch (err) {
        setDriveStatus('ERROR');
        setLastError(err instanceof Error ? err.message : String(err));
      } finally {
        refreshCounts();
      }
    },
    [divergenceGuard, engine, gdriveTransport, isOnline, refreshCounts, storagePrefix],
  );

  useEffect(() => {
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
          await syncDriveSession(boot.session);
        } else if (boot.outcome === 'renewal-needed') {
          requestGISSilentToken(
            boot.clientId,
            (session) => {
              setDriveSession(session);
              void syncDriveSession(session);
            },
            () => setDriveStatus('OFF'),
          );
        }
      }
    })();
  }, [googleClientId, localTransport, syncDriveSession, syncLocalFolder]);

  useEffect(() => {
    const interval = pollIntervalMs ?? getDynamicPollIntervalMs(storagePrefix);
    const triggerSync = () => {
      if (localFolder && localStatus !== 'NEEDS_PERMISSION') {
        void syncLocalFolder(localFolder);
      }
      if (driveSession) {
        void syncDriveSession(driveSession);
      }
    };
    const handleResume = () => {
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') {
        return;
      }
      const now = Date.now();
      if (now - lastFocusSyncMsRef.current > 5000) {
        lastFocusSyncMsRef.current = now;
        triggerSync();
      }
    };
    const id = setInterval(triggerSync, interval);
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleResume);
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('focus', handleResume);
    }
    return () => {
      clearInterval(id);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleResume);
      }
      if (typeof window !== 'undefined') {
        window.removeEventListener('focus', handleResume);
      }
    };
  }, [
    driveSession,
    localFolder,
    localStatus,
    pollIntervalMs,
    storagePrefix,
    syncDriveSession,
    syncLocalFolder,
  ]);

  const connectLocal = useCallback(async () => {
    const folder = await localTransport.selectLocalSyncFolder();
    setLocalFolder(folder);
    await syncLocalFolder(folder);
  }, [localTransport, syncLocalFolder]);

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
    setLocalStatus('OFF');
  }, [localTransport]);

  const syncLocalNow = useCallback(async () => {
    if (localFolder) {
      await syncLocalFolder(localFolder);
    }
  }, [localFolder, syncLocalFolder]);

  const connectDrive = useCallback(async () => {
    if (!googleClientId) {
      setLastError('Google Client ID is not configured');
      return;
    }
    setDriveStatus('CONNECTING');
    requestGISToken(
      googleClientId,
      'select_account',
      (session) => {
        if (typeof localStorage !== 'undefined') {
          localStorage.setItem('gdrive_sync_enabled', 'true');
          localStorage.setItem('gdrive_token', session.accessToken);
          localStorage.setItem('gdrive_token_expires_at', String(session.expiresAtMs));
          localStorage.setItem('gdrive_email', session.userEmail);
        }
        setDriveSession(session);
        void syncDriveSession(session);
      },
      (err) => {
        setDriveStatus('ERROR');
        setLastError(err);
      },
    );
  }, [googleClientId, syncDriveSession]);

  const disconnectDrive = useCallback(() => {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem('gdrive_sync_enabled', 'false');
      localStorage.removeItem('gdrive_token');
      localStorage.removeItem('gdrive_token_expires_at');
    }
    driveFoldersRef.current = null;
    setDriveSession(null);
    setDriveStatus('OFF');
  }, []);

  const syncDriveNow = useCallback(async () => {
    if (driveSession) {
      await syncDriveSession(driveSession);
    }
  }, [driveSession, syncDriveSession]);

  const syncAllNow = useCallback(async () => {
    await Promise.all([
      localFolder ? syncLocalFolder(localFolder) : Promise.resolve(),
      driveSession ? syncDriveSession(driveSession) : Promise.resolve(),
    ]);
  }, [driveSession, localFolder, syncDriveSession, syncLocalFolder]);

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
      isOnline,
      localStatus,
      localFolderName: localFolder?.folderName ?? null,
      localPendingCount,
      driveStatus,
      driveEmail: driveSession?.userEmail ?? null,
      drivePendingCount,
      totalPendingCount: localPendingCount + drivePendingCount,
      overallStatus,
      lastError,
      supportsLocalFs: supportsLocalFileSystemAccess(),
      connectLocal,
      grantLocalPermission,
      disconnectLocal,
      syncLocalNow,
      connectDrive,
      disconnectDrive,
      syncDriveNow,
      syncAllNow,
    }),
    [
      connectDrive,
      connectLocal,
      disconnectDrive,
      disconnectLocal,
      drivePendingCount,
      driveSession,
      driveStatus,
      grantLocalPermission,
      isOnline,
      lastError,
      localFolder,
      localPendingCount,
      localStatus,
      overallStatus,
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

export function useClientSync(): IClientSyncContextValue {
  const ctx = useContext(ClientSyncContext);
  if (!ctx) {
    throw new Error('useClientSync must be used inside a <ClientSyncProvider>');
  }
  return ctx;
}
