import type {
  Alert,
  AlertType,
  ChatRequest,
  ChatResponse,
  CriticalZone,
  FleetStats,
  PositionPoint,
  VehicleState,
} from '@fleet/contracts';

export interface AlertQuery {
  limit: number;
  type?: AlertType | undefined;
  vehicleId?: string | undefined;
  sinceMinutes?: number | undefined;
}

export interface TrackQuery {
  vehicleId: string;
  from: Date;
  to: Date;
  bucketSeconds: number;
}

/** Read model (lado de consultas de CQRS) sobre TimescaleDB. */
export interface FleetReadModel {
  listVehicleStates(): Promise<VehicleState[]>;
  getVehicleState(vehicleId: string): Promise<VehicleState | null>;
  listAlerts(query: AlertQuery): Promise<Alert[]>;
  listZones(): Promise<CriticalZone[]>;
  getTrack(query: TrackQuery): Promise<PositionPoint[]>;
  stats(): Promise<FleetStats>;
}

/** Puerto hacia el microservicio de IA. */
export interface AssistantGateway {
  chat(request: ChatRequest): Promise<ChatResponse>;
}
