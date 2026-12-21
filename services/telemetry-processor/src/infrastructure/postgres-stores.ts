import type { Alert, CriticalZone, TelemetryRecord, VehicleState } from '@fleet/contracts';
import type { Pool, PoolClient } from 'pg';
import type {
  AlertWriter,
  PositionWriter,
  TransactionalStores,
  UnitOfWork,
  VehicleStateStore,
  ZoneProvider,
} from '../application/ports.js';

const iso = (d: Date | string | null): string | null =>
  d === null ? null : (d instanceof Date ? d : new Date(d)).toISOString();

/**
 * Inserción masiva con UNNEST: un único round-trip por lote (vs. N INSERTs). Con miles de dispositivos
 * esto es la diferencia entre ~500 y ~50.000 filas/s por consumidor.
 */
class PgPositionWriter implements PositionWriter {
  constructor(private readonly db: PoolClient) {}

  async insertIgnoringDuplicates(records: TelemetryRecord[]): Promise<Set<string>> {
    if (records.length === 0) return new Set();
    const col = <T>(f: (r: TelemetryRecord) => T) => records.map(f);
    const { rows } = await this.db.query<{ event_id: string }>(
      `INSERT INTO vehicle_positions
         (time, vehicle_id, event_id, device_id, driver_id, lat, lng, speed_kmh, heading_deg, accuracy_m, battery_pct, received_at)
       SELECT * FROM unnest(
         $1::timestamptz[], $2::text[], $3::uuid[], $4::text[], $5::text[], $6::float8[], $7::float8[],
         $8::float4[], $9::float4[], $10::float4[], $11::float4[], $12::timestamptz[])
       ON CONFLICT DO NOTHING
       RETURNING event_id`,
      [
        col((r) => r.recordedAt),
        col((r) => r.vehicleId),
        col((r) => r.eventId),
        col((r) => r.deviceId),
        col((r) => r.driverId ?? null),
        col((r) => r.lat),
        col((r) => r.lng),
        col((r) => r.speedKmh ?? null),
        col((r) => r.headingDeg ?? null),
        col((r) => r.accuracyM ?? null),
        col((r) => r.batteryPct ?? null),
        col((r) => r.receivedAt),
      ],
    );
    return new Set(rows.map((r) => r.event_id));
  }
}

interface VehicleStateRow {
  vehicle_id: string;
  driver_id: string | null;
  lat: number;
  lng: number;
  speed_kmh: number;
  heading_deg: number | null;
  battery_pct: number | null;
  motion: 'moving' | 'stopped';
  stopped_since: Date | null;
  zone_ids: string[];
  stop_alert_raised: boolean;
  last_event_id: string;
  last_seen_at: Date;
  updated_at: Date;
}

export const VEHICLE_STATE_COLUMNS = `vehicle_id, driver_id, lat, lng, speed_kmh, heading_deg, battery_pct, motion,
  stopped_since, zone_ids, stop_alert_raised, last_event_id, last_seen_at, updated_at`;

export function rowToVehicleState(r: VehicleStateRow): VehicleState {
  return {
    vehicleId: r.vehicle_id,
    driverId: r.driver_id,
    lat: r.lat,
    lng: r.lng,
    speedKmh: r.speed_kmh,
    headingDeg: r.heading_deg,
    batteryPct: r.battery_pct,
    motion: r.motion,
    stoppedSince: iso(r.stopped_since),
    zoneIds: r.zone_ids,
    stopAlertRaised: r.stop_alert_raised,
    lastEventId: r.last_event_id,
    lastSeenAt: iso(r.last_seen_at)!,
    updatedAt: iso(r.updated_at)!,
  };
}

class PgVehicleStateStore implements VehicleStateStore {
  constructor(private readonly db: PoolClient) {}

  async findByVehicleIds(vehicleIds: string[]): Promise<Map<string, VehicleState>> {
    const { rows } = await this.db.query<VehicleStateRow>(
      `SELECT ${VEHICLE_STATE_COLUMNS} FROM vehicle_state WHERE vehicle_id = ANY($1::text[])`,
      [vehicleIds],
    );
    return new Map(rows.map((r) => [r.vehicle_id, rowToVehicleState(r)]));
  }

  async upsertMany(states: VehicleState[]): Promise<void> {
    if (states.length === 0) return;
    const payload = states.map((s) => ({
      vehicle_id: s.vehicleId,
      driver_id: s.driverId,
      lat: s.lat,
      lng: s.lng,
      speed_kmh: s.speedKmh,
      heading_deg: s.headingDeg,
      battery_pct: s.batteryPct,
      motion: s.motion,
      stopped_since: s.stoppedSince,
      zone_ids: s.zoneIds,
      stop_alert_raised: s.stopAlertRaised,
      last_event_id: s.lastEventId,
      last_seen_at: s.lastSeenAt,
      updated_at: s.updatedAt,
    }));
    // WHERE ... < EXCLUDED.last_seen_at: upsert monotónico, protege ante rebalanceos de Kafka en los
    // que dos consumidores procesan brevemente la misma partición.
    await this.db.query(
      `INSERT INTO vehicle_state (${VEHICLE_STATE_COLUMNS})
       SELECT ${VEHICLE_STATE_COLUMNS} FROM jsonb_to_recordset($1::jsonb) AS x(
         vehicle_id text, driver_id text, lat float8, lng float8, speed_kmh float4, heading_deg float4,
         battery_pct float4, motion text, stopped_since timestamptz, zone_ids text[], stop_alert_raised boolean,
         last_event_id uuid, last_seen_at timestamptz, updated_at timestamptz)
       ON CONFLICT (vehicle_id) DO UPDATE SET
         driver_id = EXCLUDED.driver_id, lat = EXCLUDED.lat, lng = EXCLUDED.lng, speed_kmh = EXCLUDED.speed_kmh,
         heading_deg = EXCLUDED.heading_deg, battery_pct = EXCLUDED.battery_pct, motion = EXCLUDED.motion,
         stopped_since = EXCLUDED.stopped_since, zone_ids = EXCLUDED.zone_ids,
         stop_alert_raised = EXCLUDED.stop_alert_raised, last_event_id = EXCLUDED.last_event_id,
         last_seen_at = EXCLUDED.last_seen_at, updated_at = EXCLUDED.updated_at
       WHERE vehicle_state.last_seen_at < EXCLUDED.last_seen_at`,
      [JSON.stringify(payload)],
    );
  }
}

class PgAlertWriter implements AlertWriter {
  constructor(private readonly db: PoolClient) {}

  async insertMany(alerts: Alert[]): Promise<void> {
    if (alerts.length === 0) return;
    const payload = alerts.map((a) => ({
      alert_id: a.alertId,
      type: a.type,
      severity: a.severity,
      vehicle_id: a.vehicleId,
      zone_id: a.zoneId,
      message: a.message,
      triggered_at: a.triggeredAt,
      source_event_id: a.sourceEventId,
    }));
    await this.db.query(
      `INSERT INTO alerts (alert_id, type, severity, vehicle_id, zone_id, message, triggered_at, source_event_id)
       SELECT * FROM jsonb_to_recordset($1::jsonb) AS x(
         alert_id uuid, type text, severity text, vehicle_id text, zone_id text, message text,
         triggered_at timestamptz, source_event_id uuid)
       ON CONFLICT DO NOTHING`,
      [JSON.stringify(payload)],
    );
  }
}

export class PgUnitOfWork implements UnitOfWork {
  constructor(private readonly pool: Pool) {}

  async run<T>(work: (stores: TransactionalStores) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const result = await work({
        positions: new PgPositionWriter(client),
        states: new PgVehicleStateStore(client),
        alerts: new PgAlertWriter(client),
      });
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }
}

/** Zonas críticas cacheadas: cambian rara vez y se consultan en cada lote. */
export class CachedPgZoneProvider implements ZoneProvider {
  private cache: { zones: CriticalZone[]; expiresAt: number } | null = null;

  constructor(
    private readonly pool: Pool,
    private readonly ttlMs = 60_000,
  ) {}

  async getZones(): Promise<CriticalZone[]> {
    if (this.cache && this.cache.expiresAt > Date.now()) return this.cache.zones;
    const { rows } = await this.pool.query<{ zone_id: string; name: string; lat: number; lng: number; radius_m: number }>(
      'SELECT zone_id, name, lat, lng, radius_m FROM critical_zones',
    );
    const zones = rows.map((r) => ({
      zoneId: r.zone_id,
      name: r.name,
      center: { lat: r.lat, lng: r.lng },
      radiusM: r.radius_m,
    }));
    this.cache = { zones, expiresAt: Date.now() + this.ttlMs };
    return zones;
  }
}
