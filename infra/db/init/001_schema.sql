-- =============================================================================
-- Esquema de persistencia — TimescaleDB (PostgreSQL + series de tiempo)
-- Justificación completa en README.md > "Persistencia".
-- =============================================================================
CREATE EXTENSION IF NOT EXISTS timescaledb;

-- -----------------------------------------------------------------------------
-- Histórico de posiciones (alta frecuencia, append-only) -> HYPERTABLE
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS vehicle_positions (
  time         timestamptz      NOT NULL,           -- hora del dispositivo (recordedAt)
  vehicle_id   text             NOT NULL,
  event_id     uuid             NOT NULL,           -- generado en el dispositivo: llave de idempotencia
  device_id    text             NOT NULL,
  driver_id    text,
  lat          double precision NOT NULL,
  lng          double precision NOT NULL,
  speed_kmh    real,
  heading_deg  real,
  accuracy_m   real,
  battery_pct  real,
  received_at  timestamptz      NOT NULL DEFAULT now()
);

-- Particionado automático en "chunks" diarios: inserts siempre calientes en memoria y borrado
-- de datos viejos por chunk (DROP) en vez de DELETE masivo.
SELECT create_hypertable('vehicle_positions', by_range('time', INTERVAL '1 day'), if_not_exists => TRUE);

-- Idempotencia autoritativa: reintentos del móvil, duplicados del k6 o redelivery de Kafka
-- chocan aquí y se descartan con ON CONFLICT DO NOTHING. (Debe incluir la columna de partición.)
CREATE UNIQUE INDEX IF NOT EXISTS ux_positions_vehicle_event ON vehicle_positions (vehicle_id, event_id, time);
CREATE INDEX IF NOT EXISTS ix_positions_vehicle_time ON vehicle_positions (vehicle_id, time DESC);

-- Compresión columnar (típicamente >90% en telemetría) segmentada por vehículo.
ALTER TABLE vehicle_positions SET (
  timescaledb.compress,
  timescaledb.compress_segmentby = 'vehicle_id',
  timescaledb.compress_orderby = 'time DESC'
);
SELECT add_compression_policy('vehicle_positions', INTERVAL '7 days', if_not_exists => TRUE);
SELECT add_retention_policy('vehicle_positions', INTERVAL '180 days', if_not_exists => TRUE);

-- Agregado continuo: actividad por vehículo cada 5 minutos (base para analítica / dashboards
-- históricos sin escanear el crudo). En la plataforma real este rol lo cumple Druid.
CREATE MATERIALIZED VIEW IF NOT EXISTS vehicle_activity_5m
WITH (timescaledb.continuous) AS
SELECT time_bucket(INTERVAL '5 minutes', time) AS bucket,
       vehicle_id,
       count(*)                 AS samples,
       avg(speed_kmh)           AS avg_speed_kmh,
       max(speed_kmh)           AS max_speed_kmh,
       last(lat, time)          AS last_lat,
       last(lng, time)          AS last_lng
  FROM vehicle_positions
 GROUP BY bucket, vehicle_id
WITH NO DATA;

SELECT add_continuous_aggregate_policy('vehicle_activity_5m',
  start_offset => INTERVAL '1 day',
  end_offset => INTERVAL '5 minutes',
  schedule_interval => INTERVAL '5 minutes',
  if_not_exists => TRUE);

-- -----------------------------------------------------------------------------
-- Estado actual por vehículo (read model, 1 fila por vehículo, upsert monotónico)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS vehicle_state (
  vehicle_id         text PRIMARY KEY,
  driver_id          text,
  lat                double precision NOT NULL,
  lng                double precision NOT NULL,
  speed_kmh          real             NOT NULL DEFAULT 0,
  heading_deg        real,
  battery_pct        real,
  motion             text             NOT NULL CHECK (motion IN ('moving', 'stopped')),
  stopped_since      timestamptz,
  zone_ids           text[]           NOT NULL DEFAULT '{}',
  stop_alert_raised  boolean          NOT NULL DEFAULT false,
  last_event_id      uuid             NOT NULL,
  last_seen_at       timestamptz      NOT NULL,
  updated_at         timestamptz      NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_vehicle_state_last_seen ON vehicle_state (last_seen_at);

-- -----------------------------------------------------------------------------
-- Zonas críticas (geocercas circulares). En producción: PostGIS + polígonos.
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS critical_zones (
  zone_id   text PRIMARY KEY,
  name      text             NOT NULL,
  lat       double precision NOT NULL,
  lng       double precision NOT NULL,
  radius_m  double precision NOT NULL CHECK (radius_m > 0)
);

-- -----------------------------------------------------------------------------
-- Alertas (idempotentes: un evento origen genera como máximo una alerta por tipo)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS alerts (
  alert_id         uuid PRIMARY KEY,
  type             text        NOT NULL,
  severity         text        NOT NULL,
  vehicle_id       text        NOT NULL,
  zone_id          text,
  message          text        NOT NULL,
  triggered_at     timestamptz NOT NULL,
  source_event_id  uuid        NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (source_event_id, type)
);
CREATE INDEX IF NOT EXISTS ix_alerts_created ON alerts (created_at DESC);
CREATE INDEX IF NOT EXISTS ix_alerts_vehicle ON alerts (vehicle_id, created_at DESC);
