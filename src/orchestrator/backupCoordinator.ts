import type { ClientDbEngine } from '../db/clientDbEngine.js';
import {
  VAULT_CONFIG,
  type ILocalSyncFolderHandle,
  type ISafeSyncSnapshotMetadata,
  type IVaultEntry,
  type createVaultStore,
} from '../providers/index.js';

export function todayDateStr(): string {
  return new Date().toISOString().split('T')[0];
}

export function toSnapshotMetadata(
  entry: IVaultEntry & { transactionCount?: number; categoryCount?: number },
): ISafeSyncSnapshotMetadata {
  let entityCounts = entry.entityCounts;
  if (!entityCounts || Object.keys(entityCounts).length === 0) {
    const legacy: Record<string, number> = {};
    if (typeof entry.transactionCount === 'number') legacy.transactions = entry.transactionCount;
    if (typeof entry.categoryCount === 'number') legacy.categories = entry.categoryCount;
    if (Object.keys(legacy).length > 0) entityCounts = legacy;
  }
  return {
    filename: entry.filename,
    type: entry.type,
    dateStr: entry.dateStr,
    timestampMs: entry.timestampMs,
    entityCounts,
    fileSizeBytes: entry.fileSizeBytes,
    contentDigest: entry.contentDigest,
  };
}

export function mergeSnapshotMetadata(
  sources: ISafeSyncSnapshotMetadata[][],
): ISafeSyncSnapshotMetadata[] {
  const byName = new Map<string, ISafeSyncSnapshotMetadata>();
  for (const list of sources) {
    for (const item of list) {
      if (!item?.filename) continue;
      const existing = byName.get(item.filename);
      if (!existing) {
        byName.set(item.filename, item);
        continue;
      }
      const existingCounts = existing.entityCounts && Object.keys(existing.entityCounts).length > 0;
      const nextCounts = item.entityCounts && Object.keys(item.entityCounts).length > 0;
      byName.set(item.filename, {
        ...existing,
        ...item,
        entityCounts: nextCounts ? item.entityCounts : existingCounts ? existing.entityCounts : undefined,
      });
    }
  }
  return Array.from(byName.values()).sort((a, b) => b.timestampMs - a.timestampMs);
}

export async function readLocalVaultManifestSnapshots(
  folder: ILocalSyncFolderHandle | null,
  dirData: string,
  dirBackups: string,
  manifestName: string,
): Promise<ISafeSyncSnapshotMetadata[]> {
  if (!folder?.handle) return [];
  try {
    const dataDir = await folder.handle.getDirectoryHandle(dirData, { create: false });
    const backupsDir = await dataDir.getDirectoryHandle(dirBackups, { create: false });
    try {
      const fh = await backupsDir.getFileHandle(manifestName, { create: false });
      const file = await fh.getFile();
      const parsed = JSON.parse(await file.text()) as { snapshots?: unknown[] };
      if (Array.isArray(parsed?.snapshots)) {
        return parsed.snapshots.map((s) => toSnapshotMetadata(s as IVaultEntry));
      }
    } catch {}
    const discovered: ISafeSyncSnapshotMetadata[] = [];
    for await (const entry of (backupsDir as unknown as { values(): AsyncIterable<FileSystemHandle> }).values()) {
      if (entry.kind === 'file' && entry.name.endsWith('.sqlite') && !entry.name.endsWith('.tmp')) {
        const file = await (entry as FileSystemFileHandle).getFile();
        const type: ISafeSyncSnapshotMetadata['type'] = entry.name.startsWith('manual_')
          ? 'manual'
          : entry.name.startsWith('pre_restore_')
            ? 'pre_restore'
            : entry.name.startsWith('pre_sync')
              ? 'pre_sync'
              : 'daily_milestone';
        const dateMatch = entry.name.match(/(\d{4}-\d{2}-\d{2})/);
        discovered.push({
          filename: entry.name,
          type,
          dateStr: dateMatch ? dateMatch[1] : new Date(file.lastModified).toISOString().split('T')[0],
          timestampMs: file.lastModified,
          fileSizeBytes: file.size,
          contentDigest: '',
        });
      }
    }
    return discovered;
  } catch {
    return [];
  }
}

export async function readLocalBackupBuffer(
  folder: ILocalSyncFolderHandle | null,
  dirData: string,
  dirBackups: string,
  filename: string,
): Promise<Uint8Array | null> {
  if (!folder?.handle) return null;
  try {
    const dataDir = await folder.handle.getDirectoryHandle(dirData, { create: false });
    const backupsDir = await dataDir.getDirectoryHandle(dirBackups, { create: false });
    const fh = await backupsDir.getFileHandle(filename, { create: false });
    const file = await fh.getFile();
    return new Uint8Array(await file.arrayBuffer());
  } catch {
    return null;
  }
}

export async function readDriveVaultManifestSnapshots(
  accessToken: string | undefined,
  backupsFolderId: string | undefined,
  manifestName: string,
): Promise<ISafeSyncSnapshotMetadata[]> {
  if (!accessToken || !backupsFolderId || typeof fetch === 'undefined') return [];
  try {
    const q = encodeURIComponent(`name = '${manifestName}' and '${backupsFolderId}' in parents and trashed = false`);
    const listRes = await fetch(
      `https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id,name)&spaces=drive`,
      { headers: { Authorization: `Bearer ${accessToken}` } },
    );
    if (!listRes.ok) return [];
    const data = (await listRes.json()) as { files?: { id: string }[] };
    const fileId = data.files?.[0]?.id;
    if (!fileId) return [];
    const fileRes = await fetch(
      `https://www.googleapis.com/drive/v3/files/${fileId}?alt=media`,
      { headers: { Authorization: `Bearer ${accessToken}` } },
    );
    if (!fileRes.ok) return [];
    const parsed = (await fileRes.json()) as { snapshots?: unknown[] };
    return Array.isArray(parsed?.snapshots)
      ? parsed.snapshots.map((s) => toSnapshotMetadata(s as IVaultEntry))
      : [];
  } catch {
    return [];
  }
}

export async function readDriveBackupBuffer(
  accessToken: string | undefined,
  backupsFolderId: string | undefined,
  filename: string,
): Promise<Uint8Array | null> {
  if (!accessToken || !backupsFolderId || typeof fetch === 'undefined') return null;
  try {
    const q = encodeURIComponent(`name = '${filename}' and '${backupsFolderId}' in parents and trashed = false`);
    const listRes = await fetch(
      `https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id)&spaces=drive`,
      { headers: { Authorization: `Bearer ${accessToken}` } },
    );
    if (!listRes.ok) return null;
    const data = (await listRes.json()) as { files?: { id: string }[] };
    const fileId = data.files?.[0]?.id;
    if (!fileId) return null;
    const fileRes = await fetch(
      `https://www.googleapis.com/drive/v3/files/${fileId}?alt=media`,
      { headers: { Authorization: `Bearer ${accessToken}` } },
    );
    if (!fileRes.ok) return null;
    return new Uint8Array(await fileRes.arrayBuffer());
  } catch {
    return null;
  }
}

export async function buildSnapshotEntry(
  engine: ClientDbEngine,
  type: ISafeSyncSnapshotMetadata['type'],
  filename: string,
  getMetrics?: () => { entityCounts?: Record<string, number> },
): Promise<IVaultEntry> {
  const buffer = engine.exportDatabaseBuffer();
  const contentDigest = await engine.computeContentDigest();
  const metrics = getMetrics?.() ?? {};
  return {
    filename,
    type,
    dateStr: todayDateStr(),
    timestampMs: Date.now(),
    buffer,
    fileSizeBytes: buffer.byteLength,
    contentDigest,
    entityCounts: metrics.entityCounts,
  };
}

export async function saveVaultSnapshotSafe(
  vaultStore: ReturnType<typeof createVaultStore>,
  entry: IVaultEntry,
): Promise<void> {
  await vaultStore.saveSnapshot(entry);
}

export const VAULT_DEFAULTS = VAULT_CONFIG;
