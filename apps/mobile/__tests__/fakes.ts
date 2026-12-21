import type { PositionEvent, TelemetryBatch } from '@fleet/contracts';
import type {
  ConnectivityMonitor,
  OutboxRepository,
  OutboxStats,
  Rejection,
  SendResult,
  TelemetryGateway,
} from '../src/application/ports';

type Row = { event: PositionEvent; status: 'pending' | 'inflight' | 'dead'; leasedUntil: number | null; attempts: number };

/** Fake con la MISMA semántica que SqliteOutboxRepository (orden cronológico, leases, dead). */
export class InMemoryOutbox implements OutboxRepository {
  rows = new Map<string, Row>();

  async append(event: PositionEvent) {
    if (!this.rows.has(event.eventId)) this.rows.set(event.eventId, { event, status: 'pending', leasedUntil: null, attempts: 0 });
  }
  async claimBatch(limit: number, leaseMs: number, now: number) {
    const claimable = [...this.rows.values()]
      .filter((r) => r.status === 'pending' || (r.status === 'inflight' && (r.leasedUntil ?? 0) < now))
      .sort((a, b) => a.event.recordedAt.localeCompare(b.event.recordedAt))
      .slice(0, limit);
    claimable.forEach((r) => {
      r.status = 'inflight';
      r.leasedUntil = now + leaseMs;
    });
    return claimable.map((r) => r.event);
  }
  async acknowledge(ids: string[]) {
    ids.forEach((id) => this.rows.delete(id));
  }
  async reject(rejections: Rejection[]) {
    rejections.forEach((r) => {
      const row = this.rows.get(r.eventId);
      if (row) row.status = 'dead';
    });
  }
  async release(ids: string[]) {
    ids.forEach((id) => {
      const row = this.rows.get(id);
      if (row) Object.assign(row, { status: 'pending', leasedUntil: null, attempts: row.attempts + 1 });
    });
  }
  async enforceCapacity(maxRows: number) {
    const live = [...this.rows.values()].filter((r) => r.status !== 'dead');
    const overflow = live.length - maxRows;
    if (overflow <= 0) return 0;
    live
      .filter((r) => r.status === 'pending')
      .sort((a, b) => a.event.recordedAt.localeCompare(b.event.recordedAt))
      .slice(0, overflow)
      .forEach((r) => this.rows.delete(r.event.eventId));
    return overflow;
  }
  async stats(): Promise<OutboxStats> {
    const by = (s: Row['status']) => [...this.rows.values()].filter((r) => r.status === s).length;
    return { pending: by('pending'), inflight: by('inflight'), dead: by('dead'), oldestPendingAt: null };
  }
  count(status: Row['status']) {
    return [...this.rows.values()].filter((r) => r.status === status).length;
  }
}

/** Gateway programable: cola de respuestas; por defecto acepta todo. */
export class ScriptedGateway implements TelemetryGateway {
  batches: TelemetryBatch[] = [];
  script: ((batch: TelemetryBatch) => SendResult)[] = [];
  delayMs = 0;

  async send(batch: TelemetryBatch): Promise<SendResult> {
    this.batches.push(batch);
    if (this.delayMs) await new Promise((r) => setTimeout(r, this.delayMs));
    const next = this.script.shift();
    return next ? next(batch) : { kind: 'accepted', acceptedIds: batch.events.map((e) => e.eventId), rejected: [] };
  }
}

export class FakeConnectivity implements ConnectivityMonitor {
  private listeners = new Set<(online: boolean) => void>();
  constructor(public online = true) {}
  isOnline() {
    return this.online;
  }
  set(online: boolean) {
    this.online = online;
    this.listeners.forEach((l) => l(online));
  }
  subscribe(l: (online: boolean) => void) {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  }
}

export class FakeClock {
  constructor(public t = Date.parse('2026-12-18T12:00:00Z')) {}
  now = () => this.t;
  advance(ms: number) {
    this.t += ms;
  }
}

let counter = 0;
export const sequentialIds = {
  uuid: () => {
    counter++;
    const hex = counter.toString(16).padStart(12, '0');
    return `00000000-0000-4000-8000-${hex}`;
  },
};

export function makeEvent(minute: number, overrides: Partial<PositionEvent> = {}): PositionEvent {
  return {
    eventId: sequentialIds.uuid(),
    vehicleId: 'TRK-900',
    recordedAt: new Date(Date.UTC(2026, 11, 18, 10, 0, minute)).toISOString(),
    lat: 4.6,
    lng: -74.08,
    speedKmh: 30,
    ...overrides,
  };
}
