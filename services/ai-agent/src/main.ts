import Anthropic from '@anthropic-ai/sdk';
import { CircuitBreaker } from '@fleet/resilience';
import { createLogger, registerGracefulShutdown } from '@fleet/service-kit';
import { fleetTools } from './application/fleet-tools.js';
import type { FleetAssistant } from './application/ports.js';
import { loadAgentConfig } from './config.js';
import { ClaudeFleetAssistant } from './infrastructure/claude-fleet-assistant.js';
import { HttpFleetDataSource, isFleetApiFailure } from './infrastructure/http-fleet-data-source.js';
import { buildHttpServer } from './infrastructure/http-server.js';
import { RuleBasedFleetAssistant } from './infrastructure/rule-based-fleet-assistant.js';

const logger = createLogger('ai-agent');
const config = loadAgentConfig();

const fleetApiBreaker = new CircuitBreaker({
  name: 'fleet-api',
  callTimeoutMs: 5_000,
  minimumRequests: 5,
  failureRateThreshold: 0.5,
  openStateDurationMs: 15_000,
  isFailure: isFleetApiFailure,
  onStateChange: (e) => logger.warn(e, 'circuit state changed'),
});
const dataSource = new HttpFleetDataSource(config.FLEET_API_URL, fleetApiBreaker);

const assistant: FleetAssistant =
  config.effectiveProvider === 'anthropic'
    ? new ClaudeFleetAssistant(
        new Anthropic({ apiKey: config.ANTHROPIC_API_KEY, timeout: 50_000, maxRetries: 2 }),
        fleetTools,
        dataSource,
        { model: config.ANTHROPIC_MODEL, effort: config.AGENT_EFFORT, maxIterations: config.AGENT_MAX_ITERATIONS },
        logger,
      )
    : new RuleBasedFleetAssistant(dataSource);

if (config.LLM_PROVIDER === 'anthropic' && config.effectiveProvider === 'mock') {
  logger.warn('ANTHROPIC_API_KEY not set: running deterministic (mock) assistant');
}

const app = buildHttpServer({
  assistant,
  logger,
  readiness: () => ({ circuits: [fleetApiBreaker.snapshot()] }),
});

registerGracefulShutdown(logger, [{ name: 'http', close: () => app.close() }]);
await app.listen({ port: config.PORT, host: '0.0.0.0' });
logger.info({ provider: assistant.provider, model: config.effectiveProvider === 'anthropic' ? config.ANTHROPIC_MODEL : null }, 'ai-agent ready');
