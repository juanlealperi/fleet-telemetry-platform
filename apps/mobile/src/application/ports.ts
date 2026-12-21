import type { PositionEvent, TelemetryBatch } from '@fleet/contracts';
import type { LocationFix } from '../domain/location-fix';

export interface OutboxStats {
  pending: number;
  inflight: number;
  dead: number;
  oldestPendingAt: string | null;
}

export interface Rejection {
  eventId: string;
  reason: string;
}

/**
 * Outbox persistente (SQLite). Toda lectura GPS se escribe aquí ANTES de intentar enviarla.
 * Estados: pending -> inflight (con lease) -> [borrado al ser aceptado] | dead (rechazo permanente).
 */
export interface OutboxRepository {
  append(event: PositionEvent): Promise<void>;
  /**
   * Reclama hasta `limit` eventos pendientes (o inflight con lease vencido: la app murió a mitad de
   * un envío) en orden cronológico y los marca inflight hasta `now + leaseMs`.
   */
  claimBatch(limit: number, leaseMs: number, now: number): Promise<PositionEvent[]>;
  acknowledge(eventIds: string[]): Promise<void>;
  reject(rejections: Rejection[]): Promise<void>;
  release(eventIds: string[], error: string): Promise<void>;
  /** Política de capacidad: si se supera, descarta los pendientes más antiguos. Devuelve cuántos. */
  enforceCapacity(maxRows: number): Promise<number>;
  stats(): Promise<OutboxStats>;
}

export type SendResult =
  | { kind: 'accepted'; acceptedIds: string[]; rejected: { index: number; reason: string }[] }
  | { kind: 'retryable'; reason: string; retryAfterMs?: number }
  | { kind: 'fatal'; reason: string; status: number };

export interface TelemetryGateway {
  send(batch: TelemetryBatch): Promise<SendResult>;
}

export interface ConnectivityMonitor {
  isOnline(): boolean;
  subscribe(listener: (online: boolean) => void): () => void;
}

export interface LocationSource {
  readonly kind: 'gps' | 'simulated';
  start(onFix: (fix: LocationFix) => void): Promise<void>;
  stop(): Promise<void>;
}

export interface Clock {
  now(): number;
}

export interface IdGenerator {
  uuid(): string;
}
