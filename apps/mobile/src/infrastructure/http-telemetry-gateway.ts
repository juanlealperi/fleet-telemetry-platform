import { BatchIngestResultSchema, type TelemetryBatch } from '@fleet/contracts';
import type { SendResult, TelemetryGateway } from '../application/ports';

export function parseRetryAfterMs(header: string | null, now = Date.now()): number | undefined {
  if (!header) return undefined;
  const seconds = Number(header);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const date = Date.parse(header);
  return Number.isNaN(date) ? undefined : Math.max(0, date - now);
}

/**
 * Adaptador HTTP hacia ingestion-api. Traduce códigos HTTP a la semántica del motor de sync:
 * 202 -> aceptación (parcial) | 429/503/5xx/red/timeout -> reintentable | resto -> fatal.
 */
export class HttpTelemetryGateway implements TelemetryGateway {
  constructor(
    private readonly baseUrl: string,
    private readonly deviceKey: string,
    private readonly timeoutMs = 15_000,
  ) {}

  async send(batch: TelemetryBatch): Promise<SendResult> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const res = await fetch(`${this.baseUrl}/v1/telemetry/batch`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-device-key': this.deviceKey },
        body: JSON.stringify(batch),
        signal: controller.signal,
      });

      if (res.status === 202) {
        const body = BatchIngestResultSchema.safeParse(await res.json());
        if (!body.success) return { kind: 'retryable', reason: 'unexpected ingest response' };
        return {
          kind: 'accepted',
          acceptedIds: body.data.accepted,
          rejected: body.data.rejected.map((r) => ({ index: r.index, reason: r.reason })),
        };
      }
      if (res.status === 429 || res.status === 503) {
        return { kind: 'retryable', reason: `HTTP ${res.status}`, retryAfterMs: parseRetryAfterMs(res.headers.get('retry-after')) };
      }
      if (res.status >= 500) return { kind: 'retryable', reason: `HTTP ${res.status}` };
      return { kind: 'fatal', status: res.status, reason: (await res.text().catch(() => '')).slice(0, 200) };
    } catch {
      return { kind: 'retryable', reason: controller.signal.aborted ? 'timeout' : 'network error' };
    } finally {
      clearTimeout(timer);
    }
  }
}
