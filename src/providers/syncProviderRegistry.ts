import type { ISyncProviderAdapter } from './types.js';

export class SyncProviderRegistry {
  private adapters: Map<string, ISyncProviderAdapter> = new Map();

  register(adapter: ISyncProviderAdapter): void {
    this.adapters.set(adapter.id, adapter);
  }

  unregister(id: string): void {
    this.adapters.delete(id);
  }

  get(id: string): ISyncProviderAdapter | undefined {
    return this.adapters.get(id);
  }

  getAll(): ISyncProviderAdapter[] {
    return Array.from(this.adapters.values());
  }

  getActive(): ISyncProviderAdapter[] {
    return this.getAll().filter((a) => a.isEnabled);
  }

  clear(): void {
    this.adapters.clear();
  }
}

export const syncProviderRegistry = new SyncProviderRegistry();
