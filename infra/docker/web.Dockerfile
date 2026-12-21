# syntax=docker/dockerfile:1.7
# Portal web (Next.js, salida standalone).
ARG NODE_VERSION=24-alpine

FROM node:${NODE_VERSION} AS build
RUN npm install -g pnpm@12.23.0
WORKDIR /repo
COPY . .
RUN --mount=type=cache,id=pnpm,target=/root/.local/share/pnpm/store \
    pnpm install --frozen-lockfile --filter "@fleet/web..."
# Variables NEXT_PUBLIC_* se resuelven en build (las consume el navegador).
ARG NEXT_PUBLIC_FLEET_API_URL=http://localhost:4000
ENV NEXT_PUBLIC_FLEET_API_URL=${NEXT_PUBLIC_FLEET_API_URL} NEXT_TELEMETRY_DISABLED=1
RUN pnpm --filter "@fleet/web^..." run build && pnpm --filter "@fleet/web" run build

FROM node:${NODE_VERSION} AS runtime
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PORT=3000 HOSTNAME=0.0.0.0
WORKDIR /app
COPY --from=build /repo/apps/web/.next/standalone ./
COPY --from=build /repo/apps/web/.next/static ./apps/web/.next/static
COPY --from=build /repo/apps/web/public ./apps/web/public
USER node
EXPOSE 3000
CMD ["node", "apps/web/server.js"]
