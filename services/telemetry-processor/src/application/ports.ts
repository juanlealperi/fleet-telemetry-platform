import type { Alert, AlertType, CriticalZone, TelemetryRecord, VehicleState } from '@fleet/contracts';

export interface PositionWriter {
  /** Inserta ignorando duplicados (UNIQUE vehicle_id+event_id+time). Devuelve los eventIds NUEVOS. */
  insertIgnoringDuplicates(records: TelemetryRecord[]): Promise<Set<string>>;
}

export interface VehicleStateStore {
  findByVehicleIds(vehicleIds: string[]): Promise<Map<string, VehicleState>>;
  /** Upsert monotónico: nunca sobrescribe con un estado más viejo (last_seen_at). */
  upsertMany(states: VehicleState[]): Promise<void>;
}

export interface AlertWriter {
  insertMany(alerts: Alert[]): Promise<void>;
}

export interface TransactionalStores {
  positions: PositionWriter;
  states: VehicleStateStore;
  alerts: AlertWriter;
}

/** Unidad de trabajo: todo lo que se escribe para un lote se confirma o se revierte junto. */
export interface UnitOfWork {
  run<T>(work: (stores: TransactionalStores) => Promise<T>): Promise<T>;
}

export interface ZoneProvider {
  getZones(): Promise<CriticalZone[]>;
}

/** Publica cambios de estado y alertas para consumidores en tiempo real (fleet-api -> SSE). */
export interface FleetEventPublisher {
  publish(states: VehicleState[], alerts: Alert[]): Promise<void>;
}

/** Id determinista para que un reproceso del mismo evento produzca la MISMA alerta (idempotencia). */
export type AlertIdFactory = (sourceEventId: string, type: AlertType) => string;
