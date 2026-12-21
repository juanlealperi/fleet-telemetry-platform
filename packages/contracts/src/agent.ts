import { z } from 'zod';

export const ChatTurnSchema = z.object({
  role: z.enum(['user', 'assistant']),
  content: z.string().min(1).max(4_000),
});
export type ChatTurn = z.infer<typeof ChatTurnSchema>;

export const ChatRequestSchema = z.object({
  message: z.string().trim().min(1).max(2_000),
  /** Historial acotado: el servidor no guarda estado conversacional (stateless, escalable). */
  history: z.array(ChatTurnSchema).max(20).default([]),
});
export type ChatRequest = z.infer<typeof ChatRequestSchema>;

export const ToolInvocationSchema = z.object({
  name: z.string(),
  input: z.unknown(),
});
export type ToolInvocation = z.infer<typeof ToolInvocationSchema>;

export const ChatResponseSchema = z.object({
  answer: z.string(),
  provider: z.enum(['anthropic', 'mock', 'fallback']),
  toolCalls: z.array(ToolInvocationSchema),
  /** true cuando la respuesta viene de un fallback (breaker abierto, LLM caído...). */
  degraded: z.boolean(),
});
export type ChatResponse = z.infer<typeof ChatResponseSchema>;
