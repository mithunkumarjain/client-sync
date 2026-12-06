import type { SyncProviderChannel } from '../types/index.js';

export type SyncStatusStateV2 =
  | 'DISCONNECTED'
  | 'CONNECTING'
  | 'SYNCED'
  | 'SYNCING'
  | 'STALE_WARNING'
  | 'OFFLINE'
  | 'ERROR';

export type DeltaActionType = 'UPSERT' | 'DELETE';

export interface IDeltaPayload {
  id: string;
  [key: string]: unknown;
}

export interface IDeltaLog {
  id: string;
  client_id: string;
  timestamp: string;
  action: DeltaActionType;
  table: string;
  data: IDeltaPayload;
}

export interface ITombstoneRecord {
  entity_type: string;
  entity_id: string;
  deleted_at: string;
}

export interface IManifest {
  last_compacted_at: string;
  master_db_version: number;
  active_deltas_count: number;
  updated_at: string;
  is_compacting?: boolean;
  compacting_client_id?: string | null;
  lease_expires_at?: string | null;
}

export interface IStaleMutationWarning {
  staleCount: number;
  oldestTimestamp: string;
  pendingDeltas: IDeltaLog[];
}

export interface ICompactionResult {
  deletedCount: number;
  yielded?: boolean;
}

export type SyncDestinationId = 'local' | 'drive' | 'dropbox' | 'onedrive' | (string & {});

export type UnifiedSyncStatus =
  | 'OFF'
  | 'CONNECTING'
  | 'SYNCED'
  | 'SYNCING'
  | 'NEEDS_PERMISSION'
  | 'FOLDER_MISSING'
  | 'OFFLINE'
  | 'ERROR';

export interface ISyncDestination {
  id: SyncDestinationId;
  displayName: string;
  isEnabled: boolean;
  status: UnifiedSyncStatus;
  isSyncing?: boolean;
  pendingCount: number;
  lastError?: string | null;
  detailsText?: string;
  connect: () => Promise<void> | void;
  disconnect: () => Promise<void> | void;
  syncNow?: () => Promise<void> | void;
}

export interface IUnifiedSyncDestinations {
  destinations: ISyncDestination[];
  local: ISyncDestination;
  drive: ISyncDestination;
  activeCount: number;
  totalPendingCount: number;
  isAllSynced: boolean;
  hasAnyActiveSync: boolean;
  isOnline: boolean;
  overallStatus:
    | 'all-synced'
    | 'partial-synced'
    | 'needs-permission'
    | 'offline'
    | 'error'
    | 'off';
}

export interface ISyncProviderAdapter {
  readonly id: SyncDestinationId | string;
  readonly channel: SyncProviderChannel;
  readonly displayName: string;
  readonly isEnabled: boolean;
  readonly status: UnifiedSyncStatus;
  readonly isSyncing: boolean;
  readonly pendingCount: number;
  readonly detailsText?: string;
  readonly lastError?: string | null;

  pushPendingDeltas(): Promise<void>;
  pullRemoteDeltas(): Promise<void>;
  connect(options?: unknown): Promise<void> | void;
  disconnect(): Promise<void> | void;
}

export type SafeSyncSnapshotType = 'pre_sync' | 'daily_milestone' | 'pre_restore' | 'manual';

export interface ISafeSyncSnapshotMetadata {
  filename: string;
  type: SafeSyncSnapshotType;
  dateStr: string;
  timestampMs: number;
  transactionCount: number;
  categoryCount: number;
  fileSizeBytes: number;
  contentDigest: string;
  driveFileId?: string;
}

export interface IVaultManifest {
  version: 1;
  updated_at: string;
  snapshots: ISafeSyncSnapshotMetadata[];
}

export interface ISafeSyncVaultService {
  capturePreSyncSnapshot(dbBuffer?: Uint8Array): Promise<string>;
  captureDailyMilestoneIfMissing(dbBuffer?: Uint8Array): Promise<boolean>;
  capturePreRestoreInsurance(dbBuffer?: Uint8Array): Promise<string>;
  captureManualSnapshot(dbBuffer?: Uint8Array): Promise<string>;
  listSnapshots(): Promise<ISafeSyncSnapshotMetadata[]>;
  restoreSnapshot(filename: string): Promise<boolean>;
  deleteSnapshot(filename: string): Promise<boolean>;
  pruneHistoricalSnapshots(): Promise<{ prunedCount: number }>;
  mirrorMissingSnapshotsToConnectedDestinations?(): Promise<number>;
}

export interface IVaultStorageAdapter {
  readonly id: string;
  readonly displayName: string;
  isAvailable(): boolean;
  writeSnapshot(
    filename: string,
    buffer: Uint8Array,
    metadata: ISafeSyncSnapshotMetadata,
  ): Promise<string>;
  readSnapshot(identifier: string): Promise<Uint8Array | null>;
  listSnapshots(): Promise<ISafeSyncSnapshotMetadata[]>;
  pruneSnapshots(maxSnapshots?: number): Promise<number>;
  deleteSnapshot?(filename: string): Promise<boolean>;
  reconcileDuplicates?(): Promise<number>;
}

export interface IVaultStatusState {
  isBackingUp: boolean;
  isLocalBackingUp: boolean;
  isDriveBackingUp: boolean;
  localLastSnapshotDate?: string | null;
  driveLastSnapshotDate?: string | null;
}

export type DivergenceStatus =
  | 'IN_SYNC'
  | 'FAST_PULL'
  | 'CLEAN_PUSH'
  | 'AUTO_MERGEABLE'
  | 'CONFLICT_REVIEW_NEEDED';

export interface IFieldConflict {
  fieldName: string;
  fieldLabel: string;
  localValue: any;
  remoteValue: any;
  localDisplayValue?: string;
  remoteDisplayValue?: string;
}

export interface IRecordConflict {
  table: string;
  recordId: string;
  displayTitle: string;
  localTitle?: string;
  remoteTitle?: string;
  dateStr?: string;
  localDateStr?: string;
  remoteDateStr?: string;
  amount?: number;
  localAmount?: number;
  remoteAmount?: number;
  accountName?: string;
  currency?: string;
  conflicts: IFieldConflict[];
  localData: Record<string, any>;
  remoteData: Record<string, any>;
}

export interface IConflictReviewPayload {
  provider: 'local' | 'drive';
  conflicts: IRecordConflict[];
  autoMergeableDeltas: IDeltaLog[];
  safeRemoteDeltas: IDeltaLog[];
  localOnlyDeltas: IDeltaLog[];
  onResolveComplete: () => Promise<void>;
}

export interface ITokenSession {
  accessToken: string;
  expiresAtMs: number;
  userEmail: string;
}
