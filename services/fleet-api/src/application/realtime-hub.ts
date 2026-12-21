import type { Alert, FleetStreamEvent, VehicleState, VehicleView } from '@fleet/contracts';

export type StreamListener = (event: FleetStreamEvent) => void;

/**
 * Fan-out en memoria hacia los clientes SSE conectados a ESTA instancia.
 * Coalescing: los cambios de estado se agrupan por vehículo y se emiten cada `flushIntervalMs`
 * (solo el último estado importa). Las alertas se emiten inmediatamente.
 */
export class RealtimeHub {
  private readonly listeners = new Set<StreamListener>();
  private readonly pending = new Map<string, VehicleState>();
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(
    private readonly toView: (state: VehicleState) => VehicleView,
    private readonly flushIntervalMs = 1_000,
  ) {}

  start(): void {
    this.timer ??= setInterval(() => this.flush(), this.flushIntervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  subscribe(listener: StreamListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  get subscribers(): number {
    return this.listeners.size;
  }

  onVehicleState(state: VehicleState): void {
    const current = this.pending.get(state.vehicleId);
    if (!current || current.lastSeenAt < state.lastSeenAt) this.pending.set(state.vehicleId, state);
  }

  onAlert(alert: Alert): void {
    this.broadcast({ type: 'alert', alert });
  }

  flush(): void {
    if (this.pending.size === 0) return;
    const vehicles = [...this.pending.values()].map(this.toView);
    this.pending.clear();
    if (this.listeners.size > 0) this.broadcast({ type: 'vehicles', vehicles });
  }

  private broadcast(event: FleetStreamEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch {
        this.listeners.delete(listener); // un cliente roto no debe afectar a los demás
      }
    }
  }
}
