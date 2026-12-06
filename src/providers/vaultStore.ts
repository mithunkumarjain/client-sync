export interface IVaultEntry {
  filename: string;
  type: 'pre_sync' | 'daily_milestone' | 'pre_restore' | 'manual';
  dateStr: string;
  timestampMs: number;
  buffer: Uint8Array;
  fileSizeBytes: number;
  contentDigest: string;
  entityCounts?: Record<string, number>;
  transactionCount?: number;
  categoryCount?: number;
}

const VAULT_DB_VERSION = 2;
const VAULT_STORE_NAME = 'safety_vault';
const VAULT_META_STORE_NAME = 'safety_vault_meta';

function resolveLegacyEntityCounts(entry: IVaultEntry): Record<string, number> | undefined {
  if (entry.entityCounts && Object.keys(entry.entityCounts).length > 0) {
    return entry.entityCounts;
  }
  const counts: Record<string, number> = {};
  if (typeof entry.transactionCount === 'number') {
    counts.transactions = entry.transactionCount;
  }
  if (typeof entry.categoryCount === 'number') {
    counts.categories = entry.categoryCount;
  }
  return Object.keys(counts).length > 0 ? counts : undefined;
}

function toMetadataEntry(entry: IVaultEntry): IVaultEntry {
  return {
    filename: entry.filename,
    type: entry.type,
    dateStr: entry.dateStr,
    timestampMs: entry.timestampMs,
    buffer: new Uint8Array(0),
    fileSizeBytes: entry.fileSizeBytes,
    contentDigest: entry.contentDigest,
    entityCounts: resolveLegacyEntityCounts(entry),
  };
}

export function createVaultStore(storagePrefix: string, scopeKey?: string, explicitDbName?: string) {
  const normalizedScope = scopeKey?.trim();
  const scopeSuffix =
    normalizedScope && normalizedScope !== 'default' ? `_${normalizedScope}` : '';
  const dbName = explicitDbName?.trim() || `${storagePrefix}VaultDB${scopeSuffix}`;

  function openVaultDb(): Promise<IDBDatabase | null> {
    return new Promise((resolve) => {
      if (typeof indexedDB === 'undefined') return resolve(null);
      try {
        const request = indexedDB.open(dbName, VAULT_DB_VERSION);
        request.onupgradeneeded = () => {
          try {
            if (!request.result.objectStoreNames.contains(VAULT_STORE_NAME)) {
              request.result.createObjectStore(VAULT_STORE_NAME, {
                keyPath: 'filename',
              });
            }
            if (!request.result.objectStoreNames.contains(VAULT_META_STORE_NAME)) {
              request.result.createObjectStore(VAULT_META_STORE_NAME, {
                keyPath: 'filename',
              });
            }
          } catch {}
        };
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  }

  async function saveSnapshot(entry: IVaultEntry): Promise<void> {
    const db = await openVaultDb();
    if (!db) return;
    return new Promise((resolve) => {
      try {
        const storeNames = db.objectStoreNames.contains(VAULT_META_STORE_NAME)
          ? [VAULT_STORE_NAME, VAULT_META_STORE_NAME]
          : [VAULT_STORE_NAME];
        const tx = db.transaction(storeNames, 'readwrite');
        tx.objectStore(VAULT_STORE_NAME).put(entry);
        if (storeNames.includes(VAULT_META_STORE_NAME)) {
          tx.objectStore(VAULT_META_STORE_NAME).put(toMetadataEntry(entry));
        }
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch {
        resolve();
      }
    });
  }

  async function readSnapshot(filename: string): Promise<Uint8Array | null> {
    const db = await openVaultDb();
    if (!db) return null;
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(VAULT_STORE_NAME, 'readonly');
        const req = tx.objectStore(VAULT_STORE_NAME).get(filename);
        req.onsuccess = () => {
          const result = req.result as IVaultEntry | undefined;
          resolve(result?.buffer || null);
        };
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  }

  async function listSnapshotsMetadata(): Promise<IVaultEntry[]> {
    const db = await openVaultDb();
    if (!db) return [];
    const targetStore = db.objectStoreNames.contains(VAULT_META_STORE_NAME)
      ? VAULT_META_STORE_NAME
      : VAULT_STORE_NAME;
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(targetStore, 'readonly');
        const req = tx.objectStore(targetStore).getAll();
        req.onsuccess = () => {
          const items = (req.result as IVaultEntry[]) || [];
          resolve(items.map(toMetadataEntry));
        };
        req.onerror = () => resolve([]);
      } catch {
        resolve([]);
      }
    });
  }

  async function deleteSnapshot(filename: string): Promise<void> {
    const db = await openVaultDb();
    if (!db) return;
    return new Promise((resolve) => {
      try {
        const storeNames = db.objectStoreNames.contains(VAULT_META_STORE_NAME)
          ? [VAULT_STORE_NAME, VAULT_META_STORE_NAME]
          : [VAULT_STORE_NAME];
        const tx = db.transaction(storeNames, 'readwrite');
        tx.objectStore(VAULT_STORE_NAME).delete(filename);
        if (storeNames.includes(VAULT_META_STORE_NAME)) {
          tx.objectStore(VAULT_META_STORE_NAME).delete(filename);
        }
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch {
        resolve();
      }
    });
  }

  return {
    dbName,
    saveSnapshot,
    readSnapshot,
    listSnapshotsMetadata,
    deleteSnapshot,
  };
}
