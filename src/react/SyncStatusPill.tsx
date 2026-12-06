import React, { useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Cloud,
  Folder,
  RefreshCw,
  WifiOff,
} from 'lucide-react';
import { useClientSync } from './ClientSyncContext.js';

export interface SyncStatusPillProps {
  className?: string;
}

export function SyncStatusPill({ className }: SyncStatusPillProps) {
  const sync = useClientSync();
  const [open, setOpen] = useState(false);

  const label =
    sync.overallStatus === 'all-synced'
      ? 'All Synced'
      : sync.overallStatus === 'partial-synced'
        ? sync.localStatus !== 'OFF'
          ? 'Local Synced'
          : 'Drive Synced'
        : sync.overallStatus === 'needs-permission'
          ? 'Grant Permission'
          : sync.overallStatus === 'offline'
            ? 'Offline'
            : sync.overallStatus === 'error'
              ? 'Sync Error'
              : 'Sync Off';

  const Icon =
    sync.overallStatus === 'offline'
      ? WifiOff
      : sync.overallStatus === 'needs-permission' || sync.overallStatus === 'error'
        ? AlertTriangle
        : sync.overallStatus === 'all-synced'
          ? CheckCircle2
          : Cloud;

  return (
    <div
      className={className}
      style={{ position: 'relative', display: 'inline-block' }}
    >
      <button
        type="button"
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
      </button>

      {open && (
        <div
          style={{
            position: 'absolute',
            right: 0,
            top: 'calc(100% + 8px)',
            width: '280px',
            padding: '12px',
            borderRadius: '10px',
            border: '1px solid var(--border-color, #d4d4d8)',
            background: 'var(--bg-card, #ffffff)',
            color: 'var(--text-primary, #18181b)',
            boxShadow: 'var(--shadow-md, 0 8px 24px rgba(0, 0, 0, 0.12))',
            zIndex: 50,
            display: 'flex',
            flexDirection: 'column',
            gap: '10px',
          }}
        >
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
            }}
          >
            <span style={{ fontSize: '13px', fontWeight: 600 }}>Sync Destinations</span>
            <button
              type="button"
              onClick={() => void sync.syncAllNow()}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '4px',
                fontSize: '12px',
                background: 'transparent',
                border: 'none',
                color: 'var(--primary, #2563eb)',
                cursor: 'pointer',
              }}
            >
              <RefreshCw size={12} />
              Sync Now
            </button>
          </div>

          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              fontSize: '12px',
            }}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
              <Folder size={13} />
              {sync.localFolderName || 'Local Folder'}
            </span>
            {sync.localStatus === 'OFF' ? (
              <button type="button" onClick={() => void sync.connectLocal()}>
                Connect
              </button>
            ) : sync.localStatus === 'NEEDS_PERMISSION' ? (
              <button type="button" onClick={() => void sync.grantLocalPermission()}>
                Grant
              </button>
            ) : (
              <button type="button" onClick={() => void sync.disconnectLocal()}>
                Disconnect
              </button>
            )}
          </div>

          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              fontSize: '12px',
            }}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
              <Cloud size={13} />
              {sync.driveEmail || 'Google Drive'}
            </span>
            {sync.driveStatus === 'OFF' ? (
              <button type="button" onClick={() => void sync.connectDrive()}>
                Connect
              </button>
            ) : (
              <button type="button" onClick={() => sync.disconnectDrive()}>
                Disconnect
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
