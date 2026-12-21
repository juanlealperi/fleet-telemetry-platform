import { AppState, type AppStateStatus } from 'react-native';
import type { ConnectivityMonitor } from '../application/ports';
import type { RecordPositionUseCase } from '../application/record-position';
import type { SyncEngine } from '../application/sync-engine';

export interface SchedulerOptions {
  intervalMs: number;
  /** Envía apenas se acumulan N puntos nuevos (sin esperar al timer). */
  threshold: number;
}

/**
 * Disparadores del motor de sync (adaptador dependiente de React Native):
 * reconexión, timer periódico, app vuelve a primer plano y umbral de puntos acumulados.
 */
export class SyncScheduler {
  private disposers: (() => void)[] = [];
  private recordedSinceFlush = 0;

  constructor(
    private readonly engine: SyncEngine,
    private readonly connectivity: ConnectivityMonitor,
    private readonly recordPosition: RecordPositionUseCase,
    private readonly options: SchedulerOptions,
  ) {}

  start(): void {
    if (this.disposers.length) return;
    const flush = (trigger: Parameters<SyncEngine['flush']>[0]) => {
      this.recordedSinceFlush = 0;
      void this.engine.flush(trigger);
    };

    this.disposers.push(this.connectivity.subscribe((online) => online && flush('connectivity')));

    const timer = setInterval(() => flush('interval'), this.options.intervalMs);
    this.disposers.push(() => clearInterval(timer));

    const sub = AppState.addEventListener('change', (s: AppStateStatus) => s === 'active' && flush('foreground'));
    this.disposers.push(() => sub.remove());

    this.disposers.push(
      this.recordPosition.onRecorded(() => {
        if (++this.recordedSinceFlush >= this.options.threshold) flush('threshold');
      }),
    );

    flush('foreground');
  }

  stop(): void {
    this.disposers.forEach((d) => d());
    this.disposers = [];
  }
}
