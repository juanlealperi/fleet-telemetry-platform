import { csv, loadConfig } from '@fleet/service-kit';
import { z } from 'zod';

const Schema = z.object({
  KAFKA_BROKERS: csv.default(['localhost:9094']),
  KAFKA_SSL: z.stringbool().default(false),
  DATABASE_URL: z.url().default('postgres://fleet:fleet@localhost:5433/fleet'),
  DB_POOL_SIZE: z.coerce.number().int().positive().default(10),
  STOP_SPEED_KMH: z.coerce.number().positive().default(3),
  STOP_RADIUS_M: z.coerce.number().positive().default(25),
  STOPPED_ALERT_MINUTES: z.coerce.number().positive().default(20),
  SPEED_LIMIT_KMH: z.coerce.number().positive().default(90),
});

export type ProcessorConfig = z.infer<typeof Schema>;
export const loadProcessorConfig = () => loadConfig(Schema);
