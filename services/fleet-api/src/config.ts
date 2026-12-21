import { csv, loadConfig } from '@fleet/service-kit';
import { z } from 'zod';

const Schema = z.object({
  PORT: z.coerce.number().int().default(4000),
  KAFKA_BROKERS: csv.default(['localhost:9094']),
  KAFKA_SSL: z.stringbool().default(false),
  DATABASE_URL: z.url().default('postgres://fleet:fleet@localhost:5433/fleet'),
  DB_POOL_SIZE: z.coerce.number().int().positive().default(10),
  AI_AGENT_URL: z.url().default('http://localhost:4002'),
  CORS_ORIGINS: csv.default(['http://localhost:3000']),
  OFFLINE_AFTER_SECONDS: z.coerce.number().int().positive().default(300),
});

export type FleetApiConfig = z.infer<typeof Schema>;
export const loadFleetApiConfig = () => loadConfig(Schema);
