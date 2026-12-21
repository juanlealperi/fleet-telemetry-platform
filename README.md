# Fleet Telemetry Platform — Portal corporativo de monitoreo de flotas

MVP de un ecosistema de telemetría de flotas: **app móvil offline-first (React Native)**, ingesta
orientada a eventos con **Kafka**, persistencia de series de tiempo en **TimescaleDB**, **agente de IA**
con tool calling y **portal web en tiempo real (SSE)**. Incluye pruebas de caos/carga con **k6**,
**Docker Compose** para ejecución local, **Terraform** para AWS multi-cuenta y **CI/CD móvil** con
Fastlane + GitHub Actions.

> Monorepo 100 % TypeScript (pnpm workspaces): los contratos de eventos (`@fleet/contracts`, Zod) son
> la única fuente de verdad y se comparten entre la app móvil, los microservicios y la web.

---

## Índice

1. [Arquitectura](#1-arquitectura)
2. [Ejecución local](#2-ejecución-local)
3. [Decisiones de arquitectura](#3-decisiones-de-arquitectura)
4. [App móvil offline-first (React Native)](#4-app-móvil-offline-first-react-native)
5. [Agente de IA](#5-agente-de-ia)
6. [Resiliencia](#6-resiliencia)
7. [Caos y carga (k6)](#7-caos-y-carga-k6)
8. [Infraestructura como código (AWS)](#8-infraestructura-como-código-aws)
9. [CI/CD](#9-cicd)
10. [Testing](#10-testing)
11. [Auditoría de IA](#11-auditoría-de-ia)
12. [Entorno de trabajo agéntico](#12-entorno-de-trabajo-agéntico)
13. [Trade-offs y siguientes pasos](#13-trade-offs-y-siguientes-pasos)

---

## 1. Arquitectura

```mermaid
flowchart LR
  subgraph Edge["Edge (campo)"]
    M["📱 App conductor<br/>React Native / Expo<br/>SQLite outbox"]
    SIM["Simulador de flota<br/>(dev/demo)"]
    K6["k6<br/>caos + carga"]
  end

  subgraph Ingest["Ingesta"]
    ING["ingestion-api<br/>Fastify · validación por evento<br/>Circuit Breaker → Kafka"]
  end

  subgraph Bus["Bus de eventos — Kafka"]
    T1[["telemetry.positions.v1<br/>12 part · key=vehicleId"]]
    DLQ[["telemetry.positions.dlq.v1"]]
    T2[["fleet.vehicle-state.v1<br/>compactado"]]
    T3[["fleet.alerts.v1"]]
  end

  subgraph Proc["Procesamiento"]
    P["telemetry-processor<br/>consumer group · N réplicas<br/>máquina de estados + reglas"]
  end

  DB[("TimescaleDB<br/>hypertable posiciones<br/>vehicle_state · alerts")]

  subgraph Read["Lectura / tiempo real"]
    API["fleet-api (BFF)<br/>REST + SSE coalescido"]
    AG["ai-agent<br/>Claude tool calling<br/>herramientas de solo lectura"]
  end

  WEB["🖥️ Portal web<br/>Next.js · mapa · alertas · chat"]

  M -- "lotes HTTP (idempotentes)" --> ING
  SIM --> ING
  K6 --> ING
  ING -- "acks=all, idempotente" --> T1
  T1 --> P
  P -- "mensajes inválidos" --> DLQ
  P -- "1 transacción por lote" --> DB
  P --> T2 & T3
  T2 & T3 --> API
  DB --> API
  API -- "SSE" --> WEB
  WEB -- "POST /v1/agent/chat" --> API
  API -- "Circuit Breaker" --> AG
  AG -- "Circuit Breaker + retry" --> API
```

| Componente | Responsabilidad | Tecnología |
|---|---|---|
| `apps/mobile` | Captura GPS, persistencia local (outbox), sincronización por lotes | Expo SDK 58, RN 0.88, expo-sqlite, expo-location, NetInfo |
| `services/ingestion-api` | Autentica el dispositivo, valida **evento por evento**, publica en Kafka | Fastify 5, kafkajs |
| `services/telemetry-processor` | Persiste el histórico, calcula el estado actual, dispara alertas | kafkajs (consumer group), pg |
| `services/fleet-api` | Read model (CQRS), SSE en tiempo real, gateway hacia el agente | Fastify, pg, kafkajs |
| `services/ai-agent` | Responde en lenguaje natural usando herramientas tipadas | Anthropic SDK (Tool Runner), Zod |
| `apps/web` | Dashboard: mapa, KPIs, alertas en vivo, chat IA | Next.js 16, React 19, Leaflet, Tailwind |
| `packages/contracts` | Esquemas y tipos compartidos (eventos, tópicos, estado, alertas) | Zod 4 |
| `packages/resilience` | Circuit breaker y retry con backoff+jitter (sin dependencias) | TypeScript |
| `packages/service-kit` | Logger, config validada, fábrica Kafka (TLS+SCRAM), apagado ordenado | pino, kafkajs |
| `services/fleet-simulator` | Herramienta de demo: flota simulada (incluye backlog offline) | Node |

Cada servicio sigue **Clean Architecture**: `domain/` (reglas puras) → `application/` (casos de uso +
*ports*) → `infrastructure/` (adaptadores) → `main.ts` (composition root). El dominio no importa
Fastify, kafkajs, pg ni React.

---

## 2. Ejecución local

**Requisitos:** Docker (≈4 GB libres), Node ≥ 22 y pnpm 12 (`npm i -g pnpm`). Para el móvil: Xcode
(iOS) o Android Studio.

```bash
cp .env.example .env            # opcional: ANTHROPIC_API_KEY para usar Claude en el agente
docker compose up -d --build    # Kafka, TimescaleDB, 4 servicios, web y simulador de flota
open http://localhost:3000      # portal
```

| Servicio | URL | Notas |
|---|---|---|
| Portal web | http://localhost:3000 | Mapa, alertas, chat IA |
| fleet-api | http://localhost:4000 | `/v1/vehicles`, `/v1/alerts`, `/v1/stream` (SSE), `/v1/stats` |
| ingestion-api | http://localhost:4001 | `POST /v1/telemetry/batch` (header `x-device-key`) |
| ai-agent | http://localhost:4002 | `POST /v1/chat` (normalmente vía fleet-api) |
| Kafka | `localhost:9094` | `docker compose --profile tools up -d kafka-ui` → http://localhost:8080 |
| TimescaleDB | `localhost:5433` | user/pass/db: `fleet` (puerto 5433 para no chocar con un Postgres local) |

Al arrancar, el **simulador** envía 30 min de backlog de 4 vehículos detenidos en zonas críticas (como
móviles que estuvieron sin red y sincronizan en bloque), así que el portal muestra alertas de inmediato.
Prueba en el chat: *"¿Qué vehículos llevan detenidos más de 20 minutos en zonas críticas?"*.

**Sin API key**, el agente usa un proveedor determinista (`mock`) con **las mismas herramientas**; con
`ANTHROPIC_API_KEY` usa Claude.

### App móvil

```bash
pnpm install && pnpm build                 # compila @fleet/contracts (lo consume la app)
cd apps/mobile
npx expo run:ios                           # o: npx expo run:android  (development build)
```

- Simulador iOS → `http://localhost:4001`; emulador Android → `http://10.0.2.2:4001` (automático).
- Dispositivo físico: `EXPO_PUBLIC_INGEST_URL=http://<IP-de-tu-PC>:4001 npx expo run:ios`.
- En la app: **Iniciar turno** con *Ruta simulada* (útil en emuladores) o *GPS real*. Activa
  **"Simular pérdida de red"**: los puntos se acumulan en el outbox. Al desactivarlo, se sincronizan en lotes.

### Ejecutar sin Docker (desarrollo de un servicio)

```bash
docker compose up -d kafka kafka-init timescaledb
pnpm --filter @fleet/ingestion-api dev     # tsx watch; los defaults apuntan a localhost
```

---

## 3. Decisiones de arquitectura

### 3.1 Eventos (Kafka)

| Tópico | Particiones | Key | Política | Propósito |
|---|---|---|---|---|
| `telemetry.positions.v1` | 12 | `vehicleId` | retención 7 d | Posiciones validadas |
| `telemetry.positions.dlq.v1` | 3 | `vehicleId` | retención 30 d | Mensajes no procesables (con motivo en headers) |
| `fleet.vehicle-state.v1` | 12 | `vehicleId` | **compactado** | Último estado por vehículo |
| `fleet.alerts.v1` | 6 | `vehicleId` | retención 30 d | Alertas de negocio |

- **Orden por vehículo:** key = `vehicleId` ⇒ todas las posiciones de un vehículo van a la misma
  partición y las procesa un único consumidor del grupo, así que **no hacen falta locks** sobre su estado.
- **Escalado horizontal:** hasta 12 réplicas del procesador (= particiones); en Compose corren 2.
- **Semántica de entrega:** productor idempotente con `acks=all`, más consumidor *at-least-once* que
  confirma offsets **después** de persistir, más deduplicación en la base. En la práctica cada evento
  se aplica una sola vez (*effectively-once*).
- **Topics versionados** (`.v1`) y `schemaVersion` en el payload para evolucionar esquemas sin romper
  consumidores (siguiente paso: Schema Registry con Avro/Protobuf).
- **Sin auto-creación de tópicos** (`auto.create.topics.enable=false`): los tópicos son infraestructura
  declarada (`kafka-init` en local, Terraform/MSK en AWS).

### 3.2 Persistencia: ¿por qué TimescaleDB (y no Cassandra) para el MVP?

**Carga estimada:** 1 punto cada 5 s por vehículo. Con 10 000 vehículos son ≈ 2 000 escrituras/s; con
100 000, ≈ 20 000/s. Con inserción por lotes (`UNNEST`, un round-trip por lote) TimescaleDB lo absorbe
con hardware modesto.

| Necesidad | TimescaleDB | Cassandra |
|---|---|---|
| Escritura append-only de alta frecuencia | ✅ hypertables con chunks por día | ✅ excelente (escala lineal, multi-región) |
| Estado actual + histórico + zonas + alertas con **JOINs** | ✅ SQL completo, un solo motor | ❌ un modelo de tabla por consulta, sin joins |
| Consultas ad hoc del agente y de operación | ✅ | ❌ requiere conocer las consultas de antemano |
| Agregaciones temporales (`time_bucket`, agregados continuos) | ✅ nativo | ❌ requiere Spark u otro motor externo |
| Compresión / retención | ✅ columnar (>90 %), políticas automáticas | ⚠️ TTL; compactación con más carga operativa |
| Complejidad operativa | Baja (Postgres) | Alta (anillo, reparaciones, tuning) |

**Conclusión:** para este volumen y patrón de consultas, TimescaleDB da más capacidad con menos piezas.
Cassandra tiene sentido cuando se necesitan millones de escrituras/s multi-región con patrones de
acceso fijos. En ese caso el procesador solo cambiaría el adaptador del puerto `PositionWriter`. La
analítica OLAP sobre todo el histórico iría a **Druid**, que ingiere directo de Kafka; aquí la cubren
los *continuous aggregates* (`vehicle_activity_5m`).

Esquema en [`infra/db/init/001_schema.sql`](infra/db/init/001_schema.sql):
- `vehicle_positions` es **hypertable** con chunks diarios, `UNIQUE (vehicle_id, event_id, time)` para
  idempotencia, compresión segmentada por vehículo a los 7 días y retención de 180 días.
- `vehicle_state` tiene una fila por vehículo con **upsert monotónico**
  (`WHERE last_seen_at < EXCLUDED.last_seen_at`).
- `alerts` es idempotente con `UNIQUE (source_event_id, type)` y un id determinista (UUIDv5).

### 3.3 Idempotencia de punta a punta

1. El **móvil** genera el `eventId` (UUID) al capturar la coordenada.
2. **ingestion-api** descarta reintentos recientes con una caché TTL/LRU (solo optimización). Marca un
   evento como visto **después** de publicarlo, para no perder datos si falla Kafka.
3. **telemetry-processor** usa `INSERT … ON CONFLICT DO NOTHING RETURNING event_id`: solo lo nuevo muta
   el estado y genera alertas.
4. Las **alertas** usan un id determinista, así que un reproceso produce la misma alerta y la web
   deduplica por `alertId`.

El test k6 lo verifica: con 10 % de reenvíos, `positionsStored == distinctEvents` (sección 7).

### 3.4 Atomicidad procesador ↔ Kafka

Para cada lote se insertan posiciones, se actualiza el estado y se crean alertas en **una transacción**.
Luego se **publica en Kafka antes del COMMIT**:
- Si Kafka falla, hay ROLLBACK y el lote se re-entrega completo. No se pierden actualizaciones.
- Si el COMMIT falla después de publicar, el reproceso republica los mismos estados y alertas, con ids
  deterministas, y los consumidores son idempotentes.

Alternativa evaluada: *Transactional Outbox* + CDC (Debezium). Es más robusta, pero suma otro
componente; queda como siguiente paso.

### 3.5 Tiempo real: SSE en vez de WebSockets

El flujo es unidireccional (servidor → navegador). SSE reconecta solo, funciona sobre HTTP/2 y a través
de ALB/proxies sin *upgrade*, y el chat usa `POST`. Detalles en `fleet-api`:
- **Coalescing:** los cambios de estado se agrupan por vehículo y se emiten cada 1 s (solo importa el
  último). Con miles de vehículos, emitir cada punto saturaría el navegador.
- **Backpressure:** a un cliente lento se le omiten actualizaciones de posición (la siguiente las
  reemplaza), pero nunca las alertas.
- **Snapshot al conectar:** la suscripción se hace *antes* de leer el snapshot y lo intermedio se
  bufferiza, así que no hay huecos. Cada reconexión recibe un snapshot nuevo.
- El estado `offline` **se deriva al leer** (hora actual − `lastSeenAt`), en vez de un job que barra miles de filas.

---

## 4. App móvil offline-first (React Native)

```
apps/mobile/src
├── domain/            # Reglas puras: LocationFix → PositionEvent (contrato), filtro de precisión, backoff
├── application/       # Casos de uso y puertos: RecordPosition, SyncEngine, TrackingController
├── infrastructure/    # Adaptadores: SQLite outbox, HTTP gateway, NetInfo, expo-location, tarea background, scheduler
├── presentation/      # UI (DriverScreen) + hooks (useSyncExternalStore sobre los casos de uso)
└── di/container.ts    # Composition root (singleton compartido por la UI y la tarea de background)
```

### Estrategia

```mermaid
stateDiagram-v2
  [*] --> pending: GPS fix → INSERT en SQLite (siempre, con o sin red)
  pending --> inflight: claimBatch (≤100, orden cronológico, lease 60 s)
  inflight --> [*]: 202 aceptado → DELETE
  inflight --> dead: rechazo permanente por evento (no bloquea la cola)
  inflight --> pending: 503/429/5xx/timeout/red → release + backoff
  inflight --> pending: lease vencido (la app murió a mitad del envío)
```

| Aspecto | Decisión |
|---|---|
| **Escribir primero en local** | Cada lectura GPS va primero al outbox SQLite (WAL); la red nunca está en el camino crítico de la captura |
| **SQLite y no AsyncStorage** | Transacciones, índices y lecturas por lotes sin cargar todo el backlog en memoria; sobrevive a cierres abruptos |
| **Sincronización en bloque** | Lotes de ≤100 eventos en orden cronológico; hasta 50 lotes por flush para drenar backlogs largos |
| **Disparadores** | Reconexión (NetInfo), app en primer plano, timer de 30 s, umbral de 20 puntos nuevos, tarea de background |
| **Single-flight** | Disparos concurrentes comparten el mismo flush: no hay envíos duplicados en paralelo |
| **Aceptación parcial** | El servidor responde por evento: los aceptados se borran y los inválidos pasan a `dead` con su motivo. Un evento corrupto no bloquea la cola |
| **Reintentos** | Backoff exponencial con *full jitter* (2 s → 5 min) para evitar avalanchas al reconectar una zona entera. Se respeta `Retry-After` incluso si cambia la conectividad |
| **Leases** | Si la app muere con un lote en vuelo, el lease vence y se reenvía (seguro porque `eventId` es idempotente) |
| **Errores fatales** | 401/403: estado `blocked`, sin martillar al servidor |
| **Capacidad** | Tope de 50 000 filas (~70 h offline a 1 punto cada 5 s); se descartan primero los puntos más antiguos |
| **Calidad de datos** | Se descartan lecturas con precisión > 100 m; una velocidad `-1` (iOS) no se envía como dato |
| **Background** | `expo-location` + `expo-task-manager`: foreground service en Android, `UIBackgroundModes=location` en iOS; la tarea se registra en el ámbito global (Android puede despertar solo el runtime JS) |
| **Batería** | `deferredUpdatesInterval`, `distanceInterval` y lotes: menos despertares de radio |
| **Entornos** | `app.config.ts`: `APP_ENV=production` desactiva el tráfico HTTP en claro; `BUILD_NUMBER` de CI fija `versionCode`/`buildNumber` |

Para la demo, el interruptor **"Simular pérdida de red"** fuerza el modo offline sin activar el modo
avión, y la fuente **"Ruta simulada"** recorre Bogotá y se detiene dentro de una zona crítica.

---

## 5. Agente de IA

`services/ai-agent` implementa un agente con **tool calling** sobre Claude, usando el *Tool Runner* del
SDK oficial de Anthropic (`@anthropic-ai/sdk`, herramientas definidas con `betaZodTool`):

- **Modelo:** `claude-opus-5-5`, `effort: low` (chat operativo), máximo 6 iteraciones del loop. Tiene
  habilitado el *fallback* del lado del servidor (`fallbacks: "default"`) por si el modelo declina una
  petición.
- **Herramientas de solo lectura**, validadas con Zod y con límites de resultados: `find_vehicles`,
  `get_vehicle`, `list_critical_zones`, `get_recent_alerts`, `get_fleet_summary`. Consultan
  `fleet-api` por HTTP: el agente **no tiene acceso a la base de datos**.
- **Sin text-to-SQL:** el LLM nunca construye consultas ni URLs; solo elige herramientas y parámetros validados.
- **Stateless:** el historial viaja en cada petición, acotado a 20 turnos, así que escala
  horizontalmente sin sesión.
- **Puerto `FleetAssistant`** con dos adaptadores: `ClaudeFleetAssistant` y `RuleBasedFleetAssistant`
  (determinista, sin API key). Este puerto permite cambiar a LangChain o Semantic Kernel sin tocar el resto.

> **¿Por qué no LangChain?** La prueba lo propone como opción ("LangChain, Semantic Kernel, etc.").
> El Tool Runner del SDK oficial resuelve el loop agéntico con menos capas y dependencias, y con
> herramientas tipadas con el mismo Zod de los contratos. La abstracción vive en el puerto, no en el framework.

Ejemplo (`POST /v1/agent/chat`): *"¿Qué vehículos llevan detenidos más de 20 minutos en zonas
críticas?"*. El agente llama a `list_critical_zones` y a
`find_vehicles {status: "stopped", minStoppedMinutes: 20, inCriticalZone: true}`, y responde con la
lista de vehículos y zonas. La UI muestra qué herramientas se usaron y si la respuesta fue degradada.

---

## 6. Resiliencia

| Punto | Mecanismo | Comportamiento ante fallo |
|---|---|---|
| ingestion-api → Kafka | **Circuit Breaker** (tasa de fallos 50 %, timeout 5 s) | 503 + `Retry-After` inmediato; el móvil conserva los datos en el outbox |
| fleet-api → ai-agent | **Circuit Breaker** (timeout 60 s); los 4xx no abren el circuito | Respuesta degradada explícita (`degraded: true`); mapa y alertas siguen operando |
| ai-agent → fleet-api | **Circuit Breaker** + retry con backoff (solo GET idempotentes) | Error de herramienta devuelto al modelo (`is_error`) |
| Procesador ↔ DB/Kafka | Rollback + re-entrega con backoff; **DLQ** para mensajes no parseables | Nada se pierde ni se descarta en silencio |
| Móvil ↔ ingesta | Outbox + backoff con jitter + leases | Funciona offline indefinidamente (hasta el tope de capacidad) |
| Despliegues ECS | *Deployment circuit breaker* con rollback automático | Una versión que no pasa los health checks se revierte sola |
| Apagado | `SIGTERM` → cierre ordenado (HTTP, consumidores, pools) con `tini` como PID 1 | No se pierden offsets ni mensajes en vuelo |

El circuit breaker (`packages/resilience`) está implementado sin dependencias (estados
CLOSED/OPEN/HALF_OPEN, ventana deslizante, mínimo de llamadas, timeout con `AbortSignal`, reloj
inyectable) para poder usarlo en Node y en React Native, con 9 tests unitarios. El estado de cada
breaker se expone en `/health/ready`.

---

## 7. Caos y carga (k6)

[`infra/k6/fleet-load.js`](infra/k6/fleet-load.js): **1 VU = 1 vehículo** con su propia ruta. Inyecta
**10 % de peticiones duplicadas** (reenvío idéntico del lote anterior) y **5 % de errores** (JSON
corrupto, sobre inválido, credencial robada, coordenadas imposibles). El *teardown* verifica la
idempotencia en TimescaleDB.

```bash
docker compose --profile load run --rm k6                         # 300 vehículos, 2 min
K6_VEHICLES=500 K6_DURATION=5m docker compose --profile load run --rm k6
```

**Resultado de referencia** (300 vehículos, 1 min estable, laptop con la pila completa en Docker):

| Métrica | Resultado | Umbral |
|---|---|---|
| Peticiones | 15 134 (~142 req/s, ~616 eventos/s) | — |
| Latencia lotes válidos p95 / p99 | **4.7 ms / 20 ms** | < 300 ms / < 1 s |
| Lotes válidos aceptados | 100 % (12 850) | > 99 % |
| Duplicados respondidos de forma idempotente | 100 % (1 524) | > 99 % |
| Errores inyectados rechazados correctamente (4xx) | 100 % (759) | 100 % |
| Errores 5xx | **0** | 0 |
| Filas en TimescaleDB vs eventos distintos | **78 405 = 78 405** (cero duplicados) | iguales |

> `http_req_failed ≈ 3.7 %` corresponde exactamente a los 4xx **inyectados a propósito**.

---

## 8. Infraestructura como código (AWS)

```
infra/terraform
├── modules/
│   ├── platform/      # Composición del entorno: VPC, ALB, ECS, ECR, secretos, MSK, Timescale
│   ├── ecs-service/   # Servicio Fargate genérico (IAM mínimo, Service Connect, autoescalado, rollback)
│   ├── msk/           # Amazon MSK: 3 brokers multi-AZ, TLS, SASL/SCRAM, CMK
│   └── timescale/     # Timescale Cloud (TimescaleDB gestionado en AWS)
└── environments/
    ├── dev/           # Cuenta de workload fleet-dev
    └── prod/          # Cuenta de workload fleet-prod (NAT por AZ, HA en DB, brokers m7g)
```

**Multi-cuenta (Control Tower):**
- Management, Audit y Log Archive las gestiona Control Tower (guardrails y CloudTrail organizacional).
- **Shared Services** aloja el estado de Terraform (S3 con `use_lockfile`) y la identidad OIDC de GitHub Actions.
- Cada entorno es una **cuenta de workload** aislada. El provider asume `fleet-terraform-deployer` en la cuenta destino.

**Decisiones:**
- **ECS Fargate (ARM64/Graviton):** sin servidores que parchear y ~20 % mejor precio/rendimiento.
  Service Connect para el tráfico entre servicios; `ai-agent` no se expone a Internet.
- **ALB** con TLS 1.3, `idle_timeout = 300 s` para SSE y rutas por path (`/v1/telemetry/*` va a
  ingestion, `/v1/*` a fleet-api y `/` a web).
- **MSK aprovisionado con SASL/SCRAM y no MSK Serverless:** Serverless solo admite IAM auth, que kafkajs
  no soporta. Ver la [Auditoría de IA](#11-auditoría-de-ia).
- **TimescaleDB:** RDS/Aurora no soportan la extensión, así que se usa **Timescale Cloud** (gestionado,
  HA y PITR). La alternativa es autogestionarlo en EC2/EKS.
- **Secretos** en Secrets Manager, inyectados por ECS. Cada servicio solo puede leer **sus** secretos.
  Los valores sensibles (API key de Anthropic, clave de dispositivos) se cargan fuera de Terraform.
- **ECR** con tags inmutables y escaneo de imágenes al publicar.

```bash
cd infra/terraform/environments/dev
cp terraform.tfvars.example terraform.tfvars        # cuenta, dominio, certificado ACM, image_tag
export TIMESCALE_PROJECT_ID=... TIMESCALE_ACCESS_KEY=... TIMESCALE_SECRET_KEY=...
terraform init && terraform plan && terraform apply
```

`terraform validate` pasa contra los esquemas reales de los providers (AWS 6.x, Timescale 2.x) y del
módulo VPC; CI lo ejecuta en cada PR.

---

## 9. CI/CD

| Workflow | Disparador | Qué hace |
|---|---|---|
| [`ci.yml`](.github/workflows/ci.yml) | PR / push a `main` | Build, typecheck y tests de packages y servicios; build y lint de la web; build de las 4 imágenes Docker (caché GHA); `terraform fmt`/`validate` |
| [`mobile-ci.yml`](.github/workflows/mobile-ci.yml) | PR que toca `apps/mobile` o `contracts` | Typecheck, Jest con cobertura, `expo-doctor` y `expo export` (verifica que Metro compila iOS y Android) |
| [`mobile-release.yml`](.github/workflows/mobile-release.yml) | Tag `mobile-v*` o manual | Tests → `expo prebuild` (CNG) → **Fastlane**: Android (AAB firmado → Play, track interno) e iOS (`match` + IPA → TestFlight) |

**Fastlane** ([`apps/mobile/fastlane/Fastfile`](apps/mobile/fastlane/Fastfile)):
- Las carpetas `ios/` y `android/` **no se versionan**: se generan desde `app.json`/`app.config.ts`
  (Continuous Native Generation), que son la fuente única de verdad.
- **Android:** la firma se inyecta por propiedades de Gradle (`android.injected.signing.*`), sin editar
  el `build.gradle` generado.
- **iOS:** usa `match` en modo solo lectura y una API key de App Store Connect (sin 2FA en CI).
- El número de build sale de `github.run_number` y se inyecta como `BUILD_NUMBER`.
- Los secretos viven en el environment `mobile-production` de GitHub, con aprobación manual.

Secretos esperados: `ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`,
`ANDROID_KEY_PASSWORD`, `PLAY_STORE_JSON_KEY`, `ASC_KEY_ID`, `ASC_ISSUER_ID`, `ASC_KEY_P8_BASE64`,
`MATCH_GIT_URL`, `MATCH_PASSWORD`, `MATCH_GIT_BASIC_AUTHORIZATION`.

---

## 10. Testing

```bash
pnpm test        # 61 tests: packages, servicios (Vitest) y móvil (Jest)
pnpm typecheck   # 10 proyectos
```

| Paquete | Qué cubren los tests |
|---|---|
| `resilience` (9) | Transiciones del breaker, ventana deslizante, timeout con abort, backoff y `Retry-After` |
| `contracts` (8) | Validación de esquemas (coordenadas, UUID, inyección en ids), Haversine |
| `ingestion-api` (8) | Aceptación parcial, idempotencia, "no marcar visto si falla Kafka", 401/400/202, 503 con breaker abierto |
| `telemetry-processor` (11) | Máquina de estados (alerta única por episodio, eventos fuera de orden, edge-trigger), backlog desordenado, redelivery, rollback con ids deterministas |
| `fleet-api` (7) | Vista derivada (offline/minutos), consulta del caso de la prueba, coalescing SSE, fallback y apertura del breaker |
| `ai-agent` (4) | Intención de la pregunta de ejemplo, uso correcto de herramientas, rechazo de input del LLM fuera de límites |
| `mobile` (14) | SyncEngine: offline, sincronización en bloque, `Retry-After`, backoff, aceptación parcial, single-flight, recuperación de leases, 401; RecordPosition: unidades, precisión, capacidad |

Las reglas de dominio y los casos de uso se prueban con **fakes en memoria** que replican la semántica
de los adaptadores reales (no con mocks de librerías). La integración se valida de punta a punta con
Docker Compose y k6.

---

## 11. Auditoría de IA

<!--
  NOTA PARA EL CANDIDATO: esta sección describe hallazgos reales del desarrollo con el agente
  (Claude Code). Revísala, ajústala a tu propia experiencia y complétala con tus palabras:
  en la sustentación te pedirán defender cada caso.
-->

El código se generó con un agente (Claude Code) guiado por [`CLAUDE.md`](CLAUDE.md) y
[`.cursorrules`](.cursorrules). Cada entrega del agente pasó por el mismo ciclo de verificación:
typecheck, tests, ejecución real, Docker, k6 e inspección visual del simulador y del navegador. Estos
son los casos donde el enfoque inicial del agente era deficiente y cómo se corrigió.

### Caso 1 — Arquitectura: IaC incompatible con el código (MSK Serverless + IAM)

- **Propuesta inicial:** para Kafka en AWS, la primera opción planteada fue **MSK Serverless**
  (gestionado y sin capacidad que dimensionar), que solo admite autenticación **IAM**.
- **Problema detectado al auditar:** el cliente de los servicios (kafkajs) **no implementa el mecanismo
  SASL de IAM de AWS**. La infraestructura se habría desplegado "bien" y los servicios no habrían podido
  conectarse. El código y la IaC estaban diseñados por separado, sin validar que fueran compatibles.
- **Corrección:** **MSK aprovisionado con TLS + SASL/SCRAM-SHA-512**, que kafkajs sí soporta:
  - secreto `AmazonMSK_*` cifrado con una CMK propia y `aws_msk_scram_secret_association`;
  - soporte SASL añadido a la fábrica de Kafka (`kafkaSaslFromEnv` en `packages/service-kit`);
  - credenciales inyectadas por ECS desde Secrets Manager, con IAM de mínimo privilegio por servicio.
- **Estándar aplicado:** la IaC debe ser coherente con el runtime y verificable (`terraform validate`
  contra los esquemas reales en CI). Mínimo privilegio y nada de secretos en texto plano.

### Caso 2 — Código/Operación: health checks que tumbaban toda la pila (IPv6 en Alpine)

- **Propuesta inicial:** el agente generó los health checks como `wget http://localhost:PORT/health/live`,
  tanto en Docker Compose como en la *task definition* de ECS (Terraform).
- **Problema:** en imágenes Alpine, `localhost` resuelve primero a `::1` (IPv6) y Fastify escuchaba en
  `0.0.0.0` (solo IPv4). Los contenedores quedaban `unhealthy` aunque los servicios funcionaban.
  `depends_on: service_healthy` bloqueaba el arranque de toda la pila. En AWS, el *deployment circuit
  breaker* de ECS habría revertido cada despliegue indefinidamente.
- **Detección:** solo al **ejecutar** la pila; los tests unitarios no podían verlo. El agente había
  replicado el mismo defecto en dos capas.
- **Corrección:** `127.0.0.1` explícito en Compose y en el módulo `ecs-service`.
- **Lección:** el código generado debe validarse en ejecución real, y un defecto del agente debe
  buscarse en todas las capas donde pudo replicarse.

### Caso 3 — Dependencia externa obsoleta: mapa con proveedor que exige API key

- **Propuesta inicial:** el agente usó las teselas `basemaps.cartocdn.com` (tema oscuro). Fueron
  gratuitas durante años, pero hoy exigen API key.
- **Problema:** el mapa se renderizaba con la marca de agua "API KEY REQUIRED". El conocimiento del
  agente estaba desactualizado respecto al servicio real.
- **Detección:** verificación visual del portal (Chrome headless controlado por DevTools Protocol).
- **Corrección:** teselas estándar de OpenStreetMap con atribución, oscurecidas por CSS, sin API key.
  En producción se usaría un proveedor contratado (Mapbox o MapTiler) con la clave por variable de entorno.

### Caso 4 — Framework: lectura del reloj durante el prerender (Next.js 16)

- **Propuesta inicial:** `useState(() => Date.now())` en el hook del reloj del dashboard.
- **Problema:** con `cacheComponents`, Next 16 **falla el build**: ese valor quedaría congelado en el
  HTML estático con la hora del build.
- **Corrección:** el valor inicial se lee en `useEffect`, como recomienda la documentación versionada
  incluida en `node_modules/next/dist/docs`, que el `AGENTS.md` de la web obliga a consultar.
- **Contracaso (no "arreglar" lo que no está roto):** una captura headless posterior mostraba
  "0 min detenido". Antes de cambiar código se verificó con CDP que era un artefacto del modo
  *screenshot* (reloj virtual congelado). En un navegador real el valor era correcto, así que no se tocó.

### Reglas preventivas: anti-patrones típicos del código generado por IA, bloqueados desde el contexto

Estos anti-patrones aparecen con frecuencia en código generado por IA para este tipo de sistema.
`CLAUDE.md`/`.cursorrules` los prohíben explícitamente y la implementación usa el enfoque correcto:

| Anti-patrón frecuente | Riesgo | Enfoque aplicado |
|---|---|---|
| Agente que genera SQL (text-to-SQL) | Inyección y fuga de datos; el LLM con acceso a la DB | Herramientas tipadas de solo lectura vía API (`services/ai-agent/src/application/fleet-tools.ts`) |
| AsyncStorage con un array JSON para la cola offline | Sin transacciones, todo en memoria, corrupción al morir la app | Outbox SQLite con estados y leases (`sqlite-outbox-repository.ts`) |
| Deduplicar solo en memoria | Duplicados con múltiples réplicas o reinicios | `UNIQUE` + `ON CONFLICT` en TimescaleDB; la caché es solo optimización |
| Marcar "visto" antes de publicar | Pérdida silenciosa de datos si Kafka falla | `markSeen` después de publicar (con test) |
| Rechazar el lote completo por un evento inválido | *Poison pill* que bloquea la cola del dispositivo para siempre | Aceptación parcial por evento y estado `dead` en el móvil |
| `INSERT` por fila en un loop | Cuello de botella con miles de dispositivos | `INSERT … SELECT unnest(...)` (un round-trip por lote) |
| Key aleatoria o nula en Kafka | Pérdida de orden por vehículo y locks distribuidos | key = `vehicleId` |
| Retry sin jitter / sin respetar `Retry-After` | Avalancha sincronizada al volver la red | Backoff con *full jitter* y `Retry-After` prioritario |

---

## 12. Entorno de trabajo agéntico

Ver [`docs/agentic-workflow.md`](docs/agentic-workflow.md). Resumen:

- **Contexto en capas:**
  - [`CLAUDE.md`](CLAUDE.md) y [`.cursorrules`](.cursorrules) definen las reglas de arquitectura no
    negociables, las convenciones y una *Definition of Done* para todo cambio generado por IA.
  - Los `AGENTS.md` de `apps/mobile` (Expo) y `apps/web` (Next.js) obligan al agente a leer la
    documentación **de la versión instalada** en vez de confiar en su entrenamiento.
- **Contratos primero:** `@fleet/contracts` se define antes que cualquier servicio. El agente trabaja
  contra tipos y esquemas compartidos, lo que reduce las "alucinaciones" de interfaces.
- **Ciclo de verificación obligatorio:** typecheck → tests con fakes → ejecución local → Docker → k6 →
  inspección visual (simulador iOS y Chrome por CDP).
- Guion del video: [`docs/guion-video.md`](docs/guion-video.md).

---

## 13. Trade-offs y siguientes pasos

| Simplificación del MVP | Siguiente paso en producción |
|---|---|
| Clave de dispositivo compartida (`x-device-key`) | Enrolamiento por dispositivo: JWT de corta vida o mTLS, credencial en Keychain/Keystore (expo-secure-store) |
| JSON + Zod en Kafka | Schema Registry (Avro/Protobuf) con compatibilidad *backward* |
| Publicación antes del commit con ids deterministas | Transactional Outbox + Debezium (CDC) |
| Caché de duplicados por instancia | Redis/ElastiCache compartido |
| Geocercas circulares calculadas en el procesador | PostGIS con polígonos e índices GiST |
| Agregados continuos de Timescale | Druid ingiriendo de Kafka para OLAP de toda la flota |
| Autoescalado por CPU | Autoescalado del procesador por *consumer lag* (métrica `MaxOffsetLag` de MSK) |
| Logs estructurados | OpenTelemetry (trazas desde el móvil hasta la DB) y métricas Prometheus |
| kafkajs (mantenimiento lento) | `@confluentinc/kafka-javascript` (API compatible, librdkafka) detrás del mismo puerto |
| Outbox SQLite sin cifrar | SQLCipher y *certificate pinning* en el móvil |
| Muestreo GPS fijo | Muestreo adaptativo por velocidad y actividad (batería) |
| Sin E2E móvil | Maestro / Detox en CI; EAS Update para hotfixes OTA |
| Teselas OSM públicas | Proveedor de mapas contratado (Mapbox / MapTiler) |

**Gestión de recursos:** toda la pila corre en una laptop de 16 GB (Kafka y TimescaleDB limitados a
1 GB cada uno). Si el entorno local no alcanza, el agente funciona sin API key (proveedor `mock`) y los
servicios pueden levantarse por separado contra Kafka y Timescale.
