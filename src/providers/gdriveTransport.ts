import { COMPACTION_CONFIG } from './syncConfig.js';
import { generateDeltaFilename, parseDeltaTimestampFromFilename } from './deltaFilename.js';
import type { ISyncProviderRuntime } from './runtime.js';
import type { ICompactionResult, IDeltaLog, IManifest } from './types.js';

const DRIVE_API_BASE = 'https://www.googleapis.com/drive/v3/files';
const UPLOAD_API_BASE = 'https://www.googleapis.com/upload/drive/v3/files';

export interface IRemoteFileMeta {
  id: string;
  name: string;
  modifiedTime: string;
  size: number;
}

function isMockToken(accessToken: string): boolean {
  return !accessToken || accessToken.startsWith('mock_');
}

function checkResponseOk(res: Response, actionName: string): void {
  if (!res.ok) {
    if (res.status === 401) {
      throw new Error(
        `ERR-TOKEN-EXPIRED: Google Drive OAuth Access Token expired or invalid during ${actionName} (HTTP 401)`,
      );
    }
    throw new Error(`ERR-SYNC-001: ${actionName} failed with HTTP ${res.status}`);
  }
}

export function createGDriveTransport(runtime: ISyncProviderRuntime) {
  const { constants, engine } = runtime;

  async function findDriveFolder(
    folderName: string,
    parentId: string | null,
    accessToken: string,
  ): Promise<string | null> {
    if (isMockToken(accessToken)) return `mock_folder_${folderName}`;

    let q = `name = '${folderName}' and mimeType = 'application/vnd.google-apps.folder' and trashed = false`;
    if (parentId) {
      q += ` and '${parentId}' in parents`;
    }
    const url = `${DRIVE_API_BASE}?q=${encodeURIComponent(q)}&fields=files(id,name)&pageSize=5`;
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    checkResponseOk(res, `Find Drive Folder ${folderName}`);
    const data = (await res.json()) as { files?: Array<{ id: string }> };
    return data.files?.[0]?.id ?? null;
  }

  async function findOrCreateDriveFolder(
    folderName: string,
    parentId: string | null,
    accessToken: string,
  ): Promise<string> {
    const existing = await findDriveFolder(folderName, parentId, accessToken);
    if (existing) return existing;

    if (isMockToken(accessToken)) return `mock_folder_${folderName}`;

    const metadata: Record<string, unknown> = {
      name: folderName,
      mimeType: 'application/vnd.google-apps.folder',
    };
    if (parentId) {
      metadata.parents = [parentId];
    }

    const res = await fetch(DRIVE_API_BASE, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(metadata),
    });
    checkResponseOk(res, `Create Drive Folder ${folderName}`);
    const data = (await res.json()) as { id: string };
    return data.id;
  }

  async function findRemoteDatabase(
    folderId: string,
    filename: string,
    accessToken: string,
  ): Promise<IRemoteFileMeta | null> {
    if (isMockToken(accessToken)) return null;

    const q = `name = '${filename}' and '${folderId}' in parents and trashed = false`;
    const url = `${DRIVE_API_BASE}?q=${encodeURIComponent(q)}&fields=files(id,name,modifiedTime,size)&pageSize=5`;
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    checkResponseOk(res, `Find Remote File ${filename}`);
    const data = (await res.json()) as { files?: Array<{ id: string; name: string; modifiedTime: string; size?: string }> };
    const f = data.files?.[0];
    if (!f) return null;
    return {
      id: f.id,
      name: f.name,
      modifiedTime: f.modifiedTime,
      size: Number(f.size || 0),
    };
  }

  async function downloadFileFromDrive(
    fileId: string,
    accessToken: string,
  ): Promise<Uint8Array> {
    if (isMockToken(accessToken)) return new Uint8Array(0);
    const res = await fetch(`${DRIVE_API_BASE}/${fileId}?alt=media`, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    checkResponseOk(res, `Download File ${fileId}`);
    const buf = await res.arrayBuffer();
    return new Uint8Array(buf);
  }

  async function uploadFileToDrive(
    folderId: string,
    filename: string,
    content: Uint8Array | string,
    mimeType: string,
    accessToken: string,
    existingFileId?: string,
  ): Promise<string> {
    if (isMockToken(accessToken)) return existingFileId || `mock_file_${filename}`;

    const boundary = '-------client_sync_boundary_314159';
    const metadata = existingFileId
      ? { name: filename }
      : { name: filename, parents: [folderId] };

    const bodyBytes =
      typeof content === 'string' ? new TextEncoder().encode(content) : content;

    const headerStr =
      `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n` +
      `${JSON.stringify(metadata)}\r\n` +
      `--${boundary}\r\nContent-Type: ${mimeType}\r\n\r\n`;
    const footerStr = `\r\n--${boundary}--`;

    const headerBytes = new TextEncoder().encode(headerStr);
    const footerBytes = new TextEncoder().encode(footerStr);
    const multipart = new Uint8Array(
      headerBytes.byteLength + bodyBytes.byteLength + footerBytes.byteLength,
    );
    multipart.set(headerBytes, 0);
    multipart.set(bodyBytes, headerBytes.byteLength);
    multipart.set(footerBytes, headerBytes.byteLength + bodyBytes.byteLength);

    const method = existingFileId ? 'PATCH' : 'POST';
    const url = existingFileId
      ? `${UPLOAD_API_BASE}/${existingFileId}?uploadType=multipart`
      : `${UPLOAD_API_BASE}?uploadType=multipart`;

    const res = await fetch(url, {
      method,
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': `multipart/related; boundary=${boundary}`,
      },
      body: multipart,
    });
    checkResponseOk(res, `Upload File ${filename}`);
    const data = (await res.json()) as { id: string };
    return data.id;
  }

  async function ensureDeltaAppFolders(accessToken: string) {
    const dataFolderId = await findOrCreateDriveFolder(constants.DIR_DATA, null, accessToken);
    const deltasFolderId = await findOrCreateDriveFolder(constants.DIR_DELTAS, dataFolderId, accessToken);
    const archiveFolderId = await findOrCreateDriveFolder(constants.DIR_ARCHIVE, dataFolderId, accessToken);
    const backupsFolderId = await findOrCreateDriveFolder(constants.DIR_BACKUPS, dataFolderId, accessToken);
    return { dataFolderId, deltasFolderId, archiveFolderId, backupsFolderId };
  }

  async function readManifest(
    folderId: string,
    accessToken: string,
  ): Promise<IManifest | null> {
    const meta = await findRemoteDatabase(
      folderId,
      constants.FILE_DRIVE_MANIFEST_JSON,
      accessToken,
    );
    if (!meta) return null;
    const bytes = await downloadFileFromDrive(meta.id, accessToken);
    if (bytes.byteLength === 0) return null;
    try {
      return JSON.parse(new TextDecoder().decode(bytes)) as IManifest;
    } catch {
      return null;
    }
  }

  async function writeManifest(
    folderId: string,
    manifest: IManifest,
    accessToken: string,
  ): Promise<void> {
    const existing = await findRemoteDatabase(
      folderId,
      constants.FILE_DRIVE_MANIFEST_JSON,
      accessToken,
    );
    await uploadFileToDrive(
      folderId,
      constants.FILE_DRIVE_MANIFEST_JSON,
      JSON.stringify(manifest, null, 2),
      'application/json',
      accessToken,
      existing?.id,
    );
  }

  async function uploadDeltaLog(
    deltasFolderId: string,
    delta: IDeltaLog,
    accessToken: string,
  ): Promise<string> {
    const filename = generateDeltaFilename(delta);
    return uploadFileToDrive(
      deltasFolderId,
      filename,
      JSON.stringify(delta),
      'application/json',
      accessToken,
    );
  }

  async function fetchRemoteDeltas(
    deltasFolderId: string,
    accessToken: string,
    appliedSet?: Set<string>,
  ): Promise<Array<IDeltaLog & { _driveFileId?: string; _driveFileName?: string }>> {
    if (isMockToken(accessToken)) return [];

    const q = `'${deltasFolderId}' in parents and trashed = false`;
    const files: Array<{ id: string; name: string }> = [];
    let pageToken: string | undefined;
    do {
      const pageParam = pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : '';
      const url = `${DRIVE_API_BASE}?q=${encodeURIComponent(q)}&fields=nextPageToken,files(id,name,modifiedTime)&pageSize=200&orderBy=name${pageParam}`;
      const res = await fetch(url, {
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      checkResponseOk(res, 'List Remote Deltas');
      const data = (await res.json()) as {
        nextPageToken?: string;
        files?: Array<{ id: string; name: string }>;
      };
      for (const f of data.files ?? []) {
        if (f.name.endsWith('.json')) files.push(f);
      }
      pageToken = data.nextPageToken;
    } while (pageToken);

    const deltas: Array<IDeltaLog & { _driveFileId?: string; _driveFileName?: string }> = [];
    for (const file of files) {
      if (appliedSet && (appliedSet.has(file.id) || appliedSet.has(file.name))) {
        continue;
      }
      try {
        const bytes = await downloadFileFromDrive(file.id, accessToken);
        const parsed = JSON.parse(new TextDecoder().decode(bytes)) as IDeltaLog;
        if (parsed && parsed.id && parsed.table && parsed.action) {
          deltas.push({ ...parsed, _driveFileId: file.id, _driveFileName: file.name });
        }
      } catch (e) {
        console.warn(`[client-sync] Skipping unreadable Drive delta ${file.name}:`, e);
      }
    }
    return deltas;
  }

  function isCompactionRequired(
    manifest: IManifest | null,
    activeDeltaCount: number,
  ): boolean {
    if (activeDeltaCount >= COMPACTION_CONFIG.MAX_DELTA_FILE_COUNT) return true;
    if (!manifest?.last_compacted_at) return false;
    const elapsedDays =
      (Date.now() - new Date(manifest.last_compacted_at).getTime()) / (24 * 60 * 60 * 1000);
    return activeDeltaCount > 0 && elapsedDays >= COMPACTION_CONFIG.MAX_DAYS_INTERVAL;
  }

  async function publishInitialDriveMaster(
    dataFolderId: string,
    accessToken: string,
  ): Promise<void> {
    const bytes = engine.exportDatabaseBuffer('drive');
    const existing = await findRemoteDatabase(
      dataFolderId,
      constants.FILE_DRIVE_MASTER_SQLITE,
      accessToken,
    );
    await uploadFileToDrive(
      dataFolderId,
      constants.FILE_DRIVE_MASTER_SQLITE,
      bytes,
      'application/x-sqlite3',
      accessToken,
      existing?.id,
    );
    const now = new Date().toISOString();
    await writeManifest(
      dataFolderId,
      {
        last_compacted_at: now,
        master_db_version: 1,
        active_deltas_count: 0,
        updated_at: now,
      },
      accessToken,
    );
  }

  async function compactRemoteDeltas(
    dataFolderId: string,
    deltasFolderId: string,
    archiveFolderId: string,
    accessToken: string,
  ): Promise<ICompactionResult> {
    if (isMockToken(accessToken)) return { deletedCount: 0 };

    const manifest = await readManifest(dataFolderId, accessToken);
    const myClientId = engine.getClientId();
    if (
      manifest?.is_compacting &&
      manifest.compacting_client_id &&
      manifest.compacting_client_id !== myClientId &&
      manifest.lease_expires_at &&
      new Date(manifest.lease_expires_at).getTime() > Date.now()
    ) {
      return { deletedCount: 0, yielded: true };
    }

    const now = new Date().toISOString();
    const leaseExpires = new Date(
      Date.now() + COMPACTION_CONFIG.COMPACTION_LEASE_DURATION_MS,
    ).toISOString();

    await writeManifest(
      dataFolderId,
      {
        last_compacted_at: manifest?.last_compacted_at || now,
        master_db_version: manifest?.master_db_version || 1,
        active_deltas_count: manifest?.active_deltas_count || 0,
        updated_at: now,
        is_compacting: true,
        compacting_client_id: myClientId,
        lease_expires_at: leaseExpires,
      },
      accessToken,
    );

    const bytes = engine.exportDatabaseBuffer('drive');
    const existingMaster = await findRemoteDatabase(
      dataFolderId,
      constants.FILE_DRIVE_MASTER_SQLITE,
      accessToken,
    );
    await uploadFileToDrive(
      dataFolderId,
      constants.FILE_DRIVE_MASTER_SQLITE,
      bytes,
      'application/x-sqlite3',
      accessToken,
      existingMaster?.id,
    );

    const q = `'${deltasFolderId}' in parents and trashed = false`;
    const listRes = await fetch(
      `${DRIVE_API_BASE}?q=${encodeURIComponent(q)}&fields=files(id,name)&pageSize=200`,
      { headers: { Authorization: `Bearer ${accessToken}` } },
    );
    checkResponseOk(listRes, 'List Deltas for Compaction');
    const listData = (await listRes.json()) as { files?: Array<{ id: string; name: string }> };
    const files = (listData.files ?? []).filter((f) => f.name.endsWith('.json'));

    let archivedCount = 0;
    for (const f of files) {
      const ts = parseDeltaTimestampFromFilename(f.name);
      if (ts !== null && ts > 0 && Date.now() - ts < 5000) continue;
      await fetch(
        `${DRIVE_API_BASE}/${f.id}?addParents=${archiveFolderId}&removeParents=${deltasFolderId}`,
        {
          method: 'PATCH',
          headers: { Authorization: `Bearer ${accessToken}` },
        },
      );
      archivedCount++;
    }

    const doneAt = new Date().toISOString();
    await writeManifest(
      dataFolderId,
      {
        last_compacted_at: doneAt,
        master_db_version: (manifest?.master_db_version || 1) + 1,
        active_deltas_count: 0,
        updated_at: doneAt,
        is_compacting: false,
        compacting_client_id: null,
        lease_expires_at: null,
      },
      accessToken,
    );

    return { deletedCount: archivedCount };
  }

  return {
    findDriveFolder,
    findOrCreateDriveFolder,
    findRemoteDatabase,
    downloadFileFromDrive,
    uploadFileToDrive,
    ensureDeltaAppFolders,
    readManifest,
    writeManifest,
    uploadDeltaLog,
    fetchRemoteDeltas,
    isCompactionRequired,
    publishInitialDriveMaster,
    compactRemoteDeltas,
  };
}
