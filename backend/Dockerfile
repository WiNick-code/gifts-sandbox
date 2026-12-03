FROM node:22-alpine

# Node 22 обязателен: бэкенд исполняет TypeScript движка и модуля проверки макетов
# напрямую (require('...*.ts')), а также require ESM — node:18 это не умеет.
WORKDIR /app

COPY package*.json ./
RUN npm install

COPY . .

EXPOSE 3001

CMD ["npm", "run", "dev"]
