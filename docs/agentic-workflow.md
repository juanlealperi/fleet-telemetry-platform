# Entorno de trabajo agéntico

Cómo se estructuró el trabajo con el agente de IA (Claude Code; las mismas reglas aplican a Cursor vía
`.cursorrules`) para que funcionara como **exoesqueleto y no como muleta**: el agente acelera la
escritura, y la arquitectura, los límites y la verificación los define el ingeniero.

## 1. Contexto en capas

| Archivo | Alcance | Para qué |
|---|---|---|
| [`CLAUDE.md`](../CLAUDE.md) | Todo el repo | Mapa del monorepo, reglas de arquitectura no negociables, convenciones, *Definition of Done*, comandos |
| [`.cursorrules`](../.cursorrules) | Todo el repo (Cursor) | Las mismas reglas en formato compacto y prescriptivo |
| [`apps/mobile/AGENTS.md`](../apps/mobile/AGENTS.md) | App Expo | "Expo cambió: no confíes en tu entrenamiento": leer la documentación versionada (SDK 58) y usar `npx expo install` |
| [`apps/web/AGENTS.md`](../apps/web/AGENTS.md) | Web Next.js | "Este no es el Next.js que conoces": leer `node_modules/next/dist/docs` antes de escribir código |

La idea clave es que **las reglas viven en el repositorio, no en el prompt**. Cualquier sesión (o
cualquier persona del equipo con cualquier IDE agéntico) parte del mismo contrato.

## 2. Flujo de trabajo

1. **Plan y contratos primero.** Antes de cualquier servicio se escribieron los esquemas de
   `@fleet/contracts` (eventos, tópicos, estado, alertas, chat). El agente trabaja contra tipos
   compartidos, así que no puede "inventar" la forma de un payload entre servicios.
2. **Dominio + tests con fakes.** Reglas puras (máquina de estados, partición de lotes, motor de sync)
   con tests sobre fakes en memoria que replican la semántica real (orden, leases, transacciones).
3. **Adaptadores** (Kafka, Postgres, HTTP, SQLite, expo-location) detrás de *ports*.
4. **Composition root** (`main.ts` / `di/container.ts`): único lugar con `new` de infraestructura.
5. **Ciclo de verificación** después de cada bloque:
   `typecheck → tests → ejecución local (tsx) → docker compose → k6 → inspección visual`.
   La inspección visual usó el simulador iOS (`xcrun simctl`) y Chrome headless controlado por DevTools
   Protocol para leer el DOM y capturar pantallas reales, no solo "que compile".

## 3. Plantillas de prompt utilizadas

**Implementar un caso de uso**
```
Implementa <caso de uso> en services/<svc>/src/application siguiendo CLAUDE.md.
1) Define primero el/los port(s) en application/ports.ts.
2) La regla de negocio va en domain/ como función pura.
3) Escribe tests con fakes en memoria (no mocks de librerías) que cubran: duplicados,
   eventos fuera de orden y fallo de la dependencia.
4) No importes infraestructura en domain/ ni en application/.
```

**Auditoría de un diff generado**
```
Audita este cambio contra la Definition of Done de CLAUDE.md. Para cada punto responde con
evidencia (archivo:línea): ¿es idempotente? ¿qué pasa si cae la red / Kafka / la DB a mitad?
¿escala con 10k dispositivos (round-trips, memoria, locks)? ¿hay secretos o SQL sin parametrizar?
¿se respeta la dirección de dependencias? Propón el refactor mínimo para cada falla.
```

**Verificación contra la versión instalada (anti "API drift")**
```
Antes de usar <API de Expo/Next/Fastify>, lee la definición de tipos o la documentación de la versión
instalada en node_modules y cita la firma exacta. Si difiere de lo que recuerdas, usa la instalada.
```

## 4. API drift real detectado y corregido

El ecosistema cambia más rápido que el entrenamiento de cualquier modelo. Estos cambios aparecieron
durante el desarrollo y se resolvieron leyendo la versión instalada:

| Herramienta | Cambio | Resolución |
|---|---|---|
| TypeScript 6 | `types` ya no incluye `@types/*` automáticamente | `"types": ["node"]` / `["jest"]` explícito |
| Fastify 5.12 | `disableRequestLogging` deprecado | `logController: new LogController({...})` |
| Next.js 16 + `cacheComponents` | Bloquea `Date.now()` durante el prerender | Lectura del reloj en `useEffect` |
| Next.js 16 | Tipos globales (`LayoutProps`) generados por `next typegen` | Script `typecheck: next typegen && tsc --noEmit` |
| pnpm 12 | Falla la instalación si hay *build scripts* no aprobados | `allowBuilds` explícito en `pnpm-workspace.yaml` |
| Expo SDK 58 | Opciones del plugin de `expo-location` (`isIosBackgroundLocationEnabled`, etc.) | Leídas de `plugin/build/withLocation.d.ts` |
| Monorepo + Metro | El *entry* del bundle es relativo a la raíz del workspace | Verificado pidiendo `apps/mobile/index.bundle` a Metro |
| CARTO basemaps | Ahora exige API key | Teselas OSM (ver Auditoría, caso 3) |

## 5. Qué se delegó al agente y qué no

| Delegado al agente | Decidido y verificado por el ingeniero |
|---|---|
| Boilerplate de adaptadores, DTOs, rutas HTTP, componentes de UI | Límites de servicios, contratos y semántica de entrega (*effectively-once*) |
| Primera versión de tests a partir de los escenarios definidos | Qué escenarios importan (redelivery, fuera de orden, poison pill, lease vencido) |
| Terraform de recursos estándar | Modelo multi-cuenta, compatibilidad IaC ↔ runtime (MSK SCRAM vs IAM) |
| Estilos y layout del dashboard | Estrategia SSE (coalescing, backpressure, snapshot sin huecos) |
