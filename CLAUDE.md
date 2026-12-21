# Contexto del proyecto para agentes de IA

Este archivo es el "contrato" que todo agente de IA (Claude Code, Cursor, Copilot) debe respetar al
generar código en este repositorio. `.cursorrules` lo replica para Cursor. Si una sugerencia del
agente contradice estas reglas, la regla gana y el código debe refactorizarse.

## Qué es

Plataforma de monitoreo de flotas: app móvil del conductor (React Native, offline-first) →
`ingestion-api` → Kafka → `telemetry-processor` → TimescaleDB → `fleet-api` (REST + SSE) →
portal web (Next.js). `ai-agent` responde preguntas en lenguaje natural usando herramientas
tipadas que consultan `fleet-api`.

## Mapa del monorepo

| Ruta | Rol |
|---|---|
| `packages/contracts` | Esquemas Zod + tipos compartidos (eventos, tópicos, estado, alertas). Única fuente de verdad de los contratos. |
| `packages/resilience` | Circuit breaker y retry con backoff+jitter. Sin dependencias, sirve en Node y en React Native. |
| `services/*` | Microservicios Node/TypeScript (Fastify, kafkajs, pg). |
| `apps/web` | Dashboard Next.js (SSE + mapa Leaflet + chat IA). |
| `apps/mobile` | App Expo del conductor (SQLite outbox + sync por lotes). |
| `infra/` | SQL de TimescaleDB, Terraform (AWS), k6. |

## Reglas de arquitectura (no negociables)

1. **Clean Architecture por servicio**: `domain/` (entidades y reglas puras, sin I/O) →
   `application/` (casos de uso, dependen de *ports*/interfaces) → `infrastructure/` (adaptadores:
   Kafka, Postgres, HTTP, SQLite) → `main.ts` (composition root, único lugar con `new` de adaptadores).
   El dominio **nunca** importa Fastify, kafkajs, pg, expo-* ni React.
2. **Contratos**: todo payload que cruza un proceso se valida con un esquema de `@fleet/contracts`.
   No se duplican tipos de eventos en los servicios.
3. **Idempotencia**: los eventos llevan `eventId` (UUID generado en el dispositivo). La deduplicación
   autoritativa ocurre en la base de datos (`UNIQUE` + `ON CONFLICT DO NOTHING`), nunca solo en memoria.
4. **Kafka**: la key del mensaje es `vehicleId` (orden por vehículo). Productor idempotente con
   `acks=-1`. El consumidor confirma offsets **después** de persistir (at-least-once + consumidor idempotente).
   Mensajes que no parsean van a la DLQ; nunca se descartan en silencio.
5. **Resiliencia**: toda llamada HTTP entre servicios pasa por `CircuitBreaker` + timeout. Toda
   degradación tiene un *fallback* explícito y observable (estado del breaker en `/health/ready`).
6. **IA**: el agente solo usa herramientas de lectura tipadas (Zod). **Prohibido** text-to-SQL o
   permitir que el LLM construya consultas o URLs arbitrarias. La API key vive en variables de entorno.
7. **Móvil offline-first**: toda coordenada se escribe primero en SQLite (outbox) y solo después se
   intenta enviar. Nada de AsyncStorage para datos de telemetría. Sincronización por lotes, con backoff
   exponencial + jitter y respeto de `Retry-After`. Los rechazos permanentes (400 por evento) no
   bloquean la cola.
8. **Configuración**: por variables de entorno validadas con Zod al arrancar (fail fast).
9. **Seguridad**: sin secretos en el código; SQL siempre parametrizado; CORS explícito.

## Convenciones

- TypeScript `strict`, ESM, imports relativos con extensión `.js` en servicios Node.
- Nombres de archivos en `kebab-case`, clases en `PascalCase`, puertos con sufijo del rol
  (`EventPublisher`, `PositionRepository`).
- Logs estructurados con pino (JSON). Nada de `console.log` en servicios.
- Tests con Vitest (backend) y Jest (móvil). Las reglas de dominio y los casos de uso se prueban con
  *fakes* en memoria, no con mocks de librerías.
- Commits con Conventional Commits (`feat(mobile): ...`, `fix(processor): ...`).

## Definition of Done para cualquier cambio generado por IA

- [ ] `pnpm typecheck` y `pnpm test` pasan.
- [ ] El cambio respeta la dirección de dependencias (dominio sin infraestructura).
- [ ] Hay test para la regla de negocio o el caso de uso nuevo.
- [ ] Se revisó: ¿escala con miles de dispositivos? ¿es idempotente? ¿qué pasa si la red/Kafka/DB cae?
- [ ] Si el agente propuso algo que viola estas reglas, se documenta en la sección "Auditoría de IA" del README.

## Comandos

```bash
pnpm install                 # instala todo el monorepo
pnpm build                   # compila packages y servicios
pnpm test                    # tests de todo el monorepo
docker compose up -d --build # levanta Kafka, TimescaleDB, servicios y web
pnpm load                    # prueba de carga/caos con k6 (contenedor)
cd apps/mobile && npx expo run:ios   # app móvil (dev build)
```
