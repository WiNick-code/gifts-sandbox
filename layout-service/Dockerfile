# Образ модуля проверки макетов для стенда песочницы (docker-compose).
# Контекст сборки — корень репозитория: модуль — workspace, и npm ci сверяет
# корневой lockfile с манифестами всех workspace (backend, frontend, layout-service).
FROM node:22-alpine

# Node 22 обязателен: модуль исполняет TypeScript ядра проверки макетов (layout/src)
# напрямую, без сборки. Внешняя зависимость одна — драйвер PostgreSQL.
WORKDIR /app
ENV NODE_ENV=production
# Корень модуля: здесь лежат seed/ (предустановленные пресеты) и dist/ (админка)
ENV GIFTS_ROOT=/app

# Манифесты workspaces + корневой lockfile → зависимости только модуля (pg)
COPY package.json package-lock.json ./
COPY backend/package.json ./backend/
COPY frontend/package.json ./frontend/
COPY layout-service/package.json ./layout-service/
RUN npm ci --omit=dev --workspace layout-service

# Код модуля и ядро проверки; сборка страницы админки — при сборке образа (нужен только Node)
COPY layout ./layout
COPY layout-service ./layout-service
COPY seed ./seed
COPY web ./web
COPY scripts ./scripts
RUN node scripts/build-admin.ts \
    && mkdir -p /app/layout-service/data/objects \
    && chown -R node:node /app

USER node
EXPOSE 3002
ENV LAYOUT_OBJECTS_DIR=/app/layout-service/data/objects

# /healthz отвечает без ключа — для проверок контейнера и балансировщика.
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:3002/healthz').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]

CMD ["node", "layout-service/src/server.ts"]
