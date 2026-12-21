import type { Alert, CriticalZone, FleetStats, PositionPoint, VehicleState } from '@fleet/contracts';
import type { Pool } from 'pg';
import type { AlertQuery, FleetReadModel, TrackQuery } from '../application/ports.js';

const iso = (d: Date | null) => (d ? d.toISOString() : null);

const STATE_COLUMNS = `vehicle_id, driver_id, lat, lng, speed_kmh, heading_deg, battery_pct, motion,
  stopped_since, zone_ids, stop_alert_raised, last_event_id, last_seen_at, updated_at`;

interface StateRow {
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

const toState = (r: StateRow): VehicleState => ({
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
});

interface AlertRow {
  alert_id: string;
  type: Alert['type'];
  severity: Alert['severity'];
  vehicle_id: string;
  zone_id: string | null;
  message: string;
  triggered_at: Date;
  source_event_id: string;
}

export class PgFleetReadModel implements FleetReadModel {
  constructor(private readonly pool: Pool) {}

  async listVehicleStates(): Promise<VehicleState[]> {
    const { rows } = await this.pool.query<StateRow>(`SELECT ${STATE_COLUMNS} FROM vehicle_state ORDER BY vehicle_id`);
    return rows.map(toState);
  }

  async getVehicleState(vehicleId: string): Promise<VehicleState | null> {
    const { rows } = await this.pool.query<StateRow>(
      `SELECT ${STATE_COLUMNS} FROM vehicle_state WHERE vehicle_id = $1`,
      [vehicleId],
    );
    return rows[0] ? toState(rows[0]) : null;
  }

  async listAlerts(q: AlertQuery): Promise<Alert[]> {
    const { rows } = await this.pool.query<AlertRow>(
      `SELECT alert_id, type, severity, vehicle_id, zone_id, message, triggered_at, source_event_id
         FROM alerts
        WHERE ($1::text IS NULL OR type = $1)
          AND ($2::text IS NULL OR vehicle_id = $2)
          AND ($3::int IS NULL OR created_at >= now() - make_interval(mins => $3))
        ORDER BY created_at DESC
        LIMIT $4`,
      [q.type ?? null, q.vehicleId ?? null, q.sinceMinutes ?? null, q.limit],
    );
    return rows.map((r) => ({
      alertId: r.alert_id,
      type: r.type,
      severity: r.severity,
      vehicleId: r.vehicle_id,
      zoneId: r.zone_id,
      message: r.message,
      triggeredAt: r.triggered_at.toISOString(),
      sourceEventId: r.source_event_id,
    }));
  }

  async listZones(): Promise<CriticalZone[]> {
    const { rows } = await this.pool.query<{ zone_id: string; name: string; lat: number; lng: number; radius_m: number }>(
      'SELECT zone_id, name, lat, lng, radius_m FROM critical_zones ORDER BY name',
    );
    return rows.map((r) => ({ zoneId: r.zone_id, name: r.name, center: { lat: r.lat, lng: r.lng }, radiusM: r.radius_m }));
  }

  /** Recorrido downsampleado con time_bucket (TimescaleDB): N puntos por ventana en vez de miles crudos. */
  async getTrack(q: TrackQuery): Promise<PositionPoint[]> {
    const { rows } = await this.pool.query<{ bucket: Date; lat: number; lng: number; speed_kmh: number | null }>(
      `SELECT time_bucket(make_interval(secs => $4), time) AS bucket,
              last(lat, time) AS lat, last(lng, time) AS lng, avg(speed_kmh)::float8 AS speed_kmh
         FROM vehicle_positions
        WHERE vehicle_id = $1 AND time >= $2 AND time <= $3
        GROUP BY bucket
        ORDER BY bucket`,
      [q.vehicleId, q.from, q.to, q.bucketSeconds],
    );
    return rows.map((r) => ({ recordedAt: r.bucket.toISOString(), lat: r.lat, lng: r.lng, speedKmh: r.speed_kmh }));
  }

  async stats(): Promise<FleetStats> {
    const { rows } = await this.pool.query<{ positions: string; distinct_events: string; vehicles: string; alerts: string }>(
      `SELECT (SELECT count(*) FROM vehicle_positions) AS positions,
              (SELECT count(DISTINCT event_id) FROM vehicle_positions) AS distinct_events,
              (SELECT count(*) FROM vehicle_state) AS vehicles,
              (SELECT count(*) FROM alerts) AS alerts`,
    );
    const r = rows[0]!;
    return {
      positionsStored: Number(r.positions),
      distinctEvents: Number(r.distinct_events),
      vehicles: Number(r.vehicles),
      alerts: Number(r.alerts),
    };
  }
}
