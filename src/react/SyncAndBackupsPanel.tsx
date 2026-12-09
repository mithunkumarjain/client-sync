import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  Cloud,
  Download,
  Folder,
  FolderEdit,
  HardDrive,
  HelpCircle,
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

function snapshotTypeBadgeStyle(type: ISafeSyncSnapshotMetadata['type']): React.CSSProperties {
  const isDaily = type === 'daily_milestone';
  const isManual = type === 'manual';
  return {
    display: 'inline-block',
    fontSize: '11px',
    fontWeight: 600,
    padding: '2px 8px',
    borderRadius: '9999px',
    color: isDaily
      ? 'var(--success, #15803d)'
      : isManual
        ? 'var(--primary, #2563eb)'
        : 'var(--text-secondary, #52525b)',
    background: isDaily
      ? 'var(--success-bg, rgba(21, 128, 61, 0.12))'
      : isManual
        ? 'var(--primary-soft, rgba(37, 99, 235, 0.12))'
        : 'var(--bg-subtle, #f4f4f5)',
  };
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

function formatTimestamp(iso: string | null): string {
  if (!iso) return 'Never';
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return iso;
  return parsed.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

const primaryBtnStyle: React.CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  gap: '6px',
  padding: '7px 12px',
  borderRadius: '7px',
  border: '1px solid transparent',
  background: 'var(--primary, #2563eb)',
  color: 'var(--primary-text, #ffffff)',
  fontSize: '12.5px',
  fontWeight: 600,
  cursor: 'pointer',
  lineHeight: 1.3,
};

const secondaryBtnStyle: React.CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  gap: '6px',
  padding: '7px 12px',
  borderRadius: '7px',
  border: '1px solid var(--border-color, #d4d4d8)',
  background: 'var(--bg-card, #ffffff)',
  color: 'var(--text-primary, #18181b)',
  fontSize: '12.5px',
  fontWeight: 500,
  cursor: 'pointer',
  lineHeight: 1.3,
};

const ghostBtnStyle: React.CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  gap: '6px',
  padding: '7px 10px',
  borderRadius: '7px',
  border: '1px solid var(--border-color, #e4e4e7)',
  background: 'transparent',
  color: 'var(--text-secondary, #52525b)',
  fontSize: '12.5px',
  fontWeight: 500,
  cursor: 'pointer',
  lineHeight: 1.3,
};

const chipMetaStyle: React.CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: '4px',
  padding: '2px 8px',
  borderRadius: '6px',
  background: 'var(--bg-subtle, #f4f4f5)',
  border: '1px solid var(--border-color, #e4e4e7)',
  color: 'var(--text-primary, #18181b)',
  fontSize: '11.5px',
  fontWeight: 500,
};

function ToggleSwitch({
  checked,
  label,
  onChange,
}: {
  checked: boolean;
  label: string;
  onChange: (next: boolean) => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
      style={{
        position: 'relative',
        width: '40px',
        height: '22px',
        borderRadius: '9999px',
        background: checked ? 'var(--primary, #2563eb)' : 'var(--border-color, #cbd5e1)',
        border: 'none',
        cursor: 'pointer',
        padding: 0,
        transition: 'background 0.2s ease',
        flexShrink: 0,
      }}
    >
      <span
        style={{
          position: 'absolute',
          top: '2px',
          left: checked ? '20px' : '2px',
          width: '18px',
          height: '18px',
          borderRadius: '50%',
          background: '#ffffff',
          boxShadow: '0 1px 3px rgba(0, 0, 0, 0.2)',
          transition: 'left 0.2s ease',
          display: 'block',
        }}
      />
    </button>
  );
}

export function SyncAndBackupsPanel({ privacySection }: SyncAndBackupsPanelProps) {
  const sync = useClientSync();
  const [diagOpen, setDiagOpen] = useState(false);
  const [showSystemSnapshots, setShowSystemSnapshots] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [pendingRestore, setPendingRestore] = useState<ISafeSyncSnapshotMetadata | null>(null);
  const [manageLocal, setManageLocal] = useState(false);
  const [manageDrive, setManageDrive] = useState(false);
  const folderNoteKey = `${sync.storagePrefix}:local_folder_note`;
  const [folderNote, setFolderNote] = useState<string>(() => {
    try {
      return typeof window !== 'undefined' ? window.localStorage.getItem(folderNoteKey) || '' : '';
    } catch {
      return '';
    }
  });
  const [editingNote, setEditingNote] = useState(false);
  const [noteDraft, setNoteDraft] = useState(folderNote);
  const [setupWizard, setSetupWizard] = useState<{
    provider: 'local' | 'drive';
    step: 1 | 2 | 3;
    connecting: boolean;
  } | null>(null);

  useEffect(() => {
    if (!setupWizard || setupWizard.step !== 2) return;
    const isConnected =
      setupWizard.provider === 'drive' ? sync.driveEnabled : sync.localEnabled;
    if (isConnected) {
      setSetupWizard((prev) => (prev ? { ...prev, step: 3, connecting: false } : null));
    }
  }, [setupWizard, sync.driveEnabled, sync.localEnabled]);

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
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
            <strong style={{ fontSize: '14px', color: 'var(--text-primary, #18181b)' }}>Sync &amp; Storage Settings</strong>
            {sync.helpUrls?.sync && (
              <a
                href={sync.helpUrls.sync}
                target="_blank"
                rel="noopener noreferrer"
                aria-label="Learn more about Sync & Storage Settings"
                title="Learn more about Sync & Storage Settings"
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  color: 'var(--text-muted, #71717a)',
                  textDecoration: 'none',
                }}
              >
                <HelpCircle size={14} />
              </a>
            )}
          </div>
          <div style={{ fontSize: '12.5px', color: 'var(--text-muted, #71717a)', marginTop: '2px' }}>
            Keep your data backed up and synced across devices.
          </div>
        </div>

        <div
          style={{
            border: '1px solid var(--border-color, #e4e4e7)',
            borderRadius: '10px',
            overflow: 'hidden',
          }}
        >
          {/* Row 1: Local Filesystem Sync */}
          <div style={{ padding: '12px 14px', display: 'flex', flexDirection: 'column', gap: '8px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '12px' }}>
              <div style={{ minWidth: '220px', flex: '1 1 260px' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                  <Folder size={15} />
                  <strong style={{ fontSize: '13px', color: 'var(--text-primary, #18181b)' }}>Local Filesystem Sync</strong>
                  <span style={statusBadgeStyle(sync.localStatus)}>
                    {sync.localStatus === 'NEEDS_PERMISSION'
                      ? 'PAUSED'
                      : sync.localStatus === 'OFF'
                        ? 'Not set up'
                        : sync.localStatus}
                  </span>
                </div>
                <div style={{ fontSize: '12.5px', color: 'var(--text-muted, #71717a)', marginTop: '2px', lineHeight: 1.45 }}>
                  {!sync.localEnabled ? (
                    'Keep a synced copy in a folder on this device.'
                  ) : (
                    <>
                      <span
                        title={`Selected folder: ${sync.localFolderName || 'Connected'} (browsers hide full disk path for privacy). Use Manage → Change Folder to switch.`}
                        style={{
                          textDecoration: 'underline dotted',
                          cursor: 'help',
                          fontWeight: 600,
                          color: 'var(--text-primary, #18181b)',
                        }}
                      >
                        {folderNote ? `${folderNote} / ` : ''}
                        {sync.localFolderName || 'Connected'}
                      </span>
                      {sync.localStatus === 'NEEDS_PERMISSION'
                        ? ' · Browser paused access after reload — click Resume Access (choose "Allow on every visit" if prompted).'
                        : ` · Last sync: ${formatTimestamp(sync.lastLocalSyncAt)}`}
                    </>
                  )}
                </div>
              </div>
              <div style={{ display: 'flex', gap: '6px', flexShrink: 0, alignItems: 'center' }}>
                {!sync.localEnabled ? (
                  <button
                    type="button"
                    style={primaryBtnStyle}
                    aria-label="Set Up Local Filesystem Sync"
                    onClick={() => setSetupWizard({ provider: 'local', step: 1, connecting: false })}
                  >
                    Set Up
                  </button>
                ) : sync.localStatus === 'NEEDS_PERMISSION' ? (
                  <>
                    <button
                      type="button"
                      style={primaryBtnStyle}
                      onClick={() => void sync.grantLocalPermission()}
                    >
                      Resume Access
                    </button>
                    <button
                      type="button"
                      style={ghostBtnStyle}
                      onClick={() => setManageLocal((p) => !p)}
                    >
                      Manage
                    </button>
                  </>
                ) : (
                  <>
                    <button type="button" style={secondaryBtnStyle} onClick={() => void sync.syncLocalNow()}>
                      <RefreshCw size={13} />
                      Sync Now
                    </button>
                    <button
                      type="button"
                      style={ghostBtnStyle}
                      onClick={() => setManageLocal((p) => !p)}
                    >
                      Manage
                    </button>
                  </>
                )}
              </div>
            </div>
            {sync.localEnabled && manageLocal && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', paddingTop: '8px', borderTop: '1px solid var(--border-color, #f4f4f5)' }}>
                <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    style={secondaryBtnStyle}
                    onClick={() => void sync.changeLocalFolder()}
                  >
                    <FolderEdit size={13} />
                    Change Folder
                  </button>
                  <button
                    type="button"
                    style={secondaryBtnStyle}
                    onClick={() => {
                      setNoteDraft(folderNote);
                      setEditingNote((p) => !p);
                    }}
                  >
                    Edit Location Note
                  </button>
                  <button
                    type="button"
                    style={ghostBtnStyle}
                    onClick={() => {
                      setManageLocal(false);
                      setEditingNote(false);
                      void sync.disconnectLocal();
                    }}
                  >
                    Disconnect
                  </button>
                </div>
                {editingNote && (
                  <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                    <input
                      type="text"
                      value={noteDraft}
                      onChange={(e) => setNoteDraft(e.target.value)}
                      placeholder="e.g. OneDrive, Desktop"
                      aria-label="Local folder location note"
                      style={{
                        padding: '5px 8px',
                        borderRadius: '6px',
                        border: '1px solid var(--border-color, #d4d4d8)',
                        background: 'var(--bg-card, #ffffff)',
                        color: 'var(--text-primary, #18181b)',
                        fontSize: '12px',
                        width: '180px',
                      }}
                    />
                    <button
                      type="button"
                      style={primaryBtnStyle}
                      onClick={() => {
                        const trimmed = noteDraft.trim();
                        setFolderNote(trimmed);
                        try {
                          if (typeof window !== 'undefined') {
                            if (trimmed) window.localStorage.setItem(folderNoteKey, trimmed);
                            else window.localStorage.removeItem(folderNoteKey);
                          }
                        } catch {
                          // ignore storage errors
                        }
                        setEditingNote(false);
                      }}
                    >
                      Save
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Row 2: Google Drive Sync */}
          <div
            style={{
              padding: '12px 14px',
              borderTop: '1px solid var(--border-color, #e4e4e7)',
              display: 'flex',
              flexDirection: 'column',
              gap: '8px',
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '12px' }}>
              <div style={{ minWidth: '220px', flex: '1 1 260px' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                  <Cloud size={15} />
                  <strong style={{ fontSize: '13px', color: 'var(--text-primary, #18181b)' }}>Google Drive Sync</strong>
                  <span style={statusBadgeStyle(sync.driveStatus)}>
                    {sync.driveStatus === 'OFF' ? 'Not set up' : sync.driveStatus}
                  </span>
                  {!sync.driveEnabled && (
                    <span
                      style={{
                        fontSize: '11px',
                        fontWeight: 600,
                        padding: '2px 8px',
                        borderRadius: '9999px',
                        color: 'var(--primary, #2563eb)',
                        background: 'var(--primary-soft, rgba(37, 99, 235, 0.10))',
                      }}
                    >
                      Recommended
                    </span>
                  )}
                </div>
                <div style={{ fontSize: '12.5px', color: 'var(--text-muted, #71717a)', marginTop: '2px', lineHeight: 1.45 }}>
                  {!sync.driveEnabled
                    ? 'Sync encrypted data to a private Google Drive app folder (no reload prompts).'
                    : `${sync.driveEmail || 'Connected'} · Last sync: ${formatTimestamp(sync.lastDriveSyncAt)}`}
                </div>
              </div>
              <div style={{ display: 'flex', gap: '6px', flexShrink: 0, alignItems: 'center' }}>
                {!sync.driveEnabled ? (
                  <button
                    type="button"
                    style={primaryBtnStyle}
                    aria-label="Connect Google Drive"
                    onClick={() => setSetupWizard({ provider: 'drive', step: 1, connecting: false })}
                  >
                    Set Up
                  </button>
                ) : (
                  <>
                    <button type="button" style={secondaryBtnStyle} onClick={() => void sync.syncDriveNow()}>
                      <RefreshCw size={13} />
                      Sync Now
                    </button>
                    <button
                      type="button"
                      style={ghostBtnStyle}
                      onClick={() => setManageDrive((p) => !p)}
                    >
                      Manage
                    </button>
                  </>
                )}
              </div>
            </div>
            {sync.driveEnabled && manageDrive && (
              <div style={{ display: 'flex', gap: '8px', paddingTop: '8px', borderTop: '1px solid var(--border-color, #f4f4f5)' }}>
                <button
                  type="button"
                  style={ghostBtnStyle}
                  onClick={() => {
                    setManageDrive(false);
                    sync.disconnectDrive();
                  }}
                >
                  Disconnect
                </button>
              </div>
            )}
          </div>
        </div>

        {sync.lastError && (
          <div
            role="alert"
            data-testid="sync-last-error"
            style={{
              padding: '8px 12px',
              borderRadius: '8px',
              border: '1px solid var(--danger-border, rgba(220, 38, 38, 0.35))',
              background: 'var(--danger-bg, rgba(220, 38, 38, 0.12))',
              color: 'var(--danger, #dc2626)',
              fontSize: '12px',
              fontWeight: 500,
              display: 'flex',
              alignItems: 'flex-start',
              gap: '8px',
            }}
          >
            <AlertTriangle size={14} style={{ flexShrink: 0, marginTop: '2px' }} />
            <span>{sync.lastError}</span>
          </div>
        )}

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
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '12px' }}>
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
              <strong style={{ fontSize: '14px', color: 'var(--text-primary, #18181b)' }}>Historic Backups</strong>
              {sync.helpUrls?.backups && (
                <a
                  href={sync.helpUrls.backups}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label="Learn more about Historic Backups"
                  title="Learn more about Historic Backups"
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    color: 'var(--text-muted, #71717a)',
                    textDecoration: 'none',
                  }}
                >
                  <HelpCircle size={14} />
                </a>
              )}
            </div>
            <div style={{ fontSize: '12.5px', color: 'var(--text-muted, #71717a)', marginTop: '2px' }}>
              {percentUsed >= 80
                ? `Storage nearly full: ${usedMb} MB / ${capMb} MB (${percentUsed}%)`
                : 'Automatic daily & manual safety copies'}
            </div>
          </div>
          <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
            <button
              type="button"
              style={primaryBtnStyle}
              disabled={busyAction === 'manual'}
              onClick={() => void handleManualBackup()}
            >
              <Plus size={13} />
              {busyAction === 'manual' ? 'Creating...' : 'Create Manual Backup'}
            </button>
            <button
              type="button"
              style={secondaryBtnStyle}
              title="Download raw SQLite database backup (.sqlite)"
              onClick={() => sync.downloadRawDatabase()}
            >
              <HardDrive size={13} />
              Export Backup File
            </button>
            <button
              type="button"
              style={ghostBtnStyle}
              aria-label="Refresh backups"
              onClick={() => void sync.loadSnapshots()}
            >
              <RefreshCw size={13} />
            </button>
          </div>
        </div>

        {statusMessage && (
          <div style={{ fontSize: '12.5px', color: 'var(--primary, #2563eb)', fontWeight: 500 }}>
            {statusMessage}
          </div>
        )}

        {(() => {
          const primarySnapshots = sync.snapshots.filter(
            (s) => s.type === 'daily_milestone' || s.type === 'manual',
          );
          const systemCount = sync.snapshots.length - primarySnapshots.length;
          const visibleSnapshots = showSystemSnapshots
            ? sync.snapshots
            : primarySnapshots.length > 0
              ? primarySnapshots
              : sync.snapshots;
          return (
            <>
              <div
                style={{
                  border: '1px solid var(--border-color, #e4e4e7)',
                  borderRadius: '10px',
                  overflow: 'hidden',
                }}
              >
                {visibleSnapshots.length === 0 ? (
                  <div style={{ padding: '16px', fontSize: '15px', color: 'var(--text-muted, #71717a)' }}>
                    {sync.snapshotsLoading ? 'Loading backups...' : 'No backups captured yet.'}
                  </div>
                ) : (
                  visibleSnapshots.map((snap, idx) => (
                    <div
                      key={snap.filename}
                      style={{
                        padding: '14px 16px',
                        borderTop: idx === 0 ? 'none' : '1px solid var(--border-color, #e4e4e7)',
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        flexWrap: 'wrap',
                        gap: '10px',
                      }}
                    >
                      <div style={{ minWidth: '200px', flex: '1 1 240px' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                          <span style={snapshotTypeBadgeStyle(snap.type)}>
                            {formatSnapshotTypeLabel(snap.type)}
                          </span>
                          <strong style={{ fontSize: '13px', color: 'var(--text-primary, #18181b)' }}>
                            {snap.dateStr}
                          </strong>
                          <span style={{ fontSize: '12px', color: 'var(--text-muted, #71717a)' }}>
                            {(snap.fileSizeBytes / (1024 * 1024)).toFixed(2)} MB
                          </span>
                        </div>
                        <div style={{ fontSize: '12.5px', color: 'var(--text-secondary, #52525b)', marginTop: '3px' }}>
                          {formatEntityCounts(snap.entityCounts)}
                        </div>
                      </div>
                      <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                        <button type="button" style={secondaryBtnStyle} onClick={() => setPendingRestore(snap)}>
                          <RotateCcw size={13} />
                          Restore
                        </button>
                        <button
                          type="button"
                          style={ghostBtnStyle}
                          onClick={() => {
                            void sync.readSnapshotBuffer(snap.filename).then((buf) => {
                              if (buf) triggerSqliteDownload(snap.filename, buf);
                            });
                          }}
                        >
                          <Download size={13} />
                          Save .sqlite
                        </button>
                      </div>
                    </div>
                  ))
                )}
              </div>
              {systemCount > 0 && (
                <div>
                  <button
                    type="button"
                    style={ghostBtnStyle}
                    onClick={() => setShowSystemSnapshots((p) => !p)}
                  >
                    {showSystemSnapshots
                      ? `Hide System Snapshots (${systemCount})`
                      : `Show System Snapshots (${systemCount})`}
                  </button>
                </div>
              )}
            </>
          );
        })()}
      </div>

      {setupWizard && (
        <div
          role="dialog"
          aria-modal="true"
          data-testid="sync-setup-wizard"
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
          <div style={{ ...cardStyle, maxWidth: '520px', width: '92%', padding: '24px', gap: '14px' }}>
            {setupWizard.step === 1 && (
              <>
                <div style={{ fontSize: '13.5px', fontWeight: 500, color: 'var(--text-muted, #71717a)' }}>
                  Step 1 of 3
                </div>
                <strong style={{ fontSize: '19px', color: 'var(--text-primary, #18181b)' }}>
                  {setupWizard.provider === 'drive'
                    ? 'Back up and sync with Google Drive'
                    : 'Sync to a folder on this computer'}
                </strong>
                <div style={{ fontSize: '15px', lineHeight: 1.55, color: 'var(--text-secondary, #52525b)' }}>
                  {setupWizard.provider === 'drive'
                    ? 'Your data stays on this device. Turning on Google Drive sync lets you access the same data on another browser or computer using a private app folder only this app can see.'
                    : 'Pick a folder on your device (such as iCloud, OneDrive, or Dropbox) to keep an automatic synced copy of your data.'}
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', paddingTop: '6px' }}>
                  <button type="button" style={secondaryBtnStyle} onClick={() => setSetupWizard(null)}>
                    Cancel
                  </button>
                  <button
                    type="button"
                    style={primaryBtnStyle}
                    onClick={() => setSetupWizard((prev) => (prev ? { ...prev, step: 2 } : null))}
                  >
                    Continue
                  </button>
                </div>
              </>
            )}

            {setupWizard.step === 2 && (
              <>
                <div style={{ fontSize: '13.5px', fontWeight: 500, color: 'var(--text-muted, #71717a)' }}>
                  Step 2 of 3
                </div>
                <strong style={{ fontSize: '19px', color: 'var(--text-primary, #18181b)' }}>
                  {setupWizard.provider === 'drive'
                    ? 'Sign in to your Google account'
                    : 'Choose a sync folder'}
                </strong>
                <div style={{ fontSize: '15px', lineHeight: 1.55, color: 'var(--text-secondary, #52525b)' }}>
                  {setupWizard.provider === 'drive'
                    ? 'A Google window will open asking you to allow access to your private app folder. We cannot see or edit any other files in your Drive.'
                    : 'Your browser will ask you to pick a subfolder and allow edit access.'}
                </div>
                {setupWizard.provider === 'local' && (
                  <div
                    style={{
                      padding: '10px 12px',
                      borderRadius: '8px',
                      border: '1px solid var(--warning-border, rgba(217, 119, 6, 0.35))',
                      background: 'var(--warning-bg, rgba(217, 119, 6, 0.14))',
                      color: 'var(--text-primary, #18181b)',
                      fontSize: '13.5px',
                      lineHeight: 1.5,
                    }}
                  >
                    <strong style={{ color: 'var(--warning, #d97706)' }}>Tip:</strong> Pick a dedicated subfolder (not Documents or Desktop root), and{' '}
                    <strong>if prompted, choose &ldquo;Allow on every visit&rdquo;</strong> so you are not asked again after reload.
                  </div>
                )}
                {sync.lastError && (
                  <div
                    role="alert"
                    data-testid="sync-wizard-error"
                    style={{
                      padding: '8px 12px',
                      borderRadius: '8px',
                      border: '1px solid var(--danger-border, rgba(220, 38, 38, 0.35))',
                      background: 'var(--danger-bg, rgba(220, 38, 38, 0.12))',
                      color: 'var(--danger, #dc2626)',
                      fontSize: '12px',
                    }}
                  >
                    {sync.lastError}
                  </div>
                )}
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', paddingTop: '6px' }}>
                  <button
                    type="button"
                    style={secondaryBtnStyle}
                    disabled={setupWizard.connecting}
                    onClick={() => setSetupWizard((prev) => (prev ? { ...prev, step: 1, connecting: false } : null))}
                  >
                    Back
                  </button>
                  <button
                    type="button"
                    style={primaryBtnStyle}
                    disabled={setupWizard.connecting}
                    onClick={async () => {
                      setSetupWizard((prev) => (prev ? { ...prev, connecting: true } : null));
                      try {
                        if (setupWizard.provider === 'drive') {
                          await sync.connectDrive();
                        } else {
                          await sync.changeLocalFolder();
                        }
                      } finally {
                        setSetupWizard((prev) => (prev && prev.step === 2 ? { ...prev, connecting: false } : prev));
                      }
                    }}
                  >
                    {setupWizard.connecting
                      ? 'Connecting...'
                      : setupWizard.provider === 'drive'
                        ? 'Sign in with Google'
                        : 'Choose Folder'}
                  </button>
                </div>
              </>
            )}

            {setupWizard.step === 3 && (
              <>
                <div style={{ fontSize: '13.5px', fontWeight: 600, color: 'var(--success, #15803d)' }}>
                  Step 3 of 3 · Ready
                </div>
                <strong style={{ fontSize: '19px', color: 'var(--text-primary, #18181b)' }}>
                  {setupWizard.provider === 'drive'
                    ? 'Google Drive is connected'
                    : 'Local folder is connected'}
                </strong>
                <div style={{ ...chipMetaStyle, alignSelf: 'flex-start', padding: '6px 10px', fontSize: '13.5px' }}>
                  {setupWizard.provider === 'drive'
                    ? `Connected account: ${sync.driveEmail || 'Signed in'}`
                    : `Selected folder: ${sync.localFolderName || 'Connected'}`}
                </div>
                <div style={{ fontSize: '15px', lineHeight: 1.55, color: 'var(--text-secondary, #52525b)' }}>
                  Your first sync is ready. Future changes will sync automatically in the background.
                </div>
                <div style={{ display: 'flex', justifyContent: 'flex-end', alignItems: 'center', paddingTop: '6px' }}>
                  <button
                    type="button"
                    style={primaryBtnStyle}
                    onClick={() => {
                      const prov = setupWizard.provider;
                      setSetupWizard(null);
                      if (prov === 'drive') {
                        void sync.syncDriveNow();
                      } else {
                        void sync.syncLocalNow();
                      }
                    }}
                  >
                    Finish &amp; Sync Now
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )}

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
          <div style={{ ...cardStyle, maxWidth: '520px', width: '92%', padding: '26px', gap: '14px' }}>
            <strong style={{ fontSize: '20px', color: 'var(--text-primary, #18181b)' }}>Confirm Backup Restore</strong>
            <div style={{ fontSize: '15.5px', lineHeight: 1.55, color: 'var(--text-secondary, #52525b)' }}>
              Restore backup from <strong>{pendingRestore.dateStr}</strong>? A Pre-Restore Undo
              backup of your current state will be captured automatically.
            </div>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px' }}>
              <button type="button" style={secondaryBtnStyle} onClick={() => setPendingRestore(null)}>
                Cancel
              </button>
              <button
                type="button"
                style={primaryBtnStyle}
                onClick={() => void handleConfirmRestore()}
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
