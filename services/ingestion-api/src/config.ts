import { csv, loadConfig } from '@fleet/service-kit';
import { z } from 'zod';

const Schema = z.object({
  PORT: z.coerce.number().int().default(4001),
  KAFKA_BROKERS: csv.default(['localhost:9094']),
  KAFKA_SSL: z.stringbool().default(false),
  INGEST_API_KEY: z.string().min(8),
});

export type IngestionConfig = z.infer<typeof Schema>;
export const loadIngestionConfig = () => loadConfig(Schema);
