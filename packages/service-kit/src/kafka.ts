import { Kafka, logLevel, type KafkaConfig, type LogEntry } from 'kafkajs';
import type { Logger } from 'pino';

export interface KafkaConnectionOptions {
  clientId: string;
  brokers: string[];
  /** En AWS MSK se habilita TLS + SASL/SCRAM; en local va en texto plano. */
  ssl?: boolean;
  sasl?: { username: string; password: string } | undefined;
  logger: Logger;
}

/** Credenciales SASL/SCRAM (MSK) desde el entorno; en ECS se inyectan desde Secrets Manager. */
export function kafkaSaslFromEnv(env: NodeJS.ProcessEnv = process.env): KafkaConnectionOptions['sasl'] {
  const username = env.KAFKA_SASL_USERNAME;
  const password = env.KAFKA_SASL_PASSWORD;
  return username && password ? { username, password } : undefined;
}

/** Puentea los logs internos de kafkajs hacia pino (JSON estructurado). */
function kafkaLogCreator(logger: Logger) {
  return () =>
    ({ level, log }: LogEntry) => {
      const { message, ...extra } = log;
      const child = logger.child({ component: 'kafkajs' });
      if (level === logLevel.ERROR) child.error(extra, message);
      else if (level === logLevel.WARN) child.warn(extra, message);
      else if (level === logLevel.INFO) child.info(extra, message);
      else child.debug(extra, message);
    };
}

export function createKafka(options: KafkaConnectionOptions): Kafka {
  const config: KafkaConfig = {
    clientId: options.clientId,
    brokers: options.brokers,
    ssl: options.ssl ?? false,
    ...(options.sasl ? { sasl: { mechanism: 'scram-sha-512' as const, ...options.sasl } } : {}),
    logLevel: logLevel.WARN,
    logCreator: kafkaLogCreator(options.logger),
    retry: { initialRetryTime: 300, retries: 8 },
  };
  return new Kafka(config);
}
