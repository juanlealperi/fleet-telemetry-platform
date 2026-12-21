# syntax=docker/dockerfile:1.7
# Imagen única parametrizada para los microservicios Node del monorepo.
#   docker build -f infra/docker/service.Dockerfile --build-arg SERVICE=ingestion-api .
ARG NODE_VERSION=24-alpine

FROM node:${NODE_VERSION} AS base
RUN npm install -g pnpm@12.23.0 && apk add --no-cache tini
WORKDIR /repo

# --- build: instala SOLO el grafo de dependencias del servicio y compila ---
FROM base AS build
ARG SERVICE
COPY . .
RUN --mount=type=cache,id=pnpm,target=/root/.local/share/pnpm/store \
    pnpm install --frozen-lockfile --filter "@fleet/${SERVICE}..."
RUN pnpm --filter "@fleet/${SERVICE}..." run build

# --- prod-deps: mismo grafo sin devDependencies ni scripts ---
FROM base AS prod-deps
ARG SERVICE
COPY . .
RUN --mount=type=cache,id=pnpm,target=/root/.local/share/pnpm/store \
    pnpm install --frozen-lockfile --prod --ignore-scripts --filter "@fleet/${SERVICE}..."

# --- runtime: node + node_modules de producción + artefactos compilados ---
FROM node:${NODE_VERSION} AS runtime
ARG SERVICE
ENV NODE_ENV=production
RUN apk add --no-cache tini
WORKDIR /repo
COPY --from=prod-deps /repo/node_modules ./node_modules
COPY --from=build /repo/package.json ./package.json
COPY --from=build /repo/packages ./packages
COPY --from=build /repo/services/${SERVICE}/package.json ./services/${SERVICE}/package.json
COPY --from=build /repo/services/${SERVICE}/dist ./services/${SERVICE}/dist
WORKDIR /repo/services/${SERVICE}
USER node
# tini como PID 1: reenvía SIGTERM para el apagado ordenado (drenar consumidores Kafka).
ENTRYPOINT ["/sbin/tini", "--"]
CMD ["node", "dist/main.js"]
