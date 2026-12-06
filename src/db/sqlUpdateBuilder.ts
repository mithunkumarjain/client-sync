import type { SqlQueryRunner } from '../types/index.js';

export function buildPartialUpdateSql<T extends Record<string, unknown>>(
  table: string,
  primaryKeyField: string,
  primaryKeyValue: string,
  fields: Partial<T>,
): { sql: string; bind: unknown[] } | null {
  const keys = Object.keys(fields);
  if (keys.length === 0) return null;

  const setClause = keys.map((k) => `${k} = ?`).join(', ');
  const bind = [
    ...keys.map((k) => (fields as Record<string, unknown>)[k]),
    primaryKeyValue,
  ];

  return {
    sql: `UPDATE ${table} SET ${setClause} WHERE ${primaryKeyField} = ?`,
    bind,
  };
}

export function buildBalanceDeltaSql(
  table: string,
  primaryKeyField: string,
  primaryKeyValue: string,
  deltaField: string,
  deltaValue: number,
): { sql: string; bind: unknown[] } {
  return {
    sql: `UPDATE ${table} SET ${deltaField} = ${deltaField} + ? WHERE ${primaryKeyField} = ?`,
    bind: [deltaValue, primaryKeyValue],
  };
}

export function getPrimaryKeyColumn(
  queryRows: SqlQueryRunner,
  tableName: string,
): string {
  try {
    const tableInfo = queryRows<{ name: string; pk: number }>(
      `PRAGMA table_info(${tableName})`,
    );
    const pkCol = tableInfo.find((col) => col.pk > 0);
    return pkCol ? pkCol.name : 'id';
  } catch {
    return 'id';
  }
}
