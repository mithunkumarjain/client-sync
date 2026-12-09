import React from 'react';
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import {
  createClientSyncEngine,
  createSyncedTableAdapter,
  type ISyncStore,
} from '../index.js';
import {
  ClientSyncProvider,
  ConflictResolutionModal,
  SyncAndBackupsPanel,
  SyncPermissionBanner,
  SyncStatusPill,
} from '../react/index.js';

function createSetup() {
  const store: ISyncStore = {
    items: new Map(),
    clear: () => {},
    notify: vi.fn(),
  };
  const tables = [
    createSyncedTableAdapter({
      name: 'items',
      columns: ['title'],
    }),
  ];
  const engine = createClientSyncEngine({
    storagePrefix: 'portblend',
    scopeKey: 'default',
    schemaVersion: 1,
    tables,
    store,
  });
  return { store, tables, engine };
}

describe('@mithunkumarjain/client-sync/react v0.3.0', () => {
  it('renders SyncStatusPill with SYNC DESTINATIONS, BACKUP DESTINATIONS, and settings trigger', () => {
    const { store, tables, engine } = createSetup();
    const onOpenSettings = vi.fn();

    render(
      <ClientSyncProvider
        appName="PortBlend"
        storagePrefix="portblend"
        engine={engine}
        tables={tables}
        store={store}
      >
        <SyncStatusPill onOpenSettings={onOpenSettings} />
      </ClientSyncProvider>,
    );

    const pillButton = screen.getByRole('button', { name: /Sync Destinations Status/i });
    fireEvent.click(pillButton);

    expect(screen.getByText('Sync & Storage')).toBeTruthy();
    expect(screen.getByText('SYNC DESTINATIONS')).toBeTruthy();
    expect(screen.getByText('BACKUP DESTINATIONS')).toBeTruthy();
    expect(screen.getByRole('button', { name: /Sync Now/i })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Backup Now/i })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /Storage & Sync Settings/i }));
    expect(onOpenSettings).toHaveBeenCalledTimes(1);
  });

  it('renders SyncAndBackupsPanel with privacySection slot and Historic Backups table', () => {
    const { store, tables, engine } = createSetup();

    render(
      <ClientSyncProvider
        appName="PortBlend"
        storagePrefix="portblend"
        engine={engine}
        tables={tables}
        store={store}
      >
        <SyncAndBackupsPanel
          privacySection={<div>Private Strategy NAV Privacy Controls</div>}
        />
      </ClientSyncProvider>,
    );

    expect(screen.getByText('Sync & Storage Settings')).toBeTruthy();
    expect(screen.getByText('Local Filesystem Sync')).toBeTruthy();
    expect(screen.getByText('Google Drive Sync')).toBeTruthy();
    expect(screen.getByText('Private Strategy NAV Privacy Controls')).toBeTruthy();
    expect(screen.getByText('Historic Backups')).toBeTruthy();
    expect(screen.getByRole('button', { name: /Create Manual Backup/i })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Export Backup File/i })).toBeTruthy();
  });

  it('renders ConflictResolutionModal and submits user decisions', async () => {
    const { store, tables, engine } = createSetup();
    const onResolve = vi.fn(async () => {});

    render(
      <ClientSyncProvider
        appName="PortBlend"
        storagePrefix="portblend"
        engine={engine}
        tables={tables}
        store={store}
      >
        <ConflictResolutionModal
          isOpen
          autoMergedCount={2}
          onResolve={onResolve}
          conflicts={[
            {
              table: 'portfolios',
              recordId: 'p1',
              displayTitle: 'Core Equity',
              conflicts: [
                {
                  fieldName: 'name',
                  fieldLabel: 'Name',
                  localValue: 'Core Equity A',
                  remoteValue: 'Core Equity B',
                },
              ],
              localData: { id: 'p1', name: 'Core Equity A' },
              remoteData: { id: 'p1', name: 'Core Equity B' },
            },
          ]}
        />
      </ClientSyncProvider>,
    );

    expect(screen.getByText('Resolve Sync Conflicts')).toBeTruthy();
    expect(screen.getByText('Core Equity')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Keep This Device/i }));
    fireEvent.click(screen.getByRole('button', { name: /Apply Resolutions/i }));
    expect(onResolve).toHaveBeenCalledWith({ p1: 'LOCAL' });
  });

  it('SyncPermissionBanner stays hidden when local sync is not NEEDS_PERMISSION', () => {
    const { store, tables, engine } = createSetup();
    render(
      <ClientSyncProvider
        appName="PortBlend"
        storagePrefix="portblend"
        engine={engine}
        tables={tables}
        store={store}
      >
        <SyncPermissionBanner />
      </ClientSyncProvider>,
    );
    expect(screen.queryByTestId('sync-permission-banner')).toBeNull();
  });

  it('surfaces inline error in SyncAndBackupsPanel and SyncStatusPill when googleClientId is missing', async () => {
    const { store, tables, engine } = createSetup();
    render(
      <ClientSyncProvider
        appName="PortBlend"
        storagePrefix="portblend"
        engine={engine}
        tables={tables}
        store={store}
        googleClientId=""
      >
        <SyncStatusPill />
        <SyncAndBackupsPanel />
      </ClientSyncProvider>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Connect Google Drive' }));
    expect(screen.getByText('Back up and sync with Google Drive')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    fireEvent.click(screen.getByRole('button', { name: 'Sign in with Google' }));

    const wizardError = await screen.findByTestId('sync-wizard-error');
    expect(wizardError.textContent).toContain('Google Client ID is not configured');

    const panelError = screen.getByTestId('sync-last-error');
    expect(panelError.textContent).toContain('Google Client ID is not configured');

    fireEvent.click(screen.getByRole('button', { name: 'Sync Destinations Status' }));
    const pillError = screen.getByTestId('sync-pill-error');
    expect(pillError.textContent).toContain('Google Client ID is not configured');
  });

  it('formats object conflict values and action-only conflicts in ConflictResolutionModal', () => {
    const { store, tables, engine } = createSetup();
    const onResolve = vi.fn().mockResolvedValue(undefined);

    render(
      <ClientSyncProvider
        appName="PortBlend"
        storagePrefix="portblend"
        engine={engine}
        tables={tables}
        store={store}
      >
        <ConflictResolutionModal
          isOpen
          onResolve={onResolve}
          conflicts={[
            {
              table: 'portfolios',
              recordId: 'p1',
              displayTitle: 'Default Portfolio',
              conflicts: [
                {
                  fieldName: 'weights',
                  fieldLabel: 'weights',
                  localValue: { A: 50 },
                  remoteValue: { A: 60 },
                },
              ],
              localData: { id: 'p1', weights: { A: 50 } },
              remoteData: { id: 'p1', weights: { A: 60 } },
            },
            {
              table: 'series_meta',
              recordId: 's1',
              displayTitle: 'NIFTY50',
              conflicts: [],
              localAction: 'UPSERT',
              remoteAction: 'DELETE',
              localData: { id: 's1' },
              remoteData: { id: 's1' },
            },
          ]}
        />
      </ClientSyncProvider>,
    );

    expect(screen.getByText('This Device: {"A":50}')).toBeTruthy();
    expect(screen.getByText('Synced: {"A":60}')).toBeTruthy();
    expect(screen.getByText('This Device: UPSERT')).toBeTruthy();
    expect(screen.getByText('Synced: DELETE')).toBeTruthy();
  });

  it('SyncStatusPill shows Pending Sync instead of Synced when pending deltas exist', async () => {
    localStorage.setItem('portblend_gdrive_sync_enabled_default', 'true');
    localStorage.setItem('gdrive_sync_enabled', 'true');
    localStorage.setItem('gdrive_token', 'mock_token');
    localStorage.setItem('gdrive_token_expires_at', String(Date.now() + 3600_000));
    localStorage.setItem('gdrive_email', 'test@example.com');

    const { store, tables, engine } = createSetup();

    render(
      <ClientSyncProvider
        appName="PortBlend"
        storagePrefix="portblend"
        engine={engine}
        tables={tables}
        store={store}
        debouncePushMs={60_000}
      >
        <SyncStatusPill />
      </ClientSyncProvider>,
    );

    const pill = screen.getByRole('button', { name: 'Sync Destinations Status' });
    await waitFor(() => {
      expect(pill.textContent).toContain('Drive Synced');
    });

    act(() => {
      engine.logLocalMutation('UPSERT', 'items', { id: 'p_pending', title: 'Pending Item' });
    });

    await waitFor(() => {
      expect(pill.textContent).toContain('Pending Sync');
    });
    expect(pill.textContent).not.toContain('Drive Synced');
    expect(pill.textContent).not.toContain('All Synced');

    localStorage.clear();
  });

  it('opens guided GOV.UK-style 3-step setup modal when enabling Local Filesystem Sync', () => {
    const { store, tables, engine } = createSetup();
    render(
      <ClientSyncProvider
        appName="PortBlend"
        storagePrefix="portblend"
        engine={engine}
        tables={tables}
        store={store}
      >
        <SyncAndBackupsPanel />
      </ClientSyncProvider>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Set Up Local Filesystem Sync' }));
    expect(screen.getByTestId('sync-setup-wizard')).toBeTruthy();
    expect(screen.getByText('Step 1 of 3')).toBeTruthy();
    expect(screen.getByText('Sync to a folder on this computer')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    expect(screen.getByText('Step 2 of 3')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Choose Folder' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(screen.getByText('Step 1 of 3')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByTestId('sync-setup-wizard')).toBeNull();
  });

  it('renders product-specific helpUrls in SyncStatusPill and SyncAndBackupsPanel when provided', () => {
    const { store, tables, engine } = createSetup();
    render(
      <ClientSyncProvider
        appName="SelfTally"
        storagePrefix="selftally"
        engine={engine}
        tables={tables}
        store={store}
        helpUrls={{
          sync: 'https://selftally.com/docs/sync',
          backups: 'https://selftally.com/docs/backups',
        }}
      >
        <SyncStatusPill />
        <SyncAndBackupsPanel />
      </ClientSyncProvider>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Sync Destinations Status' }));

    expect(
      screen.getByRole('link', { name: 'Learn more about Sync Destinations' }).getAttribute('href'),
    ).toBe('https://selftally.com/docs/sync');
    expect(
      screen.getByRole('link', { name: 'Learn more about Backup Destinations' }).getAttribute('href'),
    ).toBe('https://selftally.com/docs/backups');
    expect(
      screen.getByRole('link', { name: 'Learn more about Sync & Storage Settings' }).getAttribute('href'),
    ).toBe('https://selftally.com/docs/sync');
    expect(
      screen.getByRole('link', { name: 'Learn more about Historic Backups' }).getAttribute('href'),
    ).toBe('https://selftally.com/docs/backups');
  });
});
