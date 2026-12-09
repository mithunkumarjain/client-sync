import { shouldSyncTable } from '../tables/tableFilter.js';
import type {
  IDeltaQueueItem,
  IsTableEnabledPredicate,
  SyncProviderChannel,
  SyncedTableDefinition,
} from '../types/index.js';

export interface PendingDeltaQueueOptions {
  pendingDeltasPrefix: string;
  pendingDeltasChangedEvent: string;
  legacyPendingDeltasKey?: string;
  channels?: SyncProviderChannel[];
  tables?: SyncedTableDefinition[] | (() => SyncedTableDefinition[]);
  isTableEnabled?: IsTableEnabledPredicate;
}

export class PendingDeltaQueue {
  private readonly queues: Record<string, IDeltaQueueItem[]> = {};
  private readonly clientId: string;
  private readonly pendingDeltasPrefix: string;
  private readonly pendingDeltasChangedEvent: string;
  private readonly legacyPendingDeltasKey?: string;
  private tables: SyncedTableDefinition[] | (() => SyncedTableDefinition[]);
  private isTableEnabled?: IsTableEnabledPredicate;

  constructor(options: PendingDeltaQueueOptions) {
    this.pendingDeltasPrefix = options.pendingDeltasPrefix;
    this.pendingDeltasChangedEvent = options.pendingDeltasChangedEvent;
    this.legacyPendingDeltasKey = options.legacyPendingDeltasKey;
    this.tables = options.tables ?? [];
    this.isTableEnabled = options.isTableEnabled;
    const clientIdKey = `${this.pendingDeltasPrefix}_client_id`;
    let persistedClientId: string | null = null;
    if (typeof localStorage !== 'undefined') {
      try {
        persistedClientId = localStorage.getItem(clientIdKey);
      } catch {}
    }
    if (persistedClientId && persistedClientId.trim()) {
      this.clientId = persistedClientId;
    } else {
      this.clientId = `client_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
      if (typeof localStorage !== 'undefined') {
        try {
          localStorage.setItem(clientIdKey, this.clientId);
        } catch {}
      }
    }

    const initialChannels = options.channels ?? ['local', 'drive'];
    for (const ch of initialChannels) {
      this.queues[ch] = [];
    }
    this.loadFromStorage();
  }

  public updateTablePolicy(
    tables: SyncedTableDefinition[],
    isTableEnabled?: IsTableEnabledPredicate,
  ): void {
    this.tables = tables;
    this.isTableEnabled = isTableEnabled;
  }

  public getClientId(): string {
    return this.clientId;
  }

  public getStorageKey(channel: SyncProviderChannel): string {
    return `${this.pendingDeltasPrefix}_${channel}`;
  }

  private canSyncTableForChannel(
    tableName: string,
    channel: SyncProviderChannel,
  ): boolean {
    const resolvedTables =
      typeof this.tables === 'function' ? this.tables() : this.tables;
    const tableDef = resolvedTables.find((t) => t.name === tableName);
    const target = tableDef ?? { name: tableName, syncPolicy: 'always' as const };
    return shouldSyncTable(target, this.isTableEnabled, {
      channel,
      mode: 'push',
    });
  }

  private loadFromStorage(channel?: SyncProviderChannel): void {
    try {
      if (typeof localStorage === 'undefined') return;
      const targetChannels = channel ? [channel] : Object.keys(this.queues);
      for (const ch of targetChannels) {
        if (!this.queues[ch]) {
          this.queues[ch] = [];
        }
        const key = this.getStorageKey(ch);
        let raw = localStorage.getItem(key);
        if (!raw && (ch === 'local' || ch === 'drive') && this.legacyPendingDeltasKey) {
          raw = localStorage.getItem(this.legacyPendingDeltasKey);
        }
        if (raw) {
          const items = JSON.parse(raw);
          if (Array.isArray(items)) {
            this.queues[ch].length = 0;
            this.queues[ch].push(...items);
          }
        }
      }
    } catch (e) {
      console.warn('[client-sync] Failed loading pending deltas from storage:', e);
    }
  }

  private saveToStorage(channel?: SyncProviderChannel): void {
    try {
      if (typeof localStorage !== 'undefined') {
        const targetChannels = channel ? [channel] : Object.keys(this.queues);
        for (const ch of targetChannels) {
          if (this.queues[ch]) {
            localStorage.setItem(
              this.getStorageKey(ch),
              JSON.stringify(this.queues[ch]),
            );
          }
        }
        if (this.legacyPendingDeltasKey && this.queues.local) {
          localStorage.setItem(
            this.legacyPendingDeltasKey,
            JSON.stringify(this.queues.local),
          );
        }
      }
    } catch (e) {
      console.warn('[client-sync] Failed saving pending deltas to storage:', e);
    }

    if (typeof window !== 'undefined') {
      window.dispatchEvent(
        new CustomEvent(this.pendingDeltasChangedEvent, { detail: { channel } }),
      );
    }
  }

  public enqueueMutation(
    action: 'UPSERT' | 'DELETE',
    table: string,
    data: { id: string; [key: string]: unknown },
  ): IDeltaQueueItem {
    const timestamp = new Date().toISOString();
    const deltaItem: IDeltaQueueItem = {
      id: `delta_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
      client_id: this.clientId,
      timestamp,
      action,
      table,
      data,
    };

    let enqueued = false;
    for (const ch of Object.keys(this.queues)) {
      if (this.canSyncTableForChannel(table, ch)) {
        this.queues[ch].push(deltaItem);
        enqueued = true;
      }
    }

    if (enqueued) {
      this.saveToStorage();
    }
    return deltaItem;
  }

  public getPendingDeltas(
    channel: SyncProviderChannel = 'local',
  ): IDeltaQueueItem[] {
    if (!this.queues[channel]) {
      this.queues[channel] = [];
    }
    this.loadFromStorage(channel);
    return this.queues[channel].filter((item) =>
      this.canSyncTableForChannel(item.table, channel),
    );
  }

  public removePendingDelta(
    channel: SyncProviderChannel,
    deltaId: string,
  ): void {
    if (!this.queues[channel]) {
      this.queues[channel] = [];
    }
    this.loadFromStorage(channel);
    const queue = this.queues[channel];
    const index = queue.findIndex((delta) => delta.id === deltaId);
    if (index !== -1) {
      queue.splice(index, 1);
      this.saveToStorage(channel);
    }
  }

  public clearPendingDeltas(channel?: SyncProviderChannel): void {
    if (channel) {
      if (this.queues[channel]) {
        this.queues[channel].length = 0;
        this.saveToStorage(channel);
      }
      return;
    }
    for (const ch of Object.keys(this.queues)) {
      this.queues[ch].length = 0;
    }
    this.saveToStorage();
  }
}
