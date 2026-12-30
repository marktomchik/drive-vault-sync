import { SyncQueueItem } from "./types";

/**
 * Remembers which files could not be sent because the connection was gone, so that a sync starts as soon as it is
 * back, also after a restart. Only the names are kept: a sync always reads the current content.
 */
export class OfflineSyncQueue {
  constructor(
    private load: () => SyncQueueItem[],
    private save: (items: SyncQueueItem[]) => Promise<void>,
    private deviceId: () => string
  ) {}

  async enqueue(type: SyncQueueItem["type"], path: string): Promise<void> {
    const others = this.load().filter((item) => item.type !== type || item.path !== path);
    const now = Date.now();
    await this.save([...others, { id: `${now}-${type}-${path}`, type, path, createdAt: now, deviceId: this.deviceId() }]);
  }

  async clear(): Promise<void> {
    if (this.load().length > 0) await this.save([]);
  }
}
