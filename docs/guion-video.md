# Guion sugerido — Video de sustentación (≈ 9 min, YouTube no listado)

> Antes de grabar: `docker compose up -d --build`, el portal abierto en http://localhost:3000, el
> simulador iOS con la app (`cd apps/mobile && npx expo run:ios`) y una terminal en la raíz del repo.

## 0:00 – 0:45 · Contexto
- Qué es: portal de monitoreo de flotas con ingesta por eventos, IA y app de conductor offline-first.
- Stack elegido y por qué un monorepo TypeScript: contratos compartidos (`@fleet/contracts`) entre
  móvil, backend y web.

## 0:45 – 2:30 · Arquitectura (diagrama del README)
- Flujo: móvil → ingestion-api → Kafka → processor → TimescaleDB → fleet-api (SSE) → web; ai-agent con herramientas.
- Kafka: key = `vehicleId` (orden sin locks), tópico de estado compactado, DLQ, *effectively-once*
  (productor idempotente + consumidor idempotente).
- Por qué TimescaleDB y no Cassandra para este volumen (tabla del README §3.2).
- Circuit breakers: Kafka → 503 + `Retry-After`; agente → respuesta degradada.

## 2:30 – 5:30 · Demo funcional
1. **Portal:** KPIs, mapa en vivo, alertas "detenido > 20 min en zona crítica" (vienen del backlog offline del simulador).
2. **Chat IA:** "¿Qué vehículos llevan detenidos más de 20 minutos en zonas críticas?" → mostrar las
   herramientas usadas (`find_vehicles`, `list_critical_zones`).
3. **Móvil offline-first:** iniciar turno con ruta simulada → activar "Simular pérdida de red" → los
   pendientes del outbox suben → desactivar → sincronización en lotes (pendientes a 0 y el vehículo
   TRK-900 se actualiza en el mapa del portal).
4. **Resiliencia:** `docker compose stop ai-agent` → el chat responde "degradado" y el mapa sigue vivo →
   `docker compose start ai-agent`.
5. **k6:** `docker compose --profile load run --rm k6` (o mostrar el resultado guardado): 10 %
   duplicados, 5 % errores, 0 errores 5xx, `positionsStored == distinctEvents`.

## 5:30 – 7:30 · Demostración de aceleración agéntica (≈ 2 min, obligatorio)
- Abrir `CLAUDE.md`: reglas no negociables + *Definition of Done*.
- Mostrar `.cursorrules` (las mismas reglas para Cursor) y los `AGENTS.md` de Expo/Next (obligan a
  leer la documentación de la versión instalada).
- Mostrar `docs/agentic-workflow.md`: contratos primero, plantillas de prompt y ciclo de verificación.
- Ejemplo en vivo (opcional): pedirle al agente un cambio pequeño y auditarlo con la plantilla de auditoría.

## 7:30 – 9:00 · Auditoría de IA (README §11)
- Caso 1: MSK Serverless (IAM) incompatible con kafkajs → MSK con SCRAM + soporte SASL en el código.
- Caso 2: health checks con `localhost` (IPv6) que tumbaban la pila y habrían revertido cada despliegue en ECS.
- Mencionar los anti-patrones bloqueados desde el contexto (text-to-SQL, AsyncStorage, dedupe en memoria).

## 9:00 – 9:30 · Cierre
- Trade-offs conscientes y siguientes pasos (Outbox + Debezium, Schema Registry, enrolamiento de dispositivos, autoescalado por lag).
- IaC multi-cuenta (Control Tower) y pipeline móvil (tag → prebuild → Fastlane → Play/TestFlight).
