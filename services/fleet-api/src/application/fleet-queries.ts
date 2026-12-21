import type { Alert, VehicleView } from '@fleet/contracts';
import { matchesFilter, toVehicleView, type VehicleFilter } from '../domain/vehicle-view.js';
import type { AlertQuery, FleetReadModel, TrackQuery } from './ports.js';

export interface FleetSummary {
  total: number;
  moving: number;
  stopped: number;
  offline: number;
  inCriticalZones: number;
  alertsLastHour: number;
}

export class FleetQueries {
  constructor(
    private readonly readModel: FleetReadModel,
    private readonly offlineAfterMs: number,
    private readonly now: () => Date = () => new Date(),
  ) {}

  toView = (state: Parameters<typeof toVehicleView>[0]): VehicleView =>
    toVehicleView(state, this.now(), this.offlineAfterMs);

  async listVehicles(filter: VehicleFilter = {}, limit = 1_000): Promise<VehicleView[]> {
    const states = await this.readModel.listVehicleStates();
    return states
      .map(this.toView)
      .filter((v) => matchesFilter(v, filter))
      .sort((a, b) => (b.stoppedMinutes ?? -1) - (a.stoppedMinutes ?? -1))
      .slice(0, limit);
  }

  async getVehicle(vehicleId: string): Promise<VehicleView | null> {
    const state = await this.readModel.getVehicleState(vehicleId);
    return state ? this.toView(state) : null;
  }

  listAlerts = (query: AlertQuery): Promise<Alert[]> => this.readModel.listAlerts(query);
  listZones = () => this.readModel.listZones();
  getTrack = (query: TrackQuery) => this.readModel.getTrack(query);
  stats = () => this.readModel.stats();

  async summary(): Promise<FleetSummary> {
    const [vehicles, alerts] = await Promise.all([
      this.listVehicles({}, Number.MAX_SAFE_INTEGER),
      this.readModel.listAlerts({ limit: 1_000, sinceMinutes: 60 }),
    ]);
    return {
      total: vehicles.length,
      moving: vehicles.filter((v) => v.status === 'moving').length,
      stopped: vehicles.filter((v) => v.status === 'stopped').length,
      offline: vehicles.filter((v) => v.status === 'offline').length,
      inCriticalZones: vehicles.filter((v) => v.zoneIds.length > 0).length,
      alertsLastHour: alerts.length,
    };
  }
}
