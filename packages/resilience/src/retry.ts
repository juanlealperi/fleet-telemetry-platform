export interface BackoffOptions {
  baseMs: number;
  maxMs: number;
  factor?: number;
  /**
   * "full" = AWS full jitter: espera aleatoria en [0, min(max, base*factor^n)].
   * Evita el efecto manada (thundering herd) cuando miles de dispositivos reconectan a la vez.
   */
  jitter?: 'full' | 'none';
  random?: () => number;
}

export function computeBackoffMs(attempt: number, options: BackoffOptions): number {
  const { baseMs, maxMs, factor = 2, jitter = 'full', random = Math.random } = options;
  const ceiling = Math.min(maxMs, baseMs * factor ** Math.max(0, attempt));
  return jitter === 'full' ? Math.floor(random() * ceiling) : ceiling;
}

export interface RetryOptions {
  retries: number;
  backoff: BackoffOptions;
  shouldRetry?: (error: unknown, attempt: number) => boolean;
  /** Permite respetar un `Retry-After` devuelto por el servidor. */
  retryAfterMs?: (error: unknown) => number | undefined;
  onRetry?: (info: { attempt: number; delayMs: number; error: unknown }) => void;
  sleep?: (ms: number) => Promise<void>;
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export async function retry<T>(fn: (attempt: number) => Promise<T>, options: RetryOptions): Promise<T> {
  const sleep = options.sleep ?? defaultSleep;
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn(attempt);
    } catch (error) {
      const canRetry = attempt < options.retries && (options.shouldRetry?.(error, attempt) ?? true);
      if (!canRetry) throw error;
      const hinted = options.retryAfterMs?.(error);
      const delayMs = hinted ?? computeBackoffMs(attempt, options.backoff);
      options.onRetry?.({ attempt, delayMs, error });
      await sleep(delayMs);
    }
  }
}
