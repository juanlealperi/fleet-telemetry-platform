import { useEffect, useState, useSyncExternalStore } from 'react';
import type { OutboxStats } from '../../application/ports';
import type { SyncState } from '../../application/sync-engine';
import type { TrackingState } from '../../application/tracking-controller';
import { getContainer, type Container } from '../../di/container';

/** Resuelve el contenedor DI (apertura de SQLite incluida) y arranca los disparadores de sync. */
export function useContainer(): { container: Container | null; error: string | null } {
  const [container, setContainer] = useState<Container | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    getContainer()
      .then((c) => {
        if (cancelled) return;
        c.scheduler.start();
        setContainer(c);
      })
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)));
    return () => {
      cancelled = true;
    };
  }, []);
  return { container, error };
}

export function useSyncState(container: Container): SyncState {
  return useSyncExternalStore(
    (cb) => container.syncEngine.subscribe(cb),
    () => container.syncEngine.getState(),
  );
}

export function useTrackingState(container: Container): TrackingState {
  return useSyncExternalStore(
    (cb) => container.tracking.subscribe(cb),
    () => container.tracking.getState(),
  );
}

export function useOnline(container: Container): boolean {
  return useSyncExternalStore(
    (cb) => container.connectivity.subscribe(cb),
    () => container.connectivity.isOnline(),
  );
}

/** Estadísticas del outbox: se refrescan periódicamente y ante cada cambio de sync/tracking. */
export function useOutboxStats(container: Container, refreshKey: unknown): OutboxStats | null {
  const [stats, setStats] = useState<OutboxStats | null>(null);
  useEffect(() => {
    let alive = true;
    const load = () => container.outbox.stats().then((s) => alive && setStats(s)).catch(() => undefined);
    void load();
    const id = setInterval(load, 1_500);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, [container, refreshKey]);
  return stats;
}

/** Re-render cada segundo para cuentas regresivas ("reintento en 12 s"). */
export function useTicker(ms = 1_000): number {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(id);
  }, [ms]);
  return now;
}
