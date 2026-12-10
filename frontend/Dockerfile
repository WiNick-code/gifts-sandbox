FROM node:18-alpine

WORKDIR /app

# Фронтенд — workspace репозитория (npm workspaces), но образ собирается из ./frontend
# отдельно: ставятся только его зависимости по манифесту, без корневого lock-файла.
COPY package*.json ./
RUN npm install

COPY . .

EXPOSE 3000

CMD ["npm", "run", "dev"]
