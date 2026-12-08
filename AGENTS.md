# AI Agent Guide — `@mithunkumarjain/client-sync`

## Architecture & Module Map (Read Only What You Need)

| Layer | File | Responsibility | Target Size |
| :--- | :--- | :--- | :---: |
| **Types** | [src/types/index.ts](src/types/index.ts) | Public schema, table, store, and delta queue types | ~160 |
| **Types** | [src/providers/types.ts](src/providers/types.ts) | Sync status, conflict, vault, and diagnostics types | ~195 |
| **DB** | [src/db/clientDbEngine.ts](src/db/clientDbEngine.ts) | SQLite WASM / OPFS boot, migrations, SQL exec, export/import | ~650 |
| **Tables** | [src/tables/tableFilter.ts](src/tables/tableFilter.ts) | `shouldSyncTable` / `filterSyncableTables` scope policy | ~40 |
| **Tables** | [src/tables/syncedTableAdapter.ts](src/tables/syncedTableAdapter.ts) | CRUD + tombstone-aware remote upsert/delete per table | ~215 |
| **Deltas** | [src/deltas/pendingDeltaQueue.ts](src/deltas/pendingDeltaQueue.ts) | Per-channel pending delta queue in `localStorage` | ~185 |
| **Transport** | [src/providers/transport.ts](src/providers/transport.ts) | Unified `ISyncTransport` contract + Local/Drive adapters | ~110 |
| **Transport** | [src/providers/localTransport.ts](src/providers/localTransport.ts) | File System Access API I/O | ~450 |
| **Transport** | [src/providers/gdriveTransport.ts](src/providers/gdriveTransport.ts) | Google Drive v3 REST API I/O | ~405 |
| **Orchestrator** | [src/orchestrator/syncCycle.ts](src/orchestrator/syncCycle.ts) | Unified push/pull/hydrate/conflict/compact cycle | ~160 |
| **Orchestrator** | [src/orchestrator/conflictResolver.ts](src/orchestrator/conflictResolver.ts) | Tombstone-safe conflict resolution + appliedSet persistence | ~100 |
| **Orchestrator** | [src/orchestrator/backupCoordinator.ts](src/orchestrator/backupCoordinator.ts) | Snapshot capture, vault restore, and backup listing | ~180 |
| **React** | [src/react/ClientSyncContext.tsx](src/react/ClientSyncContext.tsx) | Thin React provider wiring orchestrator + UI state | ~450 |
| **React** | [src/react/SyncAndBackupsPanel.tsx](src/react/SyncAndBackupsPanel.tsx) | Settings panel + backup history | ~600 |
| **React** | [src/react/SyncStatusPill.tsx](src/react/SyncStatusPill.tsx) | Header status pill + popover | ~400 |
| **React** | [src/react/ConflictResolutionModal.tsx](src/react/ConflictResolutionModal.tsx) | Conflict review modal | ~230 |

## Unidirectional Layer Boundaries
`types/` → `db/` & `tables/` & `deltas/` → `providers/` (`ISyncTransport`) → `orchestrator/` → `react/`

## 4 Pillars of Zero-Comment Code
1. Self-documenting names over inline comments.
2. Small, single-purpose functions with shallow nesting and early returns.
3. Shared contracts (`ISyncTransport`, `runSyncCycle`) instead of per-provider duplication.
4. Explicit TypeScript types and surfaced warnings instead of silent `catch {}`.

## Release Checklist
1. Bump `version` in `package.json`.
2. Run `npm test && npm run build`.
3. Commit, `git tag vX.Y.Z`, and `git push origin HEAD --tags` (GitHub Actions publishes to GitHub Packages).
