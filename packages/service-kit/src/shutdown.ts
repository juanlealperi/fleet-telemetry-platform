import type { Logger } from 'pino';

type Closer = { name: string; close: () => Promise<unknown> | unknown };

/**
 * Apagado ordenado (SIGTERM de ECS/Kubernetes): deja de aceptar tráfico, drena consumidores y
 * cierra conexiones en el orden registrado. Evita perder offsets o mensajes en vuelo.
 */
export function registerGracefulShutdown(logger: Logger, closers: Closer[], timeoutMs = 15_000): void {
  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ signal }, 'shutting down');
    const timer = setTimeout(() => {
      logger.error('graceful shutdown timed out, forcing exit');
      process.exit(1);
    }, timeoutMs);
    timer.unref();
    for (const closer of closers) {
      try {
        await closer.close();
        logger.info({ component: closer.name }, 'closed');
      } catch (error) {
        logger.error({ err: error, component: closer.name }, 'error while closing');
      }
    }
    process.exit(0);
  };
  process.once('SIGTERM', () => void shutdown('SIGTERM'));
  process.once('SIGINT', () => void shutdown('SIGINT'));
}
