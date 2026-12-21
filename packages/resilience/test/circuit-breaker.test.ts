import { describe, expect, it } from 'vitest';
import {
  CallTimeoutError,
  CircuitBreaker,
  CircuitOpenError,
  computeBackoffMs,
  retry,
} from '../src/index.js';

function fakeClock(start = 0) {
  let t = start;
  return { now: () => t, advance: (ms: number) => (t += ms) };
}

const ok = () => Promise.resolve('ok');
const boom = () => Promise.reject(new Error('boom'));

describe('CircuitBreaker', () => {
  it('se abre cuando la tasa de fallos supera el umbral con el mínimo de llamadas', async () => {
    const clock = fakeClock();
    const cb = new CircuitBreaker({
      name: 'dep',
      minimumRequests: 4,
      failureRateThreshold: 0.5,
      now: clock.now,
    });
    await cb.execute(ok);
    await cb.execute(ok);
    await expect(cb.execute(boom)).rejects.toThrow('boom');
    expect(cb.state).toBe('CLOSED'); // 1/3, aún bajo el mínimo
    await expect(cb.execute(boom)).rejects.toThrow('boom');
    expect(cb.state).toBe('OPEN'); // 2/4 = 50%
    await expect(cb.execute(ok)).rejects.toBeInstanceOf(CircuitOpenError);
  });

  it('pasa a HALF_OPEN tras el cooldown y se cierra si las sondas tienen éxito', async () => {
    const clock = fakeClock();
    const transitions: string[] = [];
    const cb = new CircuitBreaker({
      name: 'dep',
      minimumRequests: 1,
      openStateDurationMs: 1_000,
      halfOpenMaxCalls: 2,
      now: clock.now,
      onStateChange: ({ to }) => transitions.push(to),
    });
    await expect(cb.execute(boom)).rejects.toThrow();
    expect(cb.state).toBe('OPEN');
    clock.advance(1_000);
    expect(cb.state).toBe('HALF_OPEN');
    await cb.execute(ok);
    await cb.execute(ok);
    expect(cb.state).toBe('CLOSED');
    expect(transitions).toEqual(['OPEN', 'HALF_OPEN', 'CLOSED']);
  });

  it('vuelve a OPEN si una sonda en HALF_OPEN falla', async () => {
    const clock = fakeClock();
    const cb = new CircuitBreaker({
      name: 'dep',
      minimumRequests: 1,
      openStateDurationMs: 500,
      now: clock.now,
    });
    await expect(cb.execute(boom)).rejects.toThrow();
    clock.advance(500);
    await expect(cb.execute(boom)).rejects.toThrow('boom');
    expect(cb.state).toBe('OPEN');
    expect(cb.snapshot().retryAfterMs).toBe(500);
  });

  it('no cuenta como fallo los errores que isFailure descarta (p. ej. 4xx)', async () => {
    const cb = new CircuitBreaker({
      name: 'dep',
      minimumRequests: 1,
      isFailure: (e) => !(e instanceof RangeError),
    });
    await expect(cb.execute(() => Promise.reject(new RangeError('400')))).rejects.toThrow();
    expect(cb.state).toBe('CLOSED');
  });

  it('aplica timeout por llamada y aborta la señal', async () => {
    const cb = new CircuitBreaker({ name: 'slow', callTimeoutMs: 20, minimumRequests: 10 });
    let aborted = false;
    await expect(
      cb.execute(
        (signal) =>
          new Promise((resolve) => {
            signal.addEventListener('abort', () => (aborted = true));
            setTimeout(resolve, 200);
          }),
      ),
    ).rejects.toBeInstanceOf(CallTimeoutError);
    expect(aborted).toBe(true);
  });

  it('olvida fallos fuera de la ventana deslizante', async () => {
    const clock = fakeClock();
    const cb = new CircuitBreaker({
      name: 'dep',
      minimumRequests: 2,
      failureRateThreshold: 0.5,
      rollingWindowMs: 1_000,
      now: clock.now,
    });
    await expect(cb.execute(boom)).rejects.toThrow();
    clock.advance(2_000);
    await cb.execute(ok);
    await cb.execute(ok);
    expect(cb.state).toBe('CLOSED');
    expect(cb.snapshot().failuresInWindow).toBe(0);
  });
});

describe('retry / backoff', () => {
  it('full jitter queda acotado por el techo exponencial', () => {
    const opts = { baseMs: 100, maxMs: 5_000, random: () => 0.999 };
    expect(computeBackoffMs(0, opts)).toBeLessThan(100);
    expect(computeBackoffMs(3, opts)).toBeLessThan(800);
    expect(computeBackoffMs(20, opts)).toBeLessThan(5_000);
  });

  it('reintenta hasta tener éxito y respeta Retry-After', async () => {
    const delays: number[] = [];
    let calls = 0;
    const result = await retry(
      async () => {
        calls++;
        if (calls < 3) throw Object.assign(new Error('503'), { retryAfter: 42 });
        return 'done';
      },
      {
        retries: 5,
        backoff: { baseMs: 10, maxMs: 100 },
        retryAfterMs: (e) => (e as { retryAfter?: number }).retryAfter,
        sleep: async (ms) => void delays.push(ms),
      },
    );
    expect(result).toBe('done');
    expect(delays).toEqual([42, 42]);
  });

  it('no reintenta cuando shouldRetry lo impide', async () => {
    let calls = 0;
    await expect(
      retry(
        async () => {
          calls++;
          throw new Error('400');
        },
        { retries: 3, backoff: { baseMs: 1, maxMs: 1 }, shouldRetry: () => false },
      ),
    ).rejects.toThrow('400');
    expect(calls).toBe(1);
  });
});
