import { loadConfig } from '@fleet/service-kit';
import { z } from 'zod';

const Schema = z
  .object({
    PORT: z.coerce.number().int().default(4002),
    FLEET_API_URL: z.url().default('http://localhost:4000'),
    LLM_PROVIDER: z.enum(['anthropic', 'mock']).default('anthropic'),
    ANTHROPIC_API_KEY: z.string().optional(),
    ANTHROPIC_MODEL: z.string().default('claude-opus-5-5'),
    AGENT_EFFORT: z.enum(['low', 'medium', 'high']).default('low'),
    AGENT_MAX_ITERATIONS: z.coerce.number().int().min(1).max(10).default(6),
  })
  .transform((c) => ({
    ...c,
    // Sin credenciales, degradamos explícitamente al agente determinista en lugar de fallar en runtime.
    effectiveProvider: c.LLM_PROVIDER === 'anthropic' && c.ANTHROPIC_API_KEY ? ('anthropic' as const) : ('mock' as const),
  }));

export type AgentConfig = z.infer<typeof Schema>;
export const loadAgentConfig = () => loadConfig(Schema);
