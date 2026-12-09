import React, { useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  Cloud,
  Folder,
  HardDrive,
  HelpCircle,
  RefreshCw,
  WifiOff,
} from 'lucide-react';
import type { UnifiedSyncStatus } from '../providers/index.js';
import { useClientSync } from './ClientSyncContext.js';
import { formatBackupBadge, formatSyncBadge } from './syncBadges.js';

export interface SyncStatusPillProps {
  className?: string;
  onOpenSettings?: () => void;
}

export function SyncStatusPill({
  className,
  onOpenSettings,
}: SyncStatusPillProps) {
  const sync = useClientSync();
  const [open, setOpen] = useState(false);

  const isSyncingOrConnecting =
    sync.localStatus === 'SYNCING' ||
    sync.localStatus === 'CONNECTING' ||
    sync.driveStatus === 'SYNCING' ||
    sync.driveStatus === 'CONNECTING';

  const hasPending = sync.totalPendingCount > 0;
  const label = sync.isBackingUp
    ? 'Backing Up...'
    : isSyncingOrConnecting
      ? 'Syncing...'
      : sync.overallStatus === 'needs-permission'
        ? 'Grant Permission'
        : sync.overallStatus === 'offline'
          ? 'Offline'
          : sync.overallStatus === 'error'
            ? 'Sync Error'
            : hasPending && (sync.overallStatus === 'all-synced' || sync.overallStatus === 'partial-synced')
              ? 'Pending Sync'
              : sync.overallStatus === 'all-synced'
                ? 'All Synced'
                : sync.overallStatus === 'partial-synced'
                  ? sync.localStatus !== 'OFF'
                    ? 'Local Synced'
                    : 'Drive Synced'
                  : 'Sync Off';

  const Icon =
    sync.overallStatus === 'offline'
      ? WifiOff
      : sync.overallStatus === 'needs-permission' || sync.overallStatus === 'error'
        ? AlertTriangle
        : sync.overallStatus === 'all-synced' && !hasPending
          ? CheckCircle2
          : Cloud;

  const formatWithPending = (status: Parameters<typeof formatSyncBadge>[0], pendingCount: number) => {
    if (status === 'SYNCED' && pendingCount > 0) {
      return {
        text: `${pendingCount} Pending`,
        color: 'var(--warning, #d97706)',
        bg: 'var(--warning-bg, rgba(217, 119, 6, 0.14))',
      };
    }
    return formatSyncBadge(status);
  };

  const localSyncBadge = formatWithPending(sync.localStatus, sync.localPendingCount);
  const driveSyncBadge = formatWithPending(sync.driveStatus, sync.drivePendingCount);
  const localBackupBadge = formatBackupBadge(
    sync.localLastSnapshotDate,
    sync.localStatus !== 'OFF',
  );
  const driveBackupBadge = formatBackupBadge(
    sync.driveLastSnapshotDate,
    sync.driveStatus !== 'OFF',
  );

  return (
    <div
      className={className}
      style={{ position: 'relative', display: 'inline-block' }}
    >
      <button
        type="button"
        aria-label="Sync Destinations Status"
        onClick={() => setOpen((prev) => !prev)}
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: '6px',
          padding: '6px 12px',
          borderRadius: '9999px',
          border: '1px solid var(--border-color, #d4d4d8)',
          background: 'var(--bg-card, #ffffff)',
          color: 'var(--text-primary, #18181b)',
          fontSize: '13px',
          fontWeight: 500,
          cursor: 'pointer',
        }}
      >
        <Icon size={14} />
        <span>{label}</span>
        {sync.totalPendingCount > 0 && (
          <span
            style={{
              fontSize: '11px',
              padding: '1px 6px',
              borderRadius: '9999px',
              background: 'var(--primary, #2563eb)',
              color: 'var(--primary-text, #ffffff)',
            }}
          >
            {sync.totalPendingCount}
          </span>
        )}
        <ChevronDown size={13} />
      </button>

      {open && (
        <div
          style={{
            position: 'absolute',
            right: 0,
            top: 'calc(100% + 8px)',
            width: '300px',
            padding: '14px',
            borderRadius: '12px',
            border: '1px solid var(--border-color, #d4d4d8)',
            background: 'var(--bg-card, #ffffff)',
            color: 'var(--text-primary, #18181b)',
            boxShadow: 'var(--shadow-md, 0 8px 24px rgba(0, 0, 0, 0.12))',
            zIndex: 50,
            display: 'flex',
            flexDirection: 'column',
            gap: '12px',
          }}
        >
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              borderBottom: '1px solid var(--border-color, #e4e4e7)',
              paddingBottom: '8px',
            }}
          >
            <strong style={{ fontSize: '13px' }}>Sync &amp; Storage</strong>
            {sync.totalPendingCount > 0 && (
              <span style={{ fontSize: '11px', color: 'var(--text-muted, #71717a)' }}>
                {sync.totalPendingCount} pending
              </span>
            )}
          </div>

          {sync.lastError && (
            <div
              role="alert"
              data-testid="sync-pill-error"
              style={{
                padding: '8px 10px',
                borderRadius: '8px',
                border: '1px solid var(--danger-border, rgba(220, 38, 38, 0.35))',
                background: 'var(--danger-bg, rgba(220, 38, 38, 0.12))',
                color: 'var(--danger, #dc2626)',
                fontSize: '11.5px',
                lineHeight: 1.35,
                wordBreak: 'break-word',
              }}
            >
              {sync.lastError}
            </div>
          )}

          <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '5px',
                fontSize: '11px',
                fontWeight: 600,
                letterSpacing: '0.04em',
                color: 'var(--text-muted, #71717a)',
              }}
            >
              <span>SYNC DESTINATIONS</span>
              {sync.helpUrls?.sync && (
                <a
                  href={sync.helpUrls.sync}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label="Learn more about Sync Destinations"
                  title="Learn more about Sync Destinations"
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    color: 'var(--text-muted, #71717a)',
                    textDecoration: 'none',
                  }}
                >
                  <HelpCircle size={12} />
                </a>
              )}
            </div>

            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '12px' }}>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                <Folder size={13} />
                Local Folder
              </span>
              <span
                style={{
                  fontSize: '11px',
                  fontWeight: 600,
                  padding: '2px 8px',
                  borderRadius: '9999px',
                  color: localSyncBadge.color,
                  background: localSyncBadge.bg,
                }}
              >
                {localSyncBadge.text}
              </span>
            </div>

            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '12px' }}>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                <Cloud size={13} />
                Google Drive
              </span>
              <span
                style={{
                  fontSize: '11px',
                  fontWeight: 600,
                  padding: '2px 8px',
                  borderRadius: '9999px',
                  color: driveSyncBadge.color,
                  background: driveSyncBadge.bg,
                }}
              >
                {driveSyncBadge.text}
              </span>
            </div>

            <button
              type="button"
              onClick={() => void sync.syncAllNow()}
              style={{
                width: '100%',
                display: 'inline-flex',
                justifyContent: 'center',
                alignItems: 'center',
                gap: '6px',
                padding: '6px 10px',
                borderRadius: '8px',
                border: '1px solid var(--border-color, #d4d4d8)',
                background: 'var(--bg-subtle, #f4f4f5)',
                color: 'var(--text-primary, #18181b)',
                fontSize: '12px',
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              <RefreshCw size={12} />
              Sync Now
            </button>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '5px',
                fontSize: '11px',
                fontWeight: 600,
                letterSpacing: '0.04em',
                color: 'var(--text-muted, #71717a)',
              }}
            >
              <span>BACKUP DESTINATIONS</span>
              {sync.helpUrls?.backups && (
                <a
                  href={sync.helpUrls.backups}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label="Learn more about Backup Destinations"
                  title="Learn more about Backup Destinations"
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    color: 'var(--text-muted, #71717a)',
                    textDecoration: 'none',
                  }}
                >
                  <HelpCircle size={12} />
                </a>
              )}
            </div>

            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '12px' }}>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                <HardDrive size={13} />
                Local Folder
              </span>
              <span
                style={{
                  fontSize: '11px',
                  fontWeight: 600,
                  padding: '2px 8px',
                  borderRadius: '9999px',
                  color: localBackupBadge.color,
                  background: localBackupBadge.bg,
                }}
              >
                {localBackupBadge.text}
              </span>
            </div>

            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '12px' }}>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                <Cloud size={13} />
                Google Drive
              </span>
              <span
                style={{
                  fontSize: '11px',
                  fontWeight: 600,
                  padding: '2px 8px',
                  borderRadius: '9999px',
                  color: driveBackupBadge.color,
                  background: driveBackupBadge.bg,
                }}
              >
                {driveBackupBadge.text}
              </span>
            </div>

            <button
              type="button"
              disabled={sync.isBackingUp}
              onClick={() => void sync.createManualBackup()}
              style={{
                width: '100%',
                display: 'inline-flex',
                justifyContent: 'center',
                alignItems: 'center',
                gap: '6px',
                padding: '6px 10px',
                borderRadius: '8px',
                border: '1px solid var(--border-color, #d4d4d8)',
                background: 'var(--bg-subtle, #f4f4f5)',
                color: 'var(--text-primary, #18181b)',
                fontSize: '12px',
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              {sync.isBackingUp ? 'Backing Up...' : 'Backup Now'}
            </button>
          </div>

          {onOpenSettings && (
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                onOpenSettings();
              }}
              style={{
                border: 'none',
                borderTop: '1px solid var(--border-color, #e4e4e7)',
                paddingTop: '10px',
                background: 'transparent',
                color: 'var(--primary, #2563eb)',
                fontSize: '12px',
                fontWeight: 600,
                cursor: 'pointer',
                textAlign: 'left',
              }}
            >
              Storage &amp; Sync Settings →
            </button>
          )}
        </div>
      )}
    </div>
  );
}
