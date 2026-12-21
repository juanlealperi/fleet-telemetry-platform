import type { PositionEvent } from '@fleet/contracts';
import * as SQLite from 'expo-sqlite';
import type { OutboxRepository, OutboxStats, Rejection } from '../application/ports';

const SCHEMA = `
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
CREATE TABLE IF NOT EXISTS outbox (
  event_id     TEXT PRIMARY KEY NOT NULL,
  recorded_at  TEXT NOT NULL,
  payload      TEXT NOT NULL,
  status       TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'inflight', 'dead')),
  attempts     INTEGER NOT NULL DEFAULT 0,
  leased_until INTEGER,
  last_error   TEXT,
  created_at   INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_outbox_status_recorded ON outbox (status, recorded_at);
`;

const DEAD_RETENTION_MS = 7 * 24 * 3_600_000;

export async function openOutboxDatabase(name = 'fleet-outbox.db'): Promise<SQLite.SQLiteDatabase> {
  const db = await SQLite.openDatabaseAsync(name);
  await db.execAsync(SCHEMA);
  return db;
}

const placeholders = (n: number) => Array.from({ length: n }, () => '?').join(',');

/**
 * Outbox en SQLite (WAL). Por qué SQLite y no AsyncStorage: escrituras transaccionales y atómicas,
 * consultas por índice (no se carga todo el backlog en memoria) y supervivencia a cierres abruptos.
 */
export class SqliteOutboxRepository implements OutboxRepository {
  constructor(private readonly db: SQLite.SQLiteDatabase) {}

  async append(event: PositionEvent): Promise<void> {
    await this.db.runAsync(
      `INSERT OR IGNORE INTO outbox (event_id, recorded_at, payload, status, created_at) VALUES (?, ?, ?, 'pending', ?)`,
      event.eventId,
      event.recordedAt,
      JSON.stringify(event),
      Date.now(),
    );
  }

  async claimBatch(limit: number, leaseMs: number, now: number): Promise<PositionEvent[]> {
    let rows: { event_id: string; payload: string }[] = [];
    // Transacción exclusiva: la tarea de background y la UI pueden intentar reclamar a la vez.
    await this.db.withExclusiveTransactionAsync(async (tx) => {
      rows = await tx.getAllAsync<{ event_id: string; payload: string }>(
        `SELECT event_id, payload FROM outbox
          WHERE status = 'pending' OR (status = 'inflight' AND leased_until < ?)
          ORDER BY recorded_at LIMIT ?`,
        now,
        limit,
      );
      if (rows.length) {
        await tx.runAsync(
          `UPDATE outbox SET status = 'inflight', leased_until = ? WHERE event_id IN (${placeholders(rows.length)})`,
          now + leaseMs,
          ...rows.map((r) => r.event_id),
        );
      }
    });
    return rows.map((r) => JSON.parse(r.payload) as PositionEvent);
  }

  async acknowledge(eventIds: string[]): Promise<void> {
    if (!eventIds.length) return;
    await this.db.runAsync(`DELETE FROM outbox WHERE event_id IN (${placeholders(eventIds.length)})`, ...eventIds);
  }

  async reject(rejections: Rejection[]): Promise<void> {
    if (!rejections.length) return;
    await this.db.withTransactionAsync(async () => {
      for (const r of rejections) {
        await this.db.runAsync(
          `UPDATE outbox SET status = 'dead', leased_until = NULL, last_error = ? WHERE event_id = ?`,
          r.reason.slice(0, 500),
          r.eventId,
        );
      }
    });
  }

  async release(eventIds: string[], error: string): Promise<void> {
    if (!eventIds.length) return;
    await this.db.runAsync(
      `UPDATE outbox SET status = 'pending', leased_until = NULL, attempts = attempts + 1, last_error = ?
        WHERE event_id IN (${placeholders(eventIds.length)})`,
      error.slice(0, 500),
      ...eventIds,
    );
  }

  async enforceCapacity(maxRows: number): Promise<number> {
    await this.db.runAsync(`DELETE FROM outbox WHERE status = 'dead' AND created_at < ?`, Date.now() - DEAD_RETENTION_MS);
    const row = await this.db.getFirstAsync<{ n: number }>(`SELECT COUNT(*) AS n FROM outbox WHERE status != 'dead'`);
    const overflow = (row?.n ?? 0) - maxRows;
    if (overflow <= 0) return 0;
    // Política: se descartan los puntos MÁS ANTIGUOS (el estado reciente vale más para operación).
    const result = await this.db.runAsync(
      `DELETE FROM outbox WHERE event_id IN (
         SELECT event_id FROM outbox WHERE status = 'pending' ORDER BY recorded_at LIMIT ?)`,
      overflow,
    );
    return result.changes;
  }

  async stats(): Promise<OutboxStats> {
    const counts = await this.db.getAllAsync<{ status: string; n: number }>(
      `SELECT status, COUNT(*) AS n FROM outbox GROUP BY status`,
    );
    const oldest = await this.db.getFirstAsync<{ recorded_at: string | null }>(
      `SELECT MIN(recorded_at) AS recorded_at FROM outbox WHERE status = 'pending'`,
    );
    const by = (s: string) => counts.find((c) => c.status === s)?.n ?? 0;
    return { pending: by('pending'), inflight: by('inflight'), dead: by('dead'), oldestPendingAt: oldest?.recorded_at ?? null };
  }
}
