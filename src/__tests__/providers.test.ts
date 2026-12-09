import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createClientSyncEngine,
  createSyncedTableAdapter,
  type ISyncStore,
} from '../index.js';
import {
  createDivergenceGuard,
  createGDriveTransport,
  createLocalTransport,
  createSyncConstants,
  createSyncDiagnostics,
  createVaultStore,
  detectDeltaConflicts,
  evaluateDivergence,
  generateDeltaFilename,
  hydrateDriveSyncOnBoot,
  parseDeltaTimestampFromFilename,
  SyncProviderRegistry,
  type ISyncProviderAdapter,
  type ISyncProviderRuntime,
} from '../providers/index.js';

describe('@mithunkumarjain/client-sync/providers', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('generates app-specific sync constants and scoped diagnostics', () => {
    const pbConstants = createSyncConstants('PortBlend', 'portblend');
    expect(pbConstants.DIR_DATA).toBe('PortBlend_Data');
    expect(pbConstants.FILE_DRIVE_MASTER_SQLITE).toBe('portblend_master.sqlite');
    expect(pbConstants.PROBE_FILENAME).toBe('.portblend-connectivity-probe.json');

    const diagA = createSyncDiagnostics('PortBlend', 'portblend', 'profile_a');
    const diagB = createSyncDiagnostics('PortBlend', 'portblend', 'profile_b');
    diagA.recordSyncAttempt('MANUAL_SYNC', 'SUCCESS', 'Synced 3 deltas', 'local');

    expect(diagA.getSyncHistory()).toHaveLength(1);
    expect(diagB.getSyncHistory()).toHaveLength(0);
    expect(
      diagA.generateDiagnosticSummary({
        gisSdkLoaded: true,
        clientIdPresent: true,
        tokenStatus: 'valid',
        syncState: 'SYNCED',
      }),
    ).toContain('PortBlend Sync Diagnostics');
  });

  it('formats and parses delta filenames consistently', () => {
    const name = generateDeltaFilename({
      id: 'delta_1796548385815_c6fs',
      client_id: 'c1',
      timestamp: '2026-12-06T09:13:05.815Z',
      action: 'UPSERT',
      table: 'items',
      data: { id: '1' },
    });
    expect(name).toBe('delta_1796548385815_c6fs.json');
    expect(parseDeltaTimestampFromFilename(name)).toBe(1796548385815);
  });

  it('tracks provider adapters in SyncProviderRegistry', () => {
    const registry = new SyncProviderRegistry();
    const mockAdapter: ISyncProviderAdapter = {
      id: 'local',
      channel: 'local',
      displayName: 'Local Folder',
      isEnabled: true,
      status: 'SYNCED',
      isSyncing: false,
      pendingCount: 0,
      pushPendingDeltas: async () => {},
      pullRemoteDeltas: async () => {},
      connect: async () => {},
      disconnect: async () => {},
    };
    registry.register(mockAdapter);
    expect(registry.getActive()).toHaveLength(1);
    registry.unregister('local');
    expect(registry.getActive()).toHaveLength(0);
  });

  it('hydrates drive session from hash or renewal state and scopes vault DB name', () => {
    const result = hydrateDriveSyncOnBoot({
      storage: localStorage,
      hash: '#access_token=tok123&expires_in=3600',
      getStoredClientId: () => 'cid',
      isTokenExpired: () => false,
      currentTimeMs: 1000,
      renewalAttempted: { current: false },
    });
    expect(result.outcome).toBe('synced');
    if (result.outcome === 'synced') {
      expect(result.session.accessToken).toBe('tok123');
      expect(result.redirectHandled).toBe(true);
    }

    const vault = createVaultStore('portblend', 'work');
    expect(vault.dbName).toBe('portblendVaultDB_work');
  });

  it('evaluates divergence, detects field conflicts, and applies non-excluded deltas via runtime', async () => {
    expect(
      evaluateDivergence({ pendingCount: 0, remoteDeltasCount: 2, conflictsCount: 0 }),
    ).toBe('FAST_PULL');
    expect(
      evaluateDivergence({ pendingCount: 1, remoteDeltasCount: 1, conflictsCount: 1 }),
    ).toBe('CONFLICT_REVIEW_NEEDED');

    const conflictResult = detectDeltaConflicts(
      [
        {
          id: 'd_local',
          client_id: 'c1',
          timestamp: '2026-12-06T10:00:00Z',
          action: 'UPSERT',
          table: 'items',
          data: { id: 'i1', title: 'LocalTitle' },
        },
      ],
      [
        {
          id: 'd_remote',
          client_id: 'c2',
          timestamp: '2026-12-06T10:01:00Z',
          action: 'UPSERT',
          table: 'items',
          data: { id: 'i1', title: 'RemoteTitle' },
        },
      ],
    );
    expect(conflictResult.conflicts).toHaveLength(1);
    expect(conflictResult.conflicts[0].displayTitle).toBe('RemoteTitle');
    expect(conflictResult.conflicts[0].conflicts[0].fieldName).toBe('title');

    const store: ISyncStore = {
      items: new Map<string, any>(),
      clear() {
        this.items.clear();
      },
      notify: vi.fn(),
    };
    const tables = [
      createSyncedTableAdapter({
        name: 'items',
        syncPolicy: 'always',
        columns: [{ name: 'title', defaultValue: '' }],
        getStoreMap: (s) => s.items,
      }),
      createSyncedTableAdapter({
        name: 'local_notes',
        syncPolicy: 'local_only',
        columns: [{ name: 'body', defaultValue: '' }],
      }),
    ];
    const engine = createClientSyncEngine({
      storagePrefix: 'portblend',
      scopeKey: 'main',
      schemaVersion: 1,
      baseSchemaDdl:
        'CREATE TABLE IF NOT EXISTS items (id TEXT PRIMARY KEY, title TEXT NOT NULL); CREATE TABLE IF NOT EXISTS local_notes (id TEXT PRIMARY KEY, body TEXT NOT NULL);',
      tables,
      store,
    });
    await engine.initSqliteDb();

    const runtime: ISyncProviderRuntime = {
      appName: 'PortBlend',
      storagePrefix: 'portblend',
      scopeKey: 'main',
      constants: createSyncConstants('PortBlend', 'portblend'),
      engine,
      tables,
      store,
    };

    const guard = createDivergenceGuard(runtime);
    const applied = guard.applyDeltaList(
      [
        {
          id: 'd1',
          client_id: 'remote',
          timestamp: '2026-12-06T10:00:00Z',
          action: 'UPSERT',
          table: 'items',
          data: { id: 'i1', title: 'SyncedItem' },
        },
        {
          id: 'd2',
          client_id: 'remote',
          timestamp: '2026-12-06T10:00:00Z',
          action: 'UPSERT',
          table: 'local_notes',
          data: { id: 'n1', body: 'ShouldBeIgnored' },
        },
      ],
      'drive',
    );
    expect(applied).toBe(1);
    expect(store.items.get('i1')?.title).toBe('SyncedItem');

    const gdrive = createGDriveTransport(runtime);
    const local = createLocalTransport(runtime);
    expect(gdrive.isCompactionRequired(null, 100)).toBe(true);
    expect(local.isLocalCompactionRequired(null, 5)).toBe(false);
  });

  it('coalesces multiple remote deltas for the same record into one conflict entry while preserving all raw deltas', () => {
    const result = detectDeltaConflicts(
      [
        {
          id: 'd_local_1',
          client_id: 'c1',
          timestamp: '2026-12-06T10:05:00Z',
          action: 'UPSERT',
          table: 'items',
          data: { id: 'i1', title: 'LocalFinal' },
        },
      ],
      [
        {
          id: 'd_remote_1',
          client_id: 'c2',
          timestamp: '2026-12-06T10:00:00Z',
          action: 'UPSERT',
          table: 'items',
          data: { id: 'i1', title: 'RemoteFirst', notes: 'keep-me' },
        },
        {
          id: 'd_remote_2',
          client_id: 'c2',
          timestamp: '2026-12-06T10:02:00Z',
          action: 'UPSERT',
          table: 'items',
          data: { id: 'i1', title: 'RemoteSecond' },
        },
      ],
    );

    expect(result.conflicts).toHaveLength(1);
    expect(result.conflicts[0].recordId).toBe('i1');
    expect(result.conflicts[0].remoteData).toEqual({
      id: 'i1',
      title: 'RemoteSecond',
      notes: 'keep-me',
    });
    expect(result.conflictedRemoteDeltas).toHaveLength(2);
  });
});
