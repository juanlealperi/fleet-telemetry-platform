import type { RecentEventCache } from '../application/ports.js';

/**
 * Cache LRU+TTL en memoria acotada. Por instancia (no compartida entre réplicas): solo reduce carga
 * en Kafka ante reintentos inmediatos. En producción podría reemplazarse por Redis/ElastiCache
 * sin tocar el caso de uso (mismo puerto).
 */
export class TtlEventCache implements RecentEventCache {
  private readonly entries = new Map<string, number>();

  constructor(
    private readonly maxEntries = 200_000,
    private readonly ttlMs = 10 * 60_000,
    private readonly now: () => number = Date.now,
  ) {}

  filterUnseen(eventIds: string[]): Set<string> {
    const t = this.now();
    const unseen = new Set<string>();
    for (const id of eventIds) {
      const expiresAt = this.entries.get(id);
      if (expiresAt === undefined || expiresAt < t) unseen.add(id);
    }
    return unseen;
  }

  markSeen(eventIds: string[]): void {
    const expiresAt = this.now() + this.ttlMs;
    for (const id of eventIds) {
      this.entries.delete(id); // re-inserta al final (orden LRU por inserción)
      this.entries.set(id, expiresAt);
    }
    while (this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
  }
}
