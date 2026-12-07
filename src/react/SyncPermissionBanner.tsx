import React from 'react';
import { useOptionalClientSync } from './ClientSyncContext.js';

export interface SyncPermissionBannerProps {
  className?: string;
  onGrantPermission?: () => Promise<void> | void;
  buttonLabel?: string;
}

export function SyncPermissionBanner({
  className,
  onGrantPermission,
  buttonLabel = 'Grant Permission & Sync',
}: SyncPermissionBannerProps) {
  const sync = useOptionalClientSync();
  if (!sync || !sync.localEnabled || sync.localStatus !== 'NEEDS_PERMISSION') {
    return null;
  }

  const handleGrant = () => {
    if (onGrantPermission) {
      void onGrantPermission();
    } else {
      void sync.grantLocalPermission();
    }
  };

  return (
    <div
      className={className ? `sync-permission-banner ${className}` : 'sync-permission-banner'}
      data-testid="sync-permission-banner"
      role="alert"
      onClick={handleGrant}
      style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        flexWrap: 'wrap',
        gap: '8px',
        padding: '8px 16px',
        background: 'var(--warning-bg, #FEF3C7)',
        borderBottom: '1px solid var(--warning-border, #D97706)',
        color: 'var(--warning-text, #92400E)',
        fontSize: '0.8rem',
        fontWeight: 600,
        position: 'sticky',
        top: 0,
        zIndex: 100,
        cursor: 'pointer',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
        <span role="img" aria-label="warning">
          ⚠️
        </span>
        <span>
          <strong>Local Sync Paused:</strong>{' '}
          {sync.localPendingCount > 0
            ? `${sync.localPendingCount} change(s) are saved safely in this browser.`
            : 'Changes are saved safely in this browser.'}{' '}
          Click to resume folder sync (choose &ldquo;Allow on every visit&rdquo; if prompted).
        </span>
      </div>
      <button
        type="button"
        data-testid="sync-permission-grant-button"
        onClick={(e) => {
          e.stopPropagation();
          handleGrant();
        }}
        style={{
          background: 'var(--primary, #0284c7)',
          color: 'var(--primary-text, #ffffff)',
          border: 'none',
          borderRadius: '6px',
          padding: '4px 12px',
          fontWeight: 700,
          fontSize: '0.75rem',
          cursor: 'pointer',
        }}
      >
        {buttonLabel}
      </button>
    </div>
  );
}
