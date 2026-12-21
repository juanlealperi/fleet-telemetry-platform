import { ChatResponseSchema, type ChatRequest, type ChatResponse } from '@fleet/contracts';
import { CircuitBreaker, CircuitOpenError } from '@fleet/resilience';
import type { Logger } from '@fleet/service-kit';
import type { AssistantGateway } from '../application/ports.js';

export class UpstreamHttpError extends Error {
  constructor(
    readonly status: number,
    readonly body: string,
  ) {
    super(`Upstream responded ${status}`);
  }
}

/** Cliente HTTP plano hacia ai-agent. */
export class HttpAssistantGateway implements AssistantGateway {
  constructor(private readonly baseUrl: string) {}

  async chat(request: ChatRequest, signal?: AbortSignal): Promise<ChatResponse> {
    const res = await fetch(`${this.baseUrl}/v1/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(request),
      ...(signal ? { signal } : {}),
    });
    if (!res.ok) throw new UpstreamHttpError(res.status, await res.text());
    return ChatResponseSchema.parse(await res.json());
  }
}

/**
 * Decorador con circuit breaker + fallback. El LLM es la dependencia más lenta e impredecible del
 * sistema: si se degrada, el dashboard (mapa/alertas) debe seguir funcionando y el chat responde con
 * un mensaje degradado explícito en vez de colgar conexiones.
 */
export class ResilientAssistantGateway implements AssistantGateway {
  constructor(
    private readonly inner: HttpAssistantGateway,
    readonly breaker: CircuitBreaker,
    private readonly logger: Logger,
  ) {}

  async chat(request: ChatRequest): Promise<ChatResponse> {
    try {
      return await this.breaker.execute((signal) => this.inner.chat(request, signal));
    } catch (error) {
      // Los 4xx son errores del cliente: se propagan (no son indisponibilidad).
      if (error instanceof UpstreamHttpError && error.status < 500) throw error;
      const reason = error instanceof CircuitOpenError ? 'circuit-open' : 'upstream-failure';
      this.logger.warn({ err: error, reason }, 'assistant degraded, serving fallback');
      return {
        answer:
          reason === 'circuit-open'
            ? 'El asistente IA está temporalmente fuera de servicio (protección activa). El mapa y las alertas en tiempo real siguen operando; intenta de nuevo en unos segundos.'
            : 'No pude contactar al asistente IA. El mapa y las alertas siguen operando; intenta de nuevo.',
        provider: 'fallback',
        toolCalls: [],
        degraded: true,
      };
    }
  }
}

export const isAssistantFailure = (error: unknown) =>
  !(error instanceof UpstreamHttpError && error.status < 500);
