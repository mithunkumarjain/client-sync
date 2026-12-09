import { describe, expect, it } from 'vitest';
import {
  createClientSyncEngine,
  createSyncedTableAdapter,
  type ISyncStore,
} from '../index.js';
import { resolveSyncConflicts } from '../orchestrator/conflictResolver.js';
import { runSyncCycle } from '../orchestrator/syncCycle.js';
import {
  createDivergenceGuard,
  createSyncConstants,
  createSyncDiagnostics,
  createVaultStore,
  type IDeltaLog,
  type ISyncTransport,
} from '../providers/index.js';

interface ItemRow {
  id: string;
  title: string;
  updated_at: string;
}

interface SecretNavRow {
  id: string;
  nav: number;
  updated_at: string;
}

function createMemoryTransportHarness(
  tables: ReturnType<typeof createSyncedTableAdapter>[],
  store: ISyncStore & { items: Map<string, ItemRow>; secret_nav: Map<string, SecretNavRow> },
  isTableEnabled: (name: string, ctx?: { channel?: 'local' | 'drive'; mode?: string }) => boolean,
) {
  const engine = createClientSyncEngine({
    storagePrefix: 'contract_test',
    schemaVersion: 1,
    baseSchemaDdl: `
      CREATE TABLE IF NOT EXISTS items (id TEXT PRIMARY KEY, title TEXT NOT NULL, updated_at TEXT);
      CREATE TABLE IF NOT EXISTS secret_nav (id TEXT PRIMARY KEY, nav REAL NOT NULL, updated_at TEXT);
    `,
    tables,
    store,
    channels: ['local', 'drive'],
    isTableEnabled,
  });

  const runtime = {
    appName: 'ContractTest',
    storagePrefix: 'contract_test',
    scopeKey: 'default',
    constants: createSyncConstants('contract_test'),
    engine,
    tables,
    isTableEnabled,
    store,
    vaultStore: createVaultStore('contract_test_vault'),
    diagnostics: createSyncDiagnostics(),
  };

  return { engine, divergenceGuard: createDivergenceGuard(runtime) };
}

describe('ISyncTransport + runSyncCycle contract', () => {
  it('enforces isTableEnabled on both push and pull for drive channel', async () => {
    const store = {
      items: new Map<string, ItemRow>(),
      secret_nav: new Map<string, SecretNavRow>(),
      clear() {
        this.items.clear();
        this.secret_nav.clear();
      },
      notify() {},
    };
    const tables = [
      createSyncedTableAdapter<ItemRow>({
        name: 'items',
        syncPolicy: 'always',
        columns: [
          { name: 'title', defaultValue: '' },
          { name: 'updated_at', defaultValue: '' },
        ],
        getStoreMap: (s) => s.items,
      }),
      createSyncedTableAdapter<SecretNavRow>({
        name: 'secret_nav',
        syncPolicy: 'optional',
        columns: [
          { name: 'nav', defaultValue: 0 },
          { name: 'updated_at', defaultValue: '' },
        ],
        getStoreMap: (s) => s.secret_nav,
      }),
    ];

    const { engine, divergenceGuard } = createMemoryTransportHarness(
      tables as unknown as ReturnType<typeof createSyncedTableAdapter>[],
      store,
      (name, ctx) => (name === 'secret_nav' ? ctx?.channel === 'local' : true),
    );
    await engine.initSqliteDb();

    engine.logLocalMutation('UPSERT', 'items', {
      id: 'i1',
      title: 'Public',
      updated_at: '2026-12-08T00:00:00Z',
    });
    engine.logLocalMutation('UPSERT', 'secret_nav', {
      id: 's1',
      nav: 123,
      updated_at: '2026-12-08T00:00:00Z',
    });

    const pushed: IDeltaLog[] = [];
    const foreignSecretDelta: IDeltaLog = {
      id: 'remote_secret_1',
      client_id: 'other_device',
      timestamp: '2026-12-08T00:01:00Z',
      action: 'UPSERT',
      table: 'secret_nav',
      data: { id: 's2', nav: 999, updated_at: '2026-12-08T00:01:00Z' },
    };

    const driveTransport: ISyncTransport = {
      channel: 'drive',
      appliedDeltasStorageKey: 'contract_test_drive_applied',
      async readMasterBaseline() {
        return null;
      },
      async writeMasterBaseline() {},
      async listRemoteDeltas() {
        return [{ delta: foreignSecretDelta, trackingTokens: ['remote_secret_1'] }];
      },
      async pushDelta(delta) {
        pushed.push(delta);
        return [delta.id];
      },
    };

    const result = await runSyncCycle({
      transport: driveTransport,
      engine,
      store,
      tables,
      isTableEnabled: (name, ctx) => (name === 'secret_nav' ? ctx?.channel === 'local' : true),
      divergenceGuard,
      hydratedFlagKey: 'contract_test_hydrated',
      autoCompact: false,
    });

    expect(result.status).toBe('SYNCED');
    expect(pushed.map((d) => d.table)).toEqual(['items']);
    expect(store.secret_nav.has('s2')).toBe(false);
    expect(engine.getPendingDeltas('drive').length).toBe(0);
    expect(engine.getPendingDeltas('local').some((d) => d.table === 'secret_nav')).toBe(true);
  });

  it('clears tombstones on explicit REMOTE conflict resolution', async () => {
    const store = {
      items: new Map<string, ItemRow>(),
      secret_nav: new Map<string, SecretNavRow>(),
      clear() {
        this.items.clear();
        this.secret_nav.clear();
      },
      notify() {},
    };
    const tables = [
      createSyncedTableAdapter<ItemRow>({
        name: 'items',
        syncPolicy: 'always',
        columns: [
          { name: 'title', defaultValue: '' },
          { name: 'updated_at', defaultValue: '' },
        ],
        getStoreMap: (s) => s.items,
      }),
    ];

    const { engine, divergenceGuard } = createMemoryTransportHarness(
      tables as unknown as ReturnType<typeof createSyncedTableAdapter>[],
      store,
      () => true,
    );
    await engine.initSqliteDb();

    engine.executeSql(
      'INSERT OR REPLACE INTO deleted_records (entity_type, entity_id, deleted_at) VALUES (?, ?, ?)',
      ['items', 'i1', '2099-01-01T00:00:00Z'],
    );
    engine.logLocalMutation('UPSERT', 'items', {
      id: 'i1',
      title: 'Local',
      updated_at: '2026-12-08T00:00:00Z',
    });

    const remoteDelta: IDeltaLog & { _driveFileId?: string } = {
      id: 'remote_i1',
      _driveFileId: 'drive_file_1',
      client_id: 'other_device',
      timestamp: '2026-12-08T00:01:00Z',
      action: 'UPSERT',
      table: 'items',
      data: { id: 'i1', title: 'RemoteWinner', updated_at: '2026-12-08T00:01:00Z' },
    };

    const transport: ISyncTransport = {
      channel: 'drive',
      appliedDeltasStorageKey: 'contract_test_drive_applied_2',
      async readMasterBaseline() {
        return null;
      },
      async writeMasterBaseline() {},
      async listRemoteDeltas(applied) {
        return applied.has('drive_file_1')
          ? []
          : [{ delta: remoteDelta, trackingTokens: ['drive_file_1', 'remote_i1'] }];
      },
      async pushDelta(d) {
        return [d.id];
      },
    };

    const first = await runSyncCycle({
      transport,
      engine,
      store,
      tables,
      divergenceGuard,
      hydratedFlagKey: 'contract_test_hydrated_2',
      autoCompact: false,
    });

    expect(first.status).toBe('CONFLICTS');
    if (first.status === 'CONFLICTS') {
      await resolveSyncConflicts({
        payload: first.payload,
        decisions: { i1: 'REMOTE' },
        storagePrefix: 'contract_test',
        engine,
        divergenceGuard,
        capturePreSyncSnapshot: async () => {},
      });
    }

    expect(store.items.get('i1')?.title).toBe('RemoteWinner');
    expect(engine.getPendingDeltas('drive').length).toBe(0);
  });

  it('auto-merges fields listed in autoMergeFields without triggering conflicts', () => {
    const tables = [
      createSyncedTableAdapter<{ id: string; title: string; last_refreshed?: string }>({
        name: 'items',
        syncPolicy: 'always',
        autoMergeFields: ['last_refreshed'],
        columns: [
          { name: 'title', defaultValue: '' },
          { name: 'last_refreshed', defaultValue: '' },
        ],
      }),
    ];
    const store = {
      items: new Map(),
      secret_nav: new Map(),
      clear() {},
      notify() {},
    };
    const { divergenceGuard } = createMemoryTransportHarness(
      tables as unknown as ReturnType<typeof createSyncedTableAdapter>[],
      store,
      () => true,
    );

    const localPending: IDeltaLog[] = [
      {
        id: 'l1',
        client_id: 'dev_a',
        timestamp: '2026-12-08T12:00:00Z',
        action: 'UPSERT',
        table: 'items',
        data: { id: 'i1', title: 'Same', last_refreshed: '2026-12-08T12:00:01Z' },
      },
    ];
    const remoteDeltas: IDeltaLog[] = [
      {
        id: 'r1',
        client_id: 'dev_b',
        timestamp: '2026-12-08T12:00:05Z',
        action: 'UPSERT',
        table: 'items',
        data: { id: 'i1', title: 'Same', last_refreshed: '2026-12-08T12:00:05Z' },
      },
    ];

    const res = divergenceGuard.detectDeltaConflicts(localPending, remoteDeltas);
    expect(res.conflicts.length).toBe(0);
    expect(res.autoMergeableDeltas.length).toBe(1);
  });

  it('coalesces multiple pending/remote deltas per record chronologically without duplicate conflict cards', () => {
    const store = {
      items: new Map(),
      secret_nav: new Map(),
      clear() {},
      notify() {},
    };
    const tables = [
      createSyncedTableAdapter<{ id: string; title: string; notes?: string }>({
        name: 'items',
        syncPolicy: 'always',
        columns: [
          { name: 'title', defaultValue: '' },
          { name: 'notes', defaultValue: '' },
        ],
      }),
    ];
    const { divergenceGuard } = createMemoryTransportHarness(
      tables as unknown as ReturnType<typeof createSyncedTableAdapter>[],
      store,
      () => true,
    );

    const localPending: IDeltaLog[] = [
      {
        id: 'l1',
        client_id: 'dev_a',
        timestamp: '2026-12-09T01:00:00Z',
        action: 'UPSERT',
        table: 'items',
        data: { id: 'i1', title: 'LocalTitle1', notes: 'n1' },
      },
      {
        id: 'l2',
        client_id: 'dev_a',
        timestamp: '2026-12-09T01:02:00Z',
        action: 'UPSERT',
        table: 'items',
        data: { id: 'i1', title: 'LocalTitle2' },
      },
    ];
    const remoteDeltas: IDeltaLog[] = [
      {
        id: 'r0_del',
        client_id: 'dev_b',
        timestamp: '2026-12-09T00:50:00Z',
        action: 'DELETE',
        table: 'items',
        data: { id: 'i1' },
      },
      {
        id: 'r1',
        client_id: 'dev_b',
        timestamp: '2026-12-09T01:01:00Z',
        action: 'UPSERT',
        table: 'items',
        data: { id: 'i1', title: 'RemoteTitle1' },
      },
      {
        id: 'r2',
        client_id: 'dev_b',
        timestamp: '2026-12-09T01:03:00Z',
        action: 'UPSERT',
        table: 'items',
        data: { id: 'i1', title: 'RemoteTitle2' },
      },
    ];

    const res = divergenceGuard.detectDeltaConflicts(localPending, remoteDeltas);
    expect(res.conflicts.length).toBe(1);
    expect(res.conflicts[0].localAction).toBe('UPSERT');
    expect(res.conflicts[0].remoteAction).toBe('UPSERT');
    expect(res.conflicts[0].localData.title).toBe('LocalTitle2');
    expect(res.conflicts[0].remoteData.title).toBe('RemoteTitle2');
    expect(res.conflictedRemoteDeltas.map((d) => d.id)).toEqual(['r0_del', 'r1', 'r2']);
  });

  it('applies deltas in FIFO order and skips stale DELETE older than existing updated_at', async () => {
    const store = {
      items: new Map<string, ItemRow>(),
      secret_nav: new Map<string, SecretNavRow>(),
      clear() {
        this.items.clear();
      },
      notify() {},
    };
    const tables = [
      createSyncedTableAdapter<ItemRow>({
        name: 'items',
        syncPolicy: 'always',
        columns: [
          { name: 'title', defaultValue: '' },
          { name: 'updated_at', defaultValue: '' },
        ],
        getStoreMap: (s) => s.items,
      }),
    ];
    const { engine, divergenceGuard } = createMemoryTransportHarness(
      tables as unknown as ReturnType<typeof createSyncedTableAdapter>[],
      store,
      () => true,
    );
    await engine.initSqliteDb();

    // Out-of-order batch: 08:05 UPSERT listed before 08:00 DELETE
    divergenceGuard.applyDeltaList(
      [
        {
          id: 'd_new',
          client_id: 'dev_b',
          timestamp: '2026-12-09T08:05:00Z',
          action: 'UPSERT',
          table: 'items',
          data: { id: 'spy', title: 'SPY', updated_at: '2026-12-09T08:05:00Z' },
        },
        {
          id: 'd_old_del',
          client_id: 'dev_b',
          timestamp: '2026-12-09T08:00:00Z',
          action: 'DELETE',
          table: 'items',
          data: { id: 'spy' },
        },
      ],
      'drive',
    );
    expect(store.items.get('spy')?.title).toBe('SPY');

    // Late-arriving 08:02 DELETE must not wipe out existing 08:05 record
    divergenceGuard.applyDeltaList(
      [
        {
          id: 'd_late_del',
          client_id: 'dev_c',
          timestamp: '2026-12-09T08:02:00Z',
          action: 'DELETE',
          table: 'items',
          data: { id: 'spy' },
        },
      ],
      'drive',
    );
    expect(store.items.get('spy')?.title).toBe('SPY');
  });

  it('resolves UPSERT vs DELETE automatically without modal when conflictStrategy is lww', async () => {
    const store = {
      items: new Map<string, ItemRow>(),
      secret_nav: new Map<string, SecretNavRow>(),
      clear() {
        this.items.clear();
      },
      notify() {},
    };
    const tables = [
      createSyncedTableAdapter<ItemRow>({
        name: 'items',
        syncPolicy: 'always',
        conflictStrategy: 'lww',
        columns: [
          { name: 'title', defaultValue: '' },
          { name: 'updated_at', defaultValue: '' },
        ],
        getStoreMap: (s) => s.items,
      }),
    ];
    const { engine, divergenceGuard } = createMemoryTransportHarness(
      tables as unknown as ReturnType<typeof createSyncedTableAdapter>[],
      store,
      () => true,
    );
    await engine.initSqliteDb();

    engine.logLocalMutation('UPSERT', 'items', {
      id: 'aapl',
      title: 'AAPL',
      updated_at: '2026-12-09T09:00:00Z',
    });

    const remoteNewerDelete: IDeltaLog = {
      id: 'rem_del_newer',
      client_id: 'other_device',
      timestamp: '2099-01-01T00:00:00Z',
      action: 'DELETE',
      table: 'items',
      data: { id: 'aapl' },
    };

    const pushed: IDeltaLog[] = [];
    const transport: ISyncTransport = {
      channel: 'drive',
      appliedDeltasStorageKey: 'contract_test_lww_applied',
      async readMasterBaseline() {
        return null;
      },
      async writeMasterBaseline() {},
      async listRemoteDeltas() {
        return [{ delta: remoteNewerDelete, trackingTokens: ['rem_del_newer'] }];
      },
      async pushDelta(d) {
        pushed.push(d);
        return [d.id];
      },
    };

    const res = await runSyncCycle({
      transport,
      engine,
      store,
      tables,
      divergenceGuard,
      hydratedFlagKey: 'contract_test_lww_hydrated',
      autoCompact: false,
    });

    expect(res.status).toBe('SYNCED');
    expect(pushed.length).toBe(0);
    expect(store.items.has('aapl')).toBe(false);
    expect(engine.getPendingDeltas('drive').length).toBe(0);
  });
});
