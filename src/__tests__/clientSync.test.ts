import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  buildPartialUpdateSql,
  createClientSyncEngine,
  createSyncedTableAdapter,
  resolveEngineStorageKeys,
  shouldSyncTable,
  type ISyncStore,
} from '../index.js';

function createTestStore(): ISyncStore {
  return {
    items: new Map<string, any>(),
    prefs: new Map<string, any>(),
    cache: new Map<string, any>(),
    clear() {
      this.items.clear();
      this.prefs.clear();
      this.cache.clear();
    },
    notify: vi.fn(),
  };
}

describe('@mithunkumarjain/client-sync core engine', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('parameterizes OPFS filename, IndexedDB names, and pending-delta keys by scopeKey', () => {
    const defaultKeys = resolveEngineStorageKeys({
      storagePrefix: 'portblend',
    });
    expect(defaultKeys.databaseFilename).toBe('portblend_database.sqlite');
    expect(defaultKeys.indexedDbStoreName).toBe('portblendStoreDB');
    expect(defaultKeys.indexedDbStorageKey).toBe('portblend_db_bytes');
    expect(defaultKeys.pendingDeltasPrefix).toBe('portblend_pending_deltas');

    const profileKeys = resolveEngineStorageKeys({
      storagePrefix: 'portblend',
      scopeKey: 'work_profile',
    });
    expect(profileKeys.databaseFilename).toBe('portblend_work_profile_database.sqlite');
    expect(profileKeys.indexedDbStoreName).toBe('portblendStoreDB_work_profile');
    expect(profileKeys.indexedDbStorageKey).toBe('portblend_db_bytes_work_profile');
    expect(profileKeys.pendingDeltasPrefix).toBe('portblend_pending_deltas_work_profile');
  });

  it('runs schemaVersion migrations idempotently and enforces syncPolicy + isTableEnabled', async () => {
    let optionalEnabled = true;
    const store = createTestStore();

    const tables = [
      createSyncedTableAdapter({
        name: 'items',
        syncPolicy: 'always',
        columns: [{ name: 'title', defaultValue: '' }],
        getStoreMap: (s) => s.items,
      }),
      createSyncedTableAdapter({
        name: 'prefs',
        syncPolicy: 'optional',
        columns: [{ name: 'val', defaultValue: '' }],
        getStoreMap: (s) => s.prefs,
      }),
      createSyncedTableAdapter({
        name: 'local_cache',
        syncPolicy: 'local_only',
        columns: [{ name: 'payload', defaultValue: '' }],
        getStoreMap: (s) => s.cache,
      }),
    ];

    const engine = createClientSyncEngine({
      storagePrefix: 'mitrasys',
      scopeKey: 'user_a',
      schemaVersion: 2,
      baseSchemaDdl: `
        CREATE TABLE IF NOT EXISTS items (id TEXT PRIMARY KEY, title TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS prefs (id TEXT PRIMARY KEY, val TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS local_cache (id TEXT PRIMARY KEY, payload TEXT NOT NULL);
      `,
      migrations: [
        {
          version: 1,
          name: 'seed_initial_item',
          up: (executeSql) => {
            executeSql("INSERT OR IGNORE INTO items (id, title) VALUES ('i1', 'Initial')");
          },
        },
        {
          version: 2,
          name: 'add_notes_col',
          up: (executeSql) => {
            executeSql('ALTER TABLE items ADD COLUMN notes TEXT;');
          },
        },
      ],
      tables,
      store,
      isTableEnabled: (tableName) => (tableName === 'prefs' ? optionalEnabled : true),
    });

    await engine.initSqliteDb();
    expect(engine.isDbReady()).toBe(true);

    const meta = engine.queryRows<{ value: string }>(
      "SELECT value FROM _client_sync_meta WHERE key = 'schema_version'",
    );
    expect(meta[0]?.value).toBe('2');

    const seeded = engine.queryRows<{ id: string; title: string }>(
      "SELECT id, title FROM items WHERE id = 'i1'",
    );
    expect(seeded[0]?.title).toBe('Initial');

    engine.logLocalMutation('UPSERT', 'items', { id: 'i2', title: 'Synced' });
    engine.logLocalMutation('UPSERT', 'prefs', { id: 'p1', val: 'dark' });
    engine.logLocalMutation('UPSERT', 'local_cache', { id: 'c1', payload: 'tmp' });

    const driveQueueWhenEnabled = engine.getPendingDeltas('drive');
    expect(driveQueueWhenEnabled.map((d) => d.table)).toEqual(['items', 'prefs']);

    optionalEnabled = false;
    const driveQueueWhenDisabled = engine.getPendingDeltas('drive');
    expect(driveQueueWhenDisabled.map((d) => d.table)).toEqual(['items']);

    const pulledDisabled = engine.applyRemoteDelta(
      { action: 'UPSERT', table: 'prefs', data: { id: 'p2', val: 'light' } },
      'drive',
    );
    expect(pulledDisabled).toBe(false);

    const pulledLocalOnly = engine.applyRemoteDelta(
      { action: 'UPSERT', table: 'local_cache', data: { id: 'c2', payload: 'x' } },
      'drive',
    );
    expect(pulledLocalOnly).toBe(false);

    const pulledAlways = engine.applyRemoteDelta(
      { action: 'UPSERT', table: 'items', data: { id: 'i3', title: 'FromRemote' } },
      'drive',
    );
    expect(pulledAlways).toBe(true);
    expect(store.items.get('i3')?.title).toBe('FromRemote');

    const digestWithoutPrefs = await engine.computeContentDigest();
    optionalEnabled = true;
    engine.applyRemoteDelta(
      { action: 'UPSERT', table: 'prefs', data: { id: 'p2', val: 'light' } },
      'drive',
    );
    const digestWithPrefs = await engine.computeContentDigest();
    expect(digestWithPrefs).not.toBe(digestWithoutPrefs);

    optionalEnabled = false;
    const exportedDrive = engine.exportDatabaseBuffer('drive');
    const parsedExport = JSON.parse(new TextDecoder().decode(exportedDrive)) as Record<string, unknown>;
    expect(Object.keys(parsedExport)).toContain('items');
    expect(Object.keys(parsedExport)).not.toContain('prefs');
    expect(Object.keys(parsedExport)).not.toContain('local_cache');
  });

  it('isolates pending deltas between two scopeKeys in localStorage', () => {
    const engineA = createClientSyncEngine({
      storagePrefix: 'app',
      scopeKey: 'alpha',
      schemaVersion: 1,
      tables: [],
      store: createTestStore(),
    });
    const engineB = createClientSyncEngine({
      storagePrefix: 'app',
      scopeKey: 'beta',
      schemaVersion: 1,
      tables: [],
      store: createTestStore(),
    });

    engineA.logLocalMutation('UPSERT', 'items', { id: '1', name: 'A' });
    expect(engineA.getPendingDeltas('local')).toHaveLength(1);
    expect(engineB.getPendingDeltas('local')).toHaveLength(0);
  });

  it('evaluates shouldSyncTable and buildPartialUpdateSql correctly', () => {
    expect(shouldSyncTable({ name: 't', syncPolicy: 'local_only' }, undefined, { channel: 'drive', mode: 'push' })).toBe(false);
    expect(shouldSyncTable({ name: 't', syncPolicy: 'optional' }, () => false, { mode: 'export' })).toBe(false);
    expect(shouldSyncTable({ name: 't', syncPolicy: 'always' }, () => true, { mode: 'pull' })).toBe(true);

    const sql = buildPartialUpdateSql('items', 'id', '123', { title: 'Updated' });
    expect(sql).toEqual({
      sql: 'UPDATE items SET title = ? WHERE id = ?',
      bind: ['Updated', '123'],
    });
    expect(buildPartialUpdateSql('items', 'id', '123', {})).toBeNull();
  });
});
