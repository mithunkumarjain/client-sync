import React, { useEffect, useState } from 'react';
import { GitMerge } from 'lucide-react';
import type { IRecordConflict } from '../providers/index.js';
import { useClientSync } from './ClientSyncContext.js';

export interface ConflictResolutionModalProps {
  isOpen?: boolean;
  conflicts?: IRecordConflict[];
  autoMergedCount?: number;
  onResolve?: (decisions: Record<string, 'LOCAL' | 'REMOTE'>) => Promise<void>;
  onClose?: () => void;
}

const EMPTY_CONFLICTS: IRecordConflict[] = [];

function formatConflictValue(value: unknown): string {
  if (value === null) return 'null';
  if (value === undefined) return 'undefined';
  if (typeof value === 'object') {
    try {
      const json = JSON.stringify(value);
      return json.length > 140 ? `${json.slice(0, 137)}...` : json;
    } catch {
      return String(value);
    }
  }
  const str = String(value);
  return str.length > 140 ? `${str.slice(0, 137)}...` : str;
}

export function ConflictResolutionModal({
  isOpen: explicitOpen,
  conflicts: explicitConflicts,
  autoMergedCount: explicitAutoMerged,
  onResolve: explicitResolve,
  onClose: explicitClose,
}: ConflictResolutionModalProps) {
  const sync = useClientSync();
  const payload = sync.conflictPayload;
  const conflicts = explicitConflicts ?? payload?.conflicts ?? EMPTY_CONFLICTS;
  const isOpen = explicitOpen ?? Boolean(payload && conflicts.length > 0);
  const autoMergedCount = explicitAutoMerged ?? payload?.autoMergedCount ?? 0;

  const [decisions, setDecisions] = useState<Record<string, 'LOCAL' | 'REMOTE'>>({});

  useEffect(() => {
    const initial: Record<string, 'LOCAL' | 'REMOTE'> = {};
    for (const c of conflicts) {
      initial[c.recordId] = 'REMOTE';
    }
    setDecisions(initial);
  }, [conflicts]);

  if (!isOpen || conflicts.length === 0) {
    return null;
  }

  const handleResolve = async () => {
    if (explicitResolve) {
      await explicitResolve(decisions);
    } else {
      await sync.resolveConflicts(decisions);
    }
  };

  const handleClose = () => {
    if (explicitClose) {
      explicitClose();
    } else {
      sync.dismissConflicts();
    }
  };

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        background: 'rgba(0, 0, 0, 0.5)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        zIndex: 1250,
      }}
    >
      <div
        style={{
          width: '92%',
          maxWidth: '640px',
          maxHeight: '85vh',
          overflowY: 'auto',
          borderRadius: '12px',
          border: '1px solid var(--border-color, #e4e4e7)',
          background: 'var(--bg-card, #ffffff)',
          color: 'var(--text-primary, #18181b)',
          padding: '20px',
          display: 'flex',
          flexDirection: 'column',
          gap: '14px',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
          <GitMerge size={20} />
          <div>
            <strong style={{ fontSize: '16px' }}>Resolve Sync Conflicts</strong>
            <div style={{ fontSize: '12px', color: 'var(--text-muted, #71717a)' }}>
              {conflicts.length} conflict(s) detected
              {autoMergedCount > 0 ? ` · ${autoMergedCount} auto-merged` : ''}
            </div>
          </div>
        </div>

        {conflicts.map((conflict) => {
          const choice = decisions[conflict.recordId] ?? 'REMOTE';
          return (
            <div
              key={conflict.recordId}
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
                <strong style={{ fontSize: '13px' }}>{conflict.displayTitle}</strong>
                <span style={{ fontSize: '11px', color: 'var(--text-muted, #71717a)' }}>
                  {conflict.table}
                </span>
              </div>
              {conflict.conflicts.map((fc) => (
                <div
                  key={fc.fieldName}
                  style={{
                    fontSize: '12px',
                    display: 'grid',
                    gridTemplateColumns: '120px 1fr 1fr',
                    gap: '8px',
                  }}
                >
                  <span style={{ fontWeight: 600 }}>{fc.fieldLabel}</span>
                  <span>This Device: {formatConflictValue(fc.localValue)}</span>
                  <span>Synced: {formatConflictValue(fc.remoteValue)}</span>
                </div>
              ))}
              {conflict.conflicts.length === 0 &&
                conflict.localAction &&
                conflict.remoteAction &&
                conflict.localAction !== conflict.remoteAction && (
                  <div
                    style={{
                      fontSize: '12px',
                      display: 'grid',
                      gridTemplateColumns: '120px 1fr 1fr',
                      gap: '8px',
                    }}
                  >
                    <span style={{ fontWeight: 600 }}>Action</span>
                    <span>This Device: {conflict.localAction}</span>
                    <span>Synced: {conflict.remoteAction}</span>
                  </div>
                )}
              <div style={{ display: 'flex', gap: '8px' }}>
                <button
                  type="button"
                  onClick={() =>
                    setDecisions((prev) => ({ ...prev, [conflict.recordId]: 'LOCAL' }))
                  }
                  style={{
                    padding: '5px 10px',
                    borderRadius: '6px',
                    border:
                      choice === 'LOCAL'
                        ? '2px solid var(--primary, #2563eb)'
                        : '1px solid var(--border-color, #d4d4d8)',
                    background: 'var(--bg-subtle, #f4f4f5)',
                    cursor: 'pointer',
                  }}
                >
                  Keep This Device
                </button>
                <button
                  type="button"
                  onClick={() =>
                    setDecisions((prev) => ({ ...prev, [conflict.recordId]: 'REMOTE' }))
                  }
                  style={{
                    padding: '5px 10px',
                    borderRadius: '6px',
                    border:
                      choice === 'REMOTE'
                        ? '2px solid var(--primary, #2563eb)'
                        : '1px solid var(--border-color, #d4d4d8)',
                    background: 'var(--bg-subtle, #f4f4f5)',
                    cursor: 'pointer',
                  }}
                >
                  Use Synced Version
                </button>
              </div>
            </div>
          );
        })}

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px' }}>
          <button type="button" onClick={handleClose}>
            Cancel
          </button>
          <button
            type="button"
            disabled={sync.isResolvingConflicts}
            onClick={() => void handleResolve()}
            style={{
              background: 'var(--primary, #2563eb)',
              color: 'var(--primary-text, #ffffff)',
              border: 'none',
              padding: '6px 14px',
              borderRadius: '6px',
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            Apply Resolutions
          </button>
        </div>
      </div>
    </div>
  );
}
