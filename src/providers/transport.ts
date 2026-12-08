import type { SyncProviderChannel } from '../types/index.js';
import type { ICompactionResult, IDeltaLog } from './types.js';

export interface IRemoteDeltaEntry {
  delta: IDeltaLog;
  trackingTokens: string[];
}

export interface ISyncTransport {
  readonly channel: SyncProviderChannel;
  readonly appliedDeltasStorageKey: string;
  readMasterBaseline(): Promise<Uint8Array | null>;
  writeMasterBaseline(bytes: Uint8Array): Promise<void>;
  listRemoteDeltas(appliedSet: Set<string>): Promise<IRemoteDeltaEntry[]>;
  pushDelta(delta: IDeltaLog): Promise<string[]>;
  shouldCompact?(activeDeltaCount: number): Promise<boolean>;
  compact?(): Promise<ICompactionResult>;
}

export interface ILocalTransportLike {
  readLocalBaseline(folder: any): Promise<{ dataset_id?: string } | null>;
  publishInitialLocalBaseline(folder: any): Promise<any>;
  writeLocalDeltaLog(folder: any, delta: IDeltaLog): Promise<void>;
  compactLocalDeltas(folder: any): Promise<ICompactionResult>;
  isLocalCompactionRequired(baseline: any, deltaCount: number): boolean;
}

export interface IDriveFolders {
  dataFolderId: string;
  deltasFolderId: string;
  backupsFolderId: string;
  archiveFolderId: string;
}

export interface IDriveTransportLike {
  findRemoteDatabase(
    folderId: string,
    filename: string,
    accessToken: string,
  ): Promise<{ id: string } | null>;
  downloadFileFromDrive(fileId: string, accessToken: string): Promise<Uint8Array>;
  publishInitialDriveMaster(
    dataFolderId: string,
    accessToken: string,
  ): Promise<void>;
  fetchRemoteDeltas(
    deltasFolderId: string,
    accessToken: string,
    appliedSet?: Set<string>,
  ): Promise<Array<IDeltaLog & { _driveFileId?: string; _driveFileName?: string }>>;
  uploadDeltaLog(
    deltasFolderId: string,
    delta: IDeltaLog,
    accessToken: string,
  ): Promise<string>;
  readManifest(dataFolderId: string, accessToken: string): Promise<any>;
  isCompactionRequired(manifest: any, activeDeltaCount: number): boolean;
  compactRemoteDeltas(
    dataFolderId: string,
    deltasFolderId: string,
    archiveFolderId: string,
    accessToken: string,
  ): Promise<ICompactionResult>;
}

export function createDriveSyncTransport(
  gdriveTransport: IDriveTransportLike,
  folders: IDriveFolders,
  accessToken: string,
  masterFilename: string,
  appliedDeltasStorageKey: string,
): ISyncTransport {
  return {
    channel: 'drive',
    appliedDeltasStorageKey,
    async readMasterBaseline() {
      const existing = await gdriveTransport.findRemoteDatabase(
        folders.dataFolderId,
        masterFilename,
        accessToken,
      );
      if (!existing) return null;
      return gdriveTransport.downloadFileFromDrive(existing.id, accessToken);
    },
    async writeMasterBaseline() {
      await gdriveTransport.publishInitialDriveMaster(folders.dataFolderId, accessToken);
    },
    async listRemoteDeltas(appliedSet) {
      const remote = await gdriveTransport.fetchRemoteDeltas(
        folders.deltasFolderId,
        accessToken,
        appliedSet,
      );
      return remote.map((d) => {
        const tokens = [d.id];
        if (d._driveFileId) tokens.push(d._driveFileId);
        if (d._driveFileName) tokens.push(d._driveFileName);
        return { delta: d, trackingTokens: tokens };
      });
    },
    async pushDelta(delta) {
      const fileId = await gdriveTransport.uploadDeltaLog(
        folders.deltasFolderId,
        delta,
        accessToken,
      );
      return [fileId, delta.id];
    },
    async shouldCompact(activeDeltaCount) {
      const manifest = await gdriveTransport.readManifest(
        folders.dataFolderId,
        accessToken,
      );
      return gdriveTransport.isCompactionRequired(manifest, activeDeltaCount);
    },
    async compact() {
      return gdriveTransport.compactRemoteDeltas(
        folders.dataFolderId,
        folders.deltasFolderId,
        folders.archiveFolderId,
        accessToken,
      );
    },
  };
}
