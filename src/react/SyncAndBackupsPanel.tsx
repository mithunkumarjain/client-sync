import React, { useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  Cloud,
  Download,
  Folder,
  FolderEdit,
  HardDrive,
  Plus,
  RefreshCw,
  RotateCcw,
} from 'lucide-react';
import {
  VAULT_CONFIG,
  type ISafeSyncSnapshotMetadata,
  type UnifiedSyncStatus,
} from '../providers/index.js';
import { useClientSync } from './ClientSyncContext.js';

export interface SyncAndBackupsPanelProps {
  privacySection?: React.ReactNode;
}

function triggerSqliteDownload(filename: string, buffer: Uint8Array): void {
  const blob = new Blob([buffer as unknown as BlobPart], {
    type: 'application/x-sqlite3',
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

function formatSnapshotTypeLabel(type: ISafeSyncSnapshotMetadata['type']): string {
  switch (type) {
    case 'pre_sync':
      return 'Pre-Sync Safety Net';
    case 'pre_restore':
      return 'Pre-Restore Undo';
    case 'daily_milestone':
      return 'Daily Backup';
    case 'manual':
      return 'Manual Backup';
    default:
      return type;
  }
}

function formatEntityCounts(entityCounts?: Record<string, number>): string {
  if (!entityCounts) return '—';
  const entries = Object.entries(entityCounts);
  if (entries.length === 0) return '—';
  return entries.map(([key, count]) => `${count} ${key}`).join(' · ');
}

function statusBadgeStyle(status: UnifiedSyncStatus): React.CSSProperties {
  const isSuccess = status === 'SYNCED';
  const isWarn = status === 'NEEDS_PERMISSION' || status === 'SYNCING' || status === 'CONNECTING';
  const isErr = status === 'ERROR';
  return {
    fontSize: '11px',
    fontWeight: 600,
    padding: '2px 8px',
    borderRadius: '9999px',
    color: isSuccess
      ? 'var(--success, #15803d)'
      : isErr
        ? 'var(--danger, #dc2626)'
        : isWarn
          ? 'var(--warning, #d97706)'
          : 'var(--text-muted, #71717a)',
    background: isSuccess
      ? 'var(--success-bg, rgba(21, 128, 61, 0.12))'
      : isErr
        ? 'var(--danger-bg, rgba(220, 38, 38, 0.12))'
        : isWarn
          ? 'var(--warning-bg, rgba(217, 119, 6, 0.14))'
          : 'var(--bg-subtle, #f4f4f5)',
  };
}

export function SyncAndBackupsPanel({ privacySection }: SyncAndBackupsPanelProps) {
  const sync = useClientSync();
  const [diagOpen, setDiagOpen] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [pendingRestore, setPendingRestore] = useState<ISafeSyncSnapshotMetadata | null>(null);

  const totalBytes = sync.snapshots.reduce(
    (sum, s) => sum + Number(s.fileSizeBytes || 0),
    0,
  );
  const usedMb = (totalBytes / (1024 * 1024)).toFixed(1);
  const capMb = (VAULT_CONFIG.MAX_STORAGE_CAP_BYTES / (1024 * 1024)).toFixed(0);
  const percentUsed = Math.min(
    100,
    Math.round((totalBytes / VAULT_CONFIG.MAX_STORAGE_CAP_BYTES) * 100),
  );

  const cardStyle: React.CSSProperties = {
    border: '1px solid var(--border-color, #e4e4e7)',
    borderRadius: '10px',
    background: 'var(--bg-card, #ffffff)',
    padding: '16px',
    display: 'flex',
    flexDirection: 'column',
    gap: '12px',
  };

  const handleManualBackup = async () => {
    setBusyAction('manual');
    setStatusMessage(null);
    try {
      const res = await sync.createManualBackup();
      setStatusMessage(
        res.status === 'already_exists'
          ? `Already backed up (${res.filename}).`
          : `Created manual backup: ${res.filename}`,
      );
    } finally {
      setBusyAction(null);
    }
  };

  const handleConfirmRestore = async () => {
    if (!pendingRestore) return;
    setBusyAction(`restore:${pendingRestore.filename}`);
    try {
      const res = await sync.restoreBackup(pendingRestore.filename);
      setPendingRestore(null);
      if (res.restored) {
        setStatusMessage(
          res.undoFilename
            ? `Restored backup. Pre-restore safety copy: ${res.undoFilename}`
            : 'Backup restored.',
        );
      }
    } finally {
      setBusyAction(null);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
      <div style={cardStyle}>
        <div>
          <strong style={{ fontSize: '15px' }}>Sync &amp; Storage Settings</strong>
          <div style={{ fontSize: '12px', color: 'var(--text-muted, #71717a)', marginTop: '2px' }}>
            Dual-provider delta sync (Local Folder + Google Drive) with SQLite WASM / OPFS persistence.
          </div>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
          <div
            style={{
              border: '1px solid var(--border-color, #e4e4e7)',
              borderRadius: '8px',
              padding: '12px',
              display: 'flex',
              flexDirection: 'column',
              gap: '8px',
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <Folder size={16} />
                <strong style={{ fontSize: '13px' }}>Local Filesystem Sync</strong>
                <span style={statusBadgeStyle(sync.localStatus)}>{sync.localStatus}</span>
              </div>
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', fontSize: '12px', cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={sync.localEnabled}
                  onChange={(e) => void sync.setLocalSyncEnabled(e.target.checked)}
                />
                Enabled
              </label>
            </div>
            <div style={{ fontSize: '12px', color: 'var(--text-secondary, #52525b)', display: 'flex', flexWrap: 'wrap', gap: '12px' }}>
              <span>Folder: {sync.localFolderName || 'Not connected'}</span>
              <span>Last sync: {sync.lastLocalSyncAt || 'Never'}</span>
            </div>
            <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
              <button type="button" onClick={() => void sync.changeLocalFolder()}>
                <FolderEdit size={12} style={{ marginRight: '4px' }} />
                {sync.localFolderName ? 'Change Folder' : 'Select Folder'}
              </button>
              {sync.localEnabled && (
                <button type="button" onClick={() => void sync.syncLocalNow()}>
                  <RefreshCw size={12} style={{ marginRight: '4px' }} />
                  Sync Now
                </button>
              )}
              {sync.localEnabled && (
                <button type="button" onClick={() => void sync.disconnectLocal()}>
                  Disconnect
                </button>
              )}
            </div>
          </div>

          <div
            style={{
              border: '1px solid var(--border-color, #e4e4e7)',
              borderRadius: '8px',
              padding: '12px',
              display: 'flex',
              flexDirection: 'column',
              gap: '8px',
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <Cloud size={16} />
                <strong style={{ fontSize: '13px' }}>Google Drive Sync</strong>
                <span style={statusBadgeStyle(sync.driveStatus)}>{sync.driveStatus}</span>
              </div>
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', fontSize: '12px', cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={sync.driveEnabled}
                  onChange={(e) => void sync.setDriveSyncEnabled(e.target.checked)}
                />
                Enabled
              </label>
            </div>
            <div style={{ fontSize: '12px', color: 'var(--text-secondary, #52525b)', display: 'flex', flexWrap: 'wrap', gap: '12px' }}>
              <span>Account: {sync.driveEmail || 'Not connected'}</span>
              <span>Last sync: {sync.lastDriveSyncAt || 'Never'}</span>
            </div>
            <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
              {sync.driveEnabled && (
                <button type="button" onClick={() => void sync.syncDriveNow()}>
                  <RefreshCw size={12} style={{ marginRight: '4px' }} />
                  Sync Now
                </button>
              )}
              {sync.driveEnabled ? (
                <button type="button" onClick={() => sync.disconnectDrive()}>
                  Disconnect
                </button>
              ) : (
                <button type="button" onClick={() => void sync.connectDrive()}>
                  Connect Google Drive
                </button>
              )}
            </div>
          </div>
        </div>

        <div>
          <button
            type="button"
            onClick={() => setDiagOpen((p) => !p)}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '6px',
              background: 'transparent',
              border: 'none',
              color: 'var(--text-secondary, #52525b)',
              fontSize: '12px',
              fontWeight: 600,
              cursor: 'pointer',
              padding: 0,
            }}
          >
            {diagOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
            Sync diagnostics
          </button>
          {diagOpen && (
            <pre
              style={{
                marginTop: '8px',
                padding: '10px',
                borderRadius: '8px',
                background: 'var(--bg-subtle, #f4f4f5)',
                fontSize: '11px',
                overflowX: 'auto',
              }}
            >
              {sync.getDiagnosticSummary()}
            </pre>
          )}
        </div>
      </div>

      {privacySection}

      <div style={cardStyle}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
          <div>
            <strong style={{ fontSize: '15px' }}>Historic Backups</strong>
            <div style={{ fontSize: '12px', color: 'var(--text-muted, #71717a)' }}>
              Storage Used: {usedMb} MB / {capMb} MB Cap ({percentUsed}%)
            </div>
          </div>
          <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
            <button
              type="button"
              disabled={busyAction === 'manual'}
              onClick={() => void handleManualBackup()}
            >
              <Plus size={13} style={{ marginRight: '4px' }} />
              Create Manual Backup
            </button>
            <button type="button" onClick={() => sync.downloadRawDatabase()}>
              <HardDrive size={13} style={{ marginRight: '4px' }} />
              Download Raw Database (.sqlite)
            </button>
            <button
              type="button"
              aria-label="Refresh backups"
              onClick={() => void sync.loadSnapshots()}
            >
              <RefreshCw size={13} />
            </button>
          </div>
        </div>

        {statusMessage && (
          <div style={{ fontSize: '12px', color: 'var(--primary, #2563eb)' }}>
            {statusMessage}
          </div>
        )}

        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '12px' }}>
          <thead>
            <tr style={{ textAlign: 'left', borderBottom: '1px solid var(--border-color, #e4e4e7)' }}>
              <th style={{ padding: '6px 4px' }}>Type</th>
              <th style={{ padding: '6px 4px' }}>Date / Backup</th>
              <th style={{ padding: '6px 4px' }}>State</th>
              <th style={{ padding: '6px 4px' }}>Actions</th>
            </tr>
          </thead>
          <tbody>
            {sync.snapshots.length === 0 ? (
              <tr>
                <td colSpan={4} style={{ padding: '12px 4px', color: 'var(--text-muted, #71717a)' }}>
                  {sync.snapshotsLoading ? 'Loading backups...' : 'No backups captured yet.'}
                </td>
              </tr>
            ) : (
              sync.snapshots.map((snap) => (
                <tr
                  key={snap.filename}
                  style={{ borderBottom: '1px solid var(--border-color, #f4f4f5)' }}
                >
                  <td style={{ padding: '8px 4px' }}>{formatSnapshotTypeLabel(snap.type)}</td>
                  <td style={{ padding: '8px 4px' }}>
                    {snap.dateStr} · {(snap.fileSizeBytes / (1024 * 1024)).toFixed(2)} MB
                  </td>
                  <td style={{ padding: '8px 4px' }}>{formatEntityCounts(snap.entityCounts)}</td>
                  <td style={{ padding: '8px 4px', display: 'flex', gap: '6px' }}>
                    <button type="button" onClick={() => setPendingRestore(snap)}>
                      <RotateCcw size={12} style={{ marginRight: '4px' }} />
                      Restore
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        void sync.readSnapshotBuffer(snap.filename).then((buf) => {
                          if (buf) triggerSqliteDownload(snap.filename, buf);
                        });
                      }}
                    >
                      <Download size={12} style={{ marginRight: '4px' }} />
                      Save .sqlite
                    </button>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {pendingRestore && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(0,0,0,0.45)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 100,
          }}
        >
          <div style={{ ...cardStyle, maxWidth: '420px', width: '90%' }}>
            <strong>Confirm Backup Restore</strong>
            <div style={{ fontSize: '12px', color: 'var(--text-secondary, #52525b)' }}>
              Restore backup from <strong>{pendingRestore.dateStr}</strong>? A Pre-Restore Undo
              backup of your current state will be captured automatically.
            </div>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px' }}>
              <button type="button" onClick={() => setPendingRestore(null)}>
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void handleConfirmRestore()}
                style={{
                  background: 'var(--primary, #2563eb)',
                  color: 'var(--primary-text, #ffffff)',
                  border: 'none',
                  padding: '6px 12px',
                  borderRadius: '6px',
                }}
              >
                Restore Backup
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
