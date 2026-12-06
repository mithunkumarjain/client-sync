import type {
  IsTableEnabledPredicate,
  SyncedTableDefinition,
  TableSyncContext,
} from '../types/index.js';

export function shouldSyncTable(
  table: Pick<SyncedTableDefinition, 'name' | 'syncPolicy'>,
  isTableEnabled?: IsTableEnabledPredicate,
  context: TableSyncContext = { mode: 'push' },
): boolean {
  const policy = table.syncPolicy ?? 'always';
  if (policy === 'local_only') {
    if (context.mode === 'digest') {
      return false;
    }
    if (context.channel && context.channel !== 'local') {
      return false;
    }
    if (context.mode === 'push' || context.mode === 'pull') {
      return false;
    }
    if (context.mode === 'export' || context.mode === 'import') {
      return false;
    }
  }
  if (policy === 'optional' && isTableEnabled) {
    return isTableEnabled(table.name, context);
  }
  if (isTableEnabled && context.mode !== 'digest') {
    return isTableEnabled(table.name, context);
  }
  return true;
}

export function filterSyncableTables(
  tables: SyncedTableDefinition[],
  isTableEnabled?: IsTableEnabledPredicate,
  context: TableSyncContext = { mode: 'push' },
): SyncedTableDefinition[] {
  return tables.filter((table) => shouldSyncTable(table, isTableEnabled, context));
}
