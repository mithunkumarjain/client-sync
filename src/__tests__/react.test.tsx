import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import {
  createClientSyncEngine,
  createSyncedTableAdapter,
  type ISyncStore,
} from '../index.js';
import { ClientSyncProvider, SyncStatusPill } from '../react/index.js';

describe('@mithunkumarjain/client-sync/react', () => {
  it('renders SyncStatusPill inside ClientSyncProvider and toggles popover', () => {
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

    render(
      <ClientSyncProvider
        appName="PortBlend"
        storagePrefix="portblend"
        engine={engine}
        tables={tables}
        store={store}
      >
        <SyncStatusPill />
      </ClientSyncProvider>,
    );

    const pillButton = screen.getByRole('button', { name: /Sync Off/i });
    expect(pillButton).toBeTruthy();
    fireEvent.click(pillButton);
    expect(screen.getByText('Sync Destinations')).toBeTruthy();
    expect(screen.getByText('Local Folder')).toBeTruthy();
    expect(screen.getByText('Google Drive')).toBeTruthy();
  });
});
