export type CircuitState = 'CLOSED' | 'OPEN' | 'HALF_OPEN';

export interface CircuitBreakerOptions {
  /** Nombre lógico de la dependencia protegida (aparece en logs y health checks). */
  name: string;
  /** Ventana deslizante en la que se evalúa la tasa de fallos. */
  rollingWindowMs?: number;
  /** Mínimo de llamadas en la ventana antes de evaluar la tasa (evita abrir por 1 fallo aislado). */
  minimumRequests?: number;
  /** Tasa de fallos (0..1) a partir de la cual se abre el circuito. */
  failureRateThreshold?: number;
  /** Tiempo que el circuito permanece abierto antes de pasar a HALF_OPEN. */
  openStateDurationMs?: number;
  /** Llamadas de prueba permitidas en HALF_OPEN; si todas tienen éxito, el circuito se cierra. */
  halfOpenMaxCalls?: number;
  /** Timeout por llamada. La señal se pasa a la función para cancelar I/O real (fetch, etc.). */
  callTimeoutMs?: number;
  /**
   * Decide si un error cuenta como fallo de la dependencia. Ej.: un 400 del downstream es culpa del
   * cliente y NO debe abrir el circuito; un 503 o un timeout sí.
   */
  isFailure?: (error: unknown) => boolean;
  /** Reloj inyectable (tests deterministas). */
  now?: () => number;
  onStateChange?: (event: { name: string; from: CircuitState; to: CircuitState }) => void;
}

export class CircuitOpenError extends Error {
  override readonly name = 'CircuitOpenError';
  constructor(
    readonly circuit: string,
    readonly retryAfterMs: number,
  ) {
    super(`Circuit "${circuit}" is OPEN; retry after ${retryAfterMs}ms`);
  }
}

export class CallTimeoutError extends Error {
  override readonly name = 'CallTimeoutError';
  constructor(
    readonly circuit: string,
    readonly timeoutMs: number,
  ) {
    super(`Call through circuit "${circuit}" timed out after ${timeoutMs}ms`);
  }
}

export interface CircuitSnapshot {
  name: string;
  state: CircuitState;
  callsInWindow: number;
  failuresInWindow: number;
  retryAfterMs: number;
}

interface Outcome {
  at: number;
  failed: boolean;
}

/**
 * Circuit breaker con tasa de fallos sobre ventana deslizante (modelo Resilience4j):
 * CLOSED --(tasa >= umbral)--> OPEN --(espera)--> HALF_OPEN --(N éxitos)--> CLOSED
 *                                                    \--(1 fallo)--> OPEN
 * Sin dependencias para poder usarse tanto en Node como en React Native.
 */
export class CircuitBreaker {
  private readonly opts: Required<Omit<CircuitBreakerOptions, 'onStateChange' | 'callTimeoutMs'>> &
    Pick<CircuitBreakerOptions, 'onStateChange' | 'callTimeoutMs'>;
  private current: CircuitState = 'CLOSED';
  private outcomes: Outcome[] = [];
  private openedAt = 0;
  private halfOpenInFlight = 0;
  private halfOpenSuccesses = 0;

  constructor(options: CircuitBreakerOptions) {
    this.opts = {
      rollingWindowMs: 30_000,
      minimumRequests: 5,
      failureRateThreshold: 0.5,
      openStateDurationMs: 10_000,
      halfOpenMaxCalls: 2,
      isFailure: () => true,
      now: () => Date.now(),
      ...options,
    };
  }

  get state(): CircuitState {
    this.refreshState();
    return this.current;
  }

  snapshot(): CircuitSnapshot {
    this.refreshState();
    this.prune();
    return {
      name: this.opts.name,
      state: this.current,
      callsInWindow: this.outcomes.length,
      failuresInWindow: this.outcomes.filter((o) => o.failed).length,
      retryAfterMs: this.retryAfterMs(),
    };
  }

  async execute<T>(fn: (signal: AbortSignal) => Promise<T>): Promise<T> {
    this.refreshState();

    if (this.current === 'OPEN') {
      throw new CircuitOpenError(this.opts.name, this.retryAfterMs());
    }
    if (this.current === 'HALF_OPEN') {
      if (this.halfOpenInFlight >= this.opts.halfOpenMaxCalls) {
        throw new CircuitOpenError(this.opts.name, this.opts.openStateDurationMs);
      }
      this.halfOpenInFlight++;
    }

    const probing = this.current === 'HALF_OPEN';
    try {
      const result = await this.withTimeout(fn);
      this.onSuccess(probing);
      return result;
    } catch (error) {
      if (this.opts.isFailure(error)) {
        this.onFailure(probing);
      } else {
        // Error "de negocio": la dependencia respondió, así que cuenta como éxito de disponibilidad.
        this.onSuccess(probing);
      }
      throw error;
    } finally {
      if (probing) this.halfOpenInFlight--;
    }
  }

  private async withTimeout<T>(fn: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const controller = new AbortController();
    const timeoutMs = this.opts.callTimeoutMs;
    if (!timeoutMs) return fn(controller.signal);

    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new CallTimeoutError(this.opts.name, timeoutMs));
      }, timeoutMs);
    });
    try {
      return await Promise.race([fn(controller.signal), timeout]);
    } finally {
      clearTimeout(timer);
    }
  }

  private onSuccess(probing: boolean): void {
    if (probing) {
      this.halfOpenSuccesses++;
      if (this.halfOpenSuccesses >= this.opts.halfOpenMaxCalls) this.transition('CLOSED');
      return;
    }
    this.record(false);
  }

  private onFailure(probing: boolean): void {
    if (probing) {
      this.transition('OPEN');
      return;
    }
    this.record(true);
    this.prune();
    const calls = this.outcomes.length;
    if (calls < this.opts.minimumRequests) return;
    const failures = this.outcomes.filter((o) => o.failed).length;
    if (failures / calls >= this.opts.failureRateThreshold) this.transition('OPEN');
  }

  private record(failed: boolean): void {
    this.outcomes.push({ at: this.opts.now(), failed });
  }

  private prune(): void {
    const cutoff = this.opts.now() - this.opts.rollingWindowMs;
    if (this.outcomes.length && this.outcomes[0]!.at < cutoff) {
      this.outcomes = this.outcomes.filter((o) => o.at >= cutoff);
    }
  }

  private refreshState(): void {
    if (this.current === 'OPEN' && this.retryAfterMs() === 0) this.transition('HALF_OPEN');
  }

  private retryAfterMs(): number {
    if (this.current !== 'OPEN') return 0;
    return Math.max(0, this.openedAt + this.opts.openStateDurationMs - this.opts.now());
  }

  private transition(to: CircuitState): void {
    const from = this.current;
    if (from === to) return;
    this.current = to;
    if (to === 'OPEN') this.openedAt = this.opts.now();
    if (to === 'HALF_OPEN') {
      this.halfOpenInFlight = 0;
      this.halfOpenSuccesses = 0;
    }
    if (to === 'CLOSED') this.outcomes = [];
    this.opts.onStateChange?.({ name: this.opts.name, from, to });
  }
}
