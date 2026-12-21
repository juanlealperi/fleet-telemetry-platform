import { backoffDelayMs } from '../domain/backoff';
import type { Clock, ConnectivityMonitor, IdGenerator, OutboxRepository, TelemetryGateway } from './ports';

export type SyncTrigger = 'manual' | 'interval' | 'connectivity' | 'threshold' | 'foreground' | 'background';

export type SyncStatus = 'idle' | 'syncing' | 'offline' | 'backoff' | 'blocked';

export interface SyncState {
  status: SyncStatus;
  lastSyncAt: number | null;
  lastError: string | null;
  consecutiveFailures: number;
  /** No reintentar antes de este instante (backoff de red o Retry-After del servidor). */
  nextAttemptAt: number | null;
  totals: { sent: number; rejected: number; batches: number };
}

export interface FlushReport {
  trigger: SyncTrigger;
  outcome: 'drained' | 'partial' | 'skipped' | 'offline' | 'retry-later' | 'blocked';
  sent: number;
  rejected: number;
  batches: number;
  at: number;
}

export interface SyncEngineOptions {
  batchSize: number;
  /** Tope de lotes por flush: drena backlogs grandes sin bloquear el hilo JS indefinidamente. */
  maxBatchesPerFlush: number;
  leaseMs: number;
}

const DEFAULTS: SyncEngineOptions = { batchSize: 100, maxBatchesPerFlush: 50, leaseMs: 60_000 };
const FATAL_RETRY_MS = 5 * 60_000;

/**
 * Motor de sincronización offline-first.
 * - Single-flight: llamadas concurrentes (timer, reconexión, background task) comparten el mismo flush.
 * - Lotes cronológicos de <= 100 eventos (menos despertares de radio = menos batería).
 * - Aceptación parcial: los rechazos permanentes van a "dead" y NO bloquean la cola.
 * - Errores transitorios: backoff exponencial con jitter; un `Retry-After` del servidor se respeta
 *   incluso si la conectividad cambia (el servidor sabe mejor cuándo estará listo).
 */
export class SyncEngine {
  private readonly opts: SyncEngineOptions;
  private inFlight: Promise<FlushReport> | null = null;
  private serverRetryAt: number | null = null;
  private networkRetryAt: number | null = null;
  private readonly listeners = new Set<(state: SyncState) => void>();
  private state: SyncState = {
    status: 'idle',
    lastSyncAt: null,
    lastError: null,
    consecutiveFailures: 0,
    nextAttemptAt: null,
    totals: { sent: 0, rejected: 0, batches: 0 },
  };

  constructor(
    private readonly outbox: OutboxRepository,
    private readonly gateway: TelemetryGateway,
    private readonly connectivity: ConnectivityMonitor,
    private readonly clock: Clock,
    private readonly ids: IdGenerator,
    private readonly deviceId: string,
    options: Partial<SyncEngineOptions> = {},
  ) {
    this.opts = { ...DEFAULTS, ...options };
  }

  getState(): SyncState {
    return this.state;
  }

  subscribe(listener: (state: SyncState) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  flush(trigger: SyncTrigger): Promise<FlushReport> {
    if (this.inFlight) return this.inFlight;
    this.inFlight = this.doFlush(trigger).finally(() => {
      this.inFlight = null;
    });
    return this.inFlight;
  }

  private async doFlush(trigger: SyncTrigger): Promise<FlushReport> {
    const now = this.clock.now();
    const report = (outcome: FlushReport['outcome'], sent = 0, rejected = 0, batches = 0): FlushReport => ({
      trigger,
      outcome,
      sent,
      rejected,
      batches,
      at: this.clock.now(),
    });

    if (!this.connectivity.isOnline()) {
      this.setState({ status: 'offline' });
      return report('offline');
    }
    // Recuperar la red invalida el backoff de red (el fallo era nuestro), pero no un Retry-After.
    if (trigger === 'connectivity' || trigger === 'manual') this.networkRetryAt = null;
    const retryAt = Math.max(this.serverRetryAt ?? 0, this.networkRetryAt ?? 0);
    if (retryAt > now && trigger !== 'manual') return report('skipped');

    this.setState({ status: 'syncing' });
    let sent = 0;
    let rejected = 0;
    let batches = 0;

    for (let i = 0; i < this.opts.maxBatchesPerFlush; i++) {
      const events = await this.outbox.claimBatch(this.opts.batchSize, this.opts.leaseMs, this.clock.now());
      if (events.length === 0) {
        this.onSuccess();
        return report('drained', sent, rejected, batches);
      }

      const eventIds = events.map((e) => e.eventId);
      const result = await this.gateway.send({
        batchId: this.ids.uuid(),
        deviceId: this.deviceId,
        sentAt: new Date(this.clock.now()).toISOString(),
        events,
      });

      if (result.kind === 'accepted') {
        const rejections = result.rejected
          .filter((r) => events[r.index])
          .map((r) => ({ eventId: events[r.index]!.eventId, reason: r.reason }));
        const settled = new Set([...result.acceptedIds, ...rejections.map((r) => r.eventId)]);
        await this.outbox.acknowledge(result.acceptedIds);
        await this.outbox.reject(rejections);
        const unsettled = eventIds.filter((id) => !settled.has(id));
        if (unsettled.length) await this.outbox.release(unsettled, 'not acknowledged by server');
        sent += result.acceptedIds.length;
        rejected += rejections.length;
        batches++;
        this.bumpTotals(result.acceptedIds.length, rejections.length);
        continue;
      }

      await this.outbox.release(eventIds, result.reason);
      const failures = this.state.consecutiveFailures + 1;
      if (result.kind === 'retryable') {
        if (result.retryAfterMs !== undefined) this.serverRetryAt = this.clock.now() + result.retryAfterMs;
        else this.networkRetryAt = this.clock.now() + backoffDelayMs(failures);
        this.setState({
          status: 'backoff',
          consecutiveFailures: failures,
          lastError: result.reason,
          nextAttemptAt: Math.max(this.serverRetryAt ?? 0, this.networkRetryAt ?? 0),
        });
        return report(batches ? 'partial' : 'retry-later', sent, rejected, batches);
      }
      // fatal (401/403/400 de sobre): reintentar en bucle no ayuda; se espera el máximo y se informa.
      this.networkRetryAt = this.clock.now() + FATAL_RETRY_MS;
      this.setState({
        status: 'blocked',
        consecutiveFailures: failures,
        lastError: `${result.status}: ${result.reason}`,
        nextAttemptAt: this.networkRetryAt,
      });
      return report('blocked', sent, rejected, batches);
    }

    this.onSuccess();
    return report('partial', sent, rejected, batches); // quedan más lotes: el siguiente trigger continúa
  }

  private onSuccess(): void {
    this.serverRetryAt = null;
    this.networkRetryAt = null;
    this.setState({ status: 'idle', consecutiveFailures: 0, lastError: null, nextAttemptAt: null, lastSyncAt: this.clock.now() });
  }

  private bumpTotals(sent: number, rejected: number): void {
    const t = this.state.totals;
    this.setState({ totals: { sent: t.sent + sent, rejected: t.rejected + rejected, batches: t.batches + 1 } });
  }

  private setState(patch: Partial<SyncState>): void {
    this.state = { ...this.state, ...patch };
    this.listeners.forEach((l) => l(this.state));
  }
}
