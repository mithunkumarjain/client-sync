# `@mithunkumarjain/client-sync`

Reusable client-first OPFS SQLite WASM storage, versioned schema migrations, per-table sync policy (`always` | `optional` | `local_only`), and multi-profile (`scopeKey`) delta queue engine.

## Installation (Private GitHub Packages)

Add to your app's `.npmrc`:
```ini
@mithunkumarjain:registry=https://npm.pkg.github.com
```

Install:
```bash
npm install @mithunkumarjain/client-sync
```

## Quick Usage

```ts
import {
  createClientSyncEngine,
  createSyncedTableAdapter,
} from '@mithunkumarjain/client-sync';

const tables = [
  createSyncedTableAdapter({
    name: 'accounts',
    syncPolicy: 'always',
    columns: [{ name: 'name', defaultValue: '' }],
  }),
  createSyncedTableAdapter({
    name: 'local_cache',
    syncPolicy: 'local_only',
    columns: [{ name: 'payload', defaultValue: '' }],
  }),
];

const engine = createClientSyncEngine({
  storagePrefix: 'myapp',
  scopeKey: 'profile_1',
  schemaVersion: 1,
  baseSchemaDdl: `
    CREATE TABLE IF NOT EXISTS accounts (id TEXT PRIMARY KEY, name TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS deleted_records (entity_type TEXT NOT NULL, entity_id TEXT NOT NULL PRIMARY KEY, deleted_at DATETIME DEFAULT CURRENT_TIMESTAMP);
  `,
  migrations: [],
  tables,
  store: { clear: () => {}, notify: () => {} },
  isTableEnabled: (tableName) => tableName !== 'disabled_optional_table',
});

await engine.initSqliteDb();
```

## Drop-In React Usage (`@mithunkumarjain/client-sync/react`)

```tsx
import { ClientSyncProvider, SyncStatusPill } from '@mithunkumarjain/client-sync/react';

export function AppShell({ children }: { children: React.ReactNode }) {
  return (
    <ClientSyncProvider
      appName="MyApp"
      storagePrefix="myapp"
      scopeKey="profile_1"
      engine={engine}
      tables={tables}
      store={store}
      isTableEnabled={(tableName) => tableName !== 'disabled_optional_table'}
      googleClientId={import.meta.env.VITE_GOOGLE_CLIENT_ID}
    >
      <header>
        <SyncStatusPill />
      </header>
      {children}
    </ClientSyncProvider>
  );
}
```

## Vite Configuration (`@sqlite.org/sqlite-wasm`)

In Vite 5–8 projects, exclude `@sqlite.org/sqlite-wasm` from `optimizeDeps` so Vite serves `sqlite3.wasm` directly from the package directory instead of pre-bundling into `.vite/deps/`:

```ts
export default defineConfig({
  optimizeDeps: {
    exclude: ['@sqlite.org/sqlite-wasm'],
  },
});
```
