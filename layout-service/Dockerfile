FROM node:22-alpine

# Node 22 обязателен: модуль исполняет TypeScript ядра проверки макетов (layout/src)
# напрямую, без сборки. Внешняя зависимость одна — драйвер PostgreSQL.
WORKDIR /app

COPY package*.json ./
RUN npm ci --omit=dev

COPY . .

EXPOSE 3002

CMD ["node", "src/server.ts"]
