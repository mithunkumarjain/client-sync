import { filterSyncableTables } from '../tables/tableFilter.js';
import type {
  IsTableEnabledPredicate,
  SqlQueryRunner,
  SyncedTableDefinition,
} from '../types/index.js';
import { getPrimaryKeyColumn } from './sqlUpdateBuilder.js';

export function serializeRow(row: Record<string, unknown>): string {
  const sortedKeys = Object.keys(row).sort();
  const parts = sortedKeys.map((key) => {
    const val = row[key];
    let valStr: string;
    if (val === null || val === undefined) {
      valStr = 'null';
    } else if (typeof val === 'number') {
      valStr = String(val);
    } else if (typeof val === 'boolean') {
      valStr = val ? 'true' : 'false';
    } else if (typeof val === 'object') {
      valStr = JSON.stringify(val);
    } else {
      valStr = String(val);
    }
    return `${key}:${valStr}`;
  });
  return parts.join(',');
}

export async function computeMasterChecksum(buffer: Uint8Array): Promise<string> {
  const copy = new Uint8Array(buffer.byteLength);
  copy.set(buffer);
  const hashBuffer = await crypto.subtle.digest('SHA-256', copy);
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  return hashArray.map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function computeContentDigestFromTables(
  queryRows: SqlQueryRunner,
  tables: SyncedTableDefinition[],
  isTableEnabled?: IsTableEnabledPredicate,
): Promise<string> {
  const activeTables = filterSyncableTables(tables, isTableEnabled, {
    mode: 'digest',
  });
  const tableStrings: string[] = [];

  for (const table of activeTables) {
    const pkColumn = getPrimaryKeyColumn(queryRows, table.name);
    const rows = queryRows<Record<string, unknown>>(
      `SELECT * FROM ${table.name} ORDER BY ${pkColumn} ASC`,
    );

    if (rows.length === 0) {
      tableStrings.push(`${table.name}:`);
      continue;
    }

    const sortedKeys = Object.keys(rows[0]).sort();
    const numKeys = sortedKeys.length;
    const rowStrings = new Array<string>(rows.length);

    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      let rowStr = '';
      for (let k = 0; k < numKeys; k++) {
        const key = sortedKeys[k];
        const val = row[key];
        let valStr: string;
        if (val === null || val === undefined) {
          valStr = 'null';
        } else if (typeof val === 'number') {
          valStr = String(val);
        } else if (typeof val === 'boolean') {
          valStr = val ? 'true' : 'false';
        } else if (typeof val === 'object') {
          valStr = JSON.stringify(val);
        } else {
          valStr = String(val);
        }

        if (k > 0) {
          rowStr += ',' + key + ':' + valStr;
        } else {
          rowStr += key + ':' + valStr;
        }
      }
      rowStrings[i] = rowStr;
    }

    tableStrings.push(`${table.name}:${rowStrings.join(';')}`);
  }

  const canonicalPayload = tableStrings.join('|');
  const data = new TextEncoder().encode(canonicalPayload);
  const hashBuffer = await crypto.subtle.digest('SHA-256', data);
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  return hashArray.map((b) => b.toString(16).padStart(2, '0')).join('');
}
