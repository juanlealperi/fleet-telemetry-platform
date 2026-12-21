import { pino, type Logger } from 'pino';

export type { Logger };

export function createLogger(service: string, level = process.env.LOG_LEVEL ?? 'info'): Logger {
  return pino({
    name: service,
    level,
    base: { service },
    timestamp: pino.stdTimeFunctions.isoTime,
    redact: {
      // Nunca loguear credenciales aunque lleguen en headers o configs.
      paths: ['req.headers.authorization', 'req.headers["x-device-key"]', '*.apiKey', '*.password'],
      censor: '[redacted]',
    },
  });
}
