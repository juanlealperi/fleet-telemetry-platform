import type { Alert, CriticalZone, VehicleView } from '@fleet/contracts';
import { CircuitBreaker, retry } from '@fleet/resilience';
import type { AlertSearch, FleetDataSource, FleetSummary, VehicleSearch } from '../application/ports.js';

class HttpStatusError extends Error {
  constructor(readonly status: number) {
    super(`fleet-api responded ${status}`);
  }
}

const isServerSideFailure = (e: unknown) => !(e instanceof HttpStatusError && e.status < 500);

/**
 * Adaptador HTTP hacia fleet-api (lado de lectura).
 * Breaker + retry con backoff: las lecturas son idempotentes (GET), así que reintentar es seguro.
 * El breaker envuelve los reintentos para no amplificar la carga sobre un servicio caído.
 */
export class HttpFleetDataSource implements FleetDataSource {
  constructor(
    private readonly baseUrl: string,
    readonly breaker: CircuitBreaker,
  ) {}

  private get<T>(path: string, query: Record<string, unknown> = {}): Promise<T | null> {
    const url = new URL(path, this.baseUrl);
    for (const [k, v] of Object.entries(query)) if (v !== undefined && v !== null) url.searchParams.set(k, String(v));

    return this.breaker.execute((signal) =>
      retry(
        async () => {
          const res = await fetch(url, { signal, headers: { accept: 'application/json' } });
          if (res.status === 404) return null;
          if (!res.ok) throw new HttpStatusError(res.status);
          return (await res.json()) as T;
        },
        { retries: 2, backoff: { baseMs: 150, maxMs: 1_000 }, shouldRetry: (e) => isServerSideFailure(e) && !signal.aborted },
      ),
    );
  }

  async findVehicles(search: VehicleSearch): Promise<VehicleView[]> {
    return (await this.get<VehicleView[]>('/v1/vehicles', { ...search })) ?? [];
  }

  getVehicle(vehicleId: string): Promise<VehicleView | null> {
    return this.get<VehicleView>(`/v1/vehicles/${encodeURIComponent(vehicleId)}`);
  }

  async listZones(): Promise<CriticalZone[]> {
    return (await this.get<CriticalZone[]>('/v1/zones')) ?? [];
  }

  async listAlerts(search: AlertSearch): Promise<Alert[]> {
    return (await this.get<Alert[]>('/v1/alerts', { ...search })) ?? [];
  }

  async summary(): Promise<FleetSummary> {
    const s = await this.get<FleetSummary>('/v1/fleet/summary');
    if (!s) throw new Error('fleet summary unavailable');
    return s;
  }
}

export const isFleetApiFailure = isServerSideFailure;
