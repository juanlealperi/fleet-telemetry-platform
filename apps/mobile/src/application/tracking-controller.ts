import type { LocationFix } from '../domain/location-fix';
import type { LocationSource } from './ports';
import type { RecordPositionUseCase } from './record-position';

export interface TrackingState {
  tracking: boolean;
  source: LocationSource['kind'];
  lastFix: LocationFix | null;
  recorded: number;
  discarded: number;
  lastError: string | null;
}

/** Orquesta el turno del conductor: fuente de ubicación -> caso de uso RecordPosition. */
export class TrackingController {
  private active: LocationSource | null = null;
  private readonly listeners = new Set<(s: TrackingState) => void>();
  private state: TrackingState = { tracking: false, source: 'gps', lastFix: null, recorded: 0, discarded: 0, lastError: null };

  constructor(
    private readonly sources: Record<LocationSource['kind'], LocationSource>,
    private readonly recordPosition: RecordPositionUseCase,
  ) {}

  getState = () => this.state;

  subscribe(listener: (s: TrackingState) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async start(kind: LocationSource['kind']): Promise<void> {
    await this.stop();
    const source = this.sources[kind];
    this.setState({ source: kind, lastError: null });
    try {
      await source.start((fix) => void this.handleFix(fix));
      this.active = source;
      this.setState({ tracking: true });
    } catch (error) {
      this.setState({ tracking: false, lastError: error instanceof Error ? error.message : String(error) });
    }
  }

  async stop(): Promise<void> {
    if (!this.active) return;
    await this.active.stop();
    this.active = null;
    this.setState({ tracking: false });
  }

  /** Punto de entrada también para la tarea de background (fixes entregados por el SO). */
  async handleFix(fix: LocationFix): Promise<void> {
    try {
      const result = await this.recordPosition.execute(fix);
      this.setState(
        result.recorded
          ? { lastFix: fix, recorded: this.state.recorded + 1 }
          : { discarded: this.state.discarded + 1, lastError: `Lectura descartada: ${result.reason}` },
      );
    } catch (error) {
      this.setState({ lastError: error instanceof Error ? error.message : String(error) });
    }
  }

  private setState(patch: Partial<TrackingState>): void {
    this.state = { ...this.state, ...patch };
    this.listeners.forEach((l) => l(this.state));
  }
}
