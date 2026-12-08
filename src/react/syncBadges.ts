import type { UnifiedSyncStatus } from '../providers/index.js';

export interface StatusBadgeStyle {
  text: string;
  color: string;
  bg: string;
}

export function formatSyncBadge(status: UnifiedSyncStatus): StatusBadgeStyle {
  switch (status) {
    case 'SYNCED':
      return {
        text: '✓ Synced',
        color: 'var(--success, #15803d)',
        bg: 'var(--success-bg, rgba(21, 128, 61, 0.12))',
      };
    case 'SYNCING':
    case 'CONNECTING':
      return {
        text: 'Syncing...',
        color: 'var(--primary, #2563eb)',
        bg: 'var(--primary-soft, rgba(37, 99, 235, 0.12))',
      };
    case 'NEEDS_PERMISSION':
      return {
        text: 'Grant Permission',
        color: 'var(--warning, #d97706)',
        bg: 'var(--warning-bg, rgba(217, 119, 6, 0.14))',
      };
    case 'ERROR':
      return {
        text: 'Error',
        color: 'var(--danger, #dc2626)',
        bg: 'var(--danger-bg, rgba(220, 38, 38, 0.12))',
      };
    case 'OFFLINE':
      return {
        text: 'Offline',
        color: 'var(--text-muted, #71717a)',
        bg: 'var(--bg-subtle, #f4f4f5)',
      };
    default:
      return {
        text: 'Off',
        color: 'var(--text-muted, #71717a)',
        bg: 'var(--bg-subtle, #f4f4f5)',
      };
  }
}

export function formatBackupBadge(
  dateStr: string | null,
  enabled: boolean,
): StatusBadgeStyle {
  if (!enabled) {
    return {
      text: 'Off',
      color: 'var(--text-muted, #71717a)',
      bg: 'var(--bg-subtle, #f4f4f5)',
    };
  }
  const today = new Date().toISOString().split('T')[0];
  if (dateStr === today) {
    return {
      text: '✓ Today',
      color: 'var(--success, #15803d)',
      bg: 'var(--success-bg, rgba(21, 128, 61, 0.12))',
    };
  }
  if (dateStr) {
    return {
      text: dateStr,
      color: 'var(--text-secondary, #52525b)',
      bg: 'var(--bg-subtle, #f4f4f5)',
    };
  }
  return {
    text: 'Pending',
    color: 'var(--warning, #d97706)',
    bg: 'var(--warning-bg, rgba(217, 119, 6, 0.14))',
  };
}
