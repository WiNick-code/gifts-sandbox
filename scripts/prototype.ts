// Локальный запуск прототипа целиком, без Docker: модуль проверки макетов → бэкенд
// сайта → фронтенд. Перед стартом собирает демо-страницы (админка пресетов — это страница
// модуля, dist/layout-admin.html).
//
//   node scripts/prototype.ts                       # модуль на файловом хранилище (демо)
//   LAYOUT_DATABASE_URL=postgresql://… node scripts/prototype.ts   # модуль на PostgreSQL
//   node scripts/prototype.ts --no-build            # не пересобирать демо-страницы
//
// Порты: LAYOUT_PORT (3002), BACKEND_PORT (3001), FRONTEND_PORT (3000). Ключи доступа
// к модулю — LAYOUT_SERVICE_KEY и LAYOUT_ADMIN_KEY: без них модуль отвечает только с localhost
// и без авторизации. Бэкенду передаётся адрес модуля и сервисный ключ; фронтенд ходит
// только на бэкенд. Ctrl+C останавливает всё.
//
// GIFTS_PUBLIC_HOST — адрес этого компьютера в локальной сети (например 192.168.1.20): его
// печатает баннер, чтобы открыть витрину и ссылки КП (/p/<токен>) с телефона в той же сети.
// CHROME_PATH — путь к Chromium для PDF (иначе бэкенд ищет его в ~/.cache/gifts-chromium/;
// нет Chromium — страница предлагает печать браузером). Кабинет КП без PostgreSQL лежит
// в backend/proposals.json.

import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));

// Порты из окружения — только целые в диапазоне TCP-портов: что-то другое означает
// ошибку конфигурации, и адреса процессов не собираются из непроверенных значений.
const portEnv = (name: string, fallback: number): number => {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > 65535) {
    throw new Error(`${name}: нужен целым порт 1–65535, получилось — ${raw}`);
  }
  return n;
};
const LAYOUT_PORT = portEnv('LAYOUT_PORT', 3002);
const BACKEND_PORT = portEnv('BACKEND_PORT', 3001);
const FRONTEND_PORT = portEnv('FRONTEND_PORT', 3000);
// Адрес в локальной сети — только имя или IP (IPv6 — в скобках): без схемы, порта и пути,
// иначе адреса в ссылках склеивались бы из непроверенных значений.
const PUBLIC_HOST = (() => {
  const value = process.env.GIFTS_PUBLIC_HOST || '';
  if (!value) return 'localhost';
  if (!/^[A-Za-z0-9.-]+$/.test(value) && !/^\[[0-9A-Fa-f:]+\]$/.test(value)) {
    throw new Error(`GIFTS_PUBLIC_HOST: нужен адрес без схемы и пути (например 192.168.1.20), получилось — ${value}`);
  }
  return value;
})();

const children: ChildProcess[] = [];
let stopping = false;

const stopAll = (): void => {
  if (stopping) return;
  stopping = true;
  for (const child of children) {
    if (child.exitCode === null) child.kill('SIGTERM');
  }
};
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    stopAll();
    setTimeout(() => process.exit(0), 300).unref();
  });
}

function start(name: string, args: string[], cwd: string, env: NodeJS.ProcessEnv): ChildProcess {
  const child = spawn(process.execPath, args, { cwd, env: { ...process.env, ...env }, stdio: 'inherit' });
  children.push(child);
  child.on('exit', (code) => {
    // упал один процесс — гасим остальные: прототип работает только целиком
    if (stopping || code === 0 || code === null) return;
    console.log(`\n[${name}] остановился с кодом ${code} — останавливаем остальные процессы`);
    stopAll();
    process.exitCode = code;
  });
  return child;
}

async function waitFor(url: string, label: string, timeoutMs: number, headers: Record<string, string> = {}): Promise<boolean> {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    try {
      const res = await fetch(url, { headers, signal: AbortSignal.timeout(2000) });
      if (res.ok) return true;
    } catch {
      /* ещё не поднялся — пробуем снова */
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  console.log(`[${label}] не ответил за ${Math.round(timeoutMs / 1000)} с`);
  return false;
}

if (!process.argv.includes('--no-build')) {
  console.log('Собираем демо-страницы (dist/)…');
  await new Promise<void>((resolve, reject) => {
    const build = start('build', ['scripts/build-web.ts'], root, {});
    build.on('exit', (code) => (code === 0 ? resolve() : reject(new Error('Сборка демо-страниц не удалась'))));
  });
}

if (!existsSync(join(root, 'node_modules', 'express')) && !existsSync(join(root, 'backend', 'node_modules', 'express'))) {
  console.log('Нет зависимостей бэкенда: выполните npm install в корне репозитория и перезапустите.');
  process.exit(1);
}
const nextBin = [
  join(root, 'node_modules', 'next', 'dist', 'bin', 'next'),
  join(root, 'frontend', 'node_modules', 'next', 'dist', 'bin', 'next'),
].find((p) => existsSync(p));
if (!nextBin) {
  console.log('Нет зависимостей фронтенда: выполните npm install в корне репозитория и перезапустите.');
  process.exit(1);
}

// 1. Модуль проверки макетов. Его база задаётся отдельно (LAYOUT_DATABASE_URL): сайт может
//    работать без PostgreSQL, а модуль — на своей базе; без адреса — файловое хранилище
//    в layout-service/data/ (только для локальной демонстрации). Значения из окружения
//    проверяем до передачи потомкам: адрес базы — postgres://, пути — абсолютные без обхода.
const SAFE_ABS_PATH = /^\/[A-Za-z0-9._\-/]+$/;
const absPathEnv = (name: string, fallback: string): string => {
  const value = process.env[name];
  if (value === undefined || value === '') return fallback;
  if (!SAFE_ABS_PATH.test(value) || value.includes('..')) {
    throw new Error(`${name}: нужен абсолютный путь без обхода каталогов, получилось — ${value}`);
  }
  return value;
};
const layoutDatabaseUrl = (() => {
  const value = process.env.LAYOUT_DATABASE_URL || '';
  if (!value) return '';
  const parsed = new URL(value);
  if (parsed.protocol !== 'postgresql:' && parsed.protocol !== 'postgres:') {
    throw new Error('LAYOUT_DATABASE_URL: только postgres(postgresql)://, получилось — ' + parsed.protocol);
  }
  return value;
})();
const siteKey = process.env.LAYOUT_SERVICE_KEY || '';
const moduleEnv: NodeJS.ProcessEnv = {
  PORT: String(LAYOUT_PORT),
  HOST: '127.0.0.1',
  DATABASE_URL: layoutDatabaseUrl,
  LAYOUT_SERVICE_KEY: siteKey,
  LAYOUT_ADMIN_KEY: process.env.LAYOUT_ADMIN_KEY || '',
  GIFTS_ROOT: root,
  LAYOUT_DATA_FILE: absPathEnv('LAYOUT_DATA_FILE', join(root, 'layout-service', 'data', 'store.json')),
  LAYOUT_OBJECTS_DIR: absPathEnv('LAYOUT_OBJECTS_DIR', join(root, 'layout-service', 'data', 'objects')),
};
start('модуль макетов', ['src/server.ts'], join(root, 'layout-service'), moduleEnv);
const moduleUrl = `http://127.0.0.1:${LAYOUT_PORT}`;
if (!(await waitFor(moduleUrl + '/v1/health', 'модуль макетов', 20000, siteKey ? { Authorization: 'Bearer ' + siteKey } : {}))) {
  stopAll();
  process.exit(1);
}

// 2. Бэкенд сайта: подключён к модулю, каталог товаров — из JSON-фолбэка движка без БД.
start('бэкенд', ['src/server.js'], join(root, 'backend'), {
  PORT: String(BACKEND_PORT),
  LAYOUT_SERVICE_URL: moduleUrl,
  LAYOUT_SERVICE_KEY: siteKey,
  GIFTS_ROOT: root,
});
await waitFor(`http://127.0.0.1:${BACKEND_PORT}/api/layout/health`, 'бэкенд', 20000);

// 3. Фронтенд: ходит только на бэкенд (цены, сценарий макетов) и калькулятор нанесения.
// Адрес бэкенда браузер берёт с имени хоста страницы (follow-host): страница и бэкенд — один
// сайт при любом способе входа (localhost, адрес в сети, телефон), иначе cookie публичной
// страницы КП не дойдёт. Явный NEXT_PUBLIC_API_URL в окружении имеет приоритет.
start('фронтенд', [nextBin, 'dev', '-p', String(FRONTEND_PORT)], join(root, 'frontend'), {
  NEXT_PUBLIC_API_URL: process.env.NEXT_PUBLIC_API_URL || 'follow-host',
  NEXT_PUBLIC_API_PORT: String(BACKEND_PORT),
});

console.log(`
Прототип запущен.
  Витрина и корзина        http://localhost:${FRONTEND_PORT}
  Личный кабинет           http://localhost:${FRONTEND_PORT}/account
  Мои КП                   http://localhost:${FRONTEND_PORT}/proposals
  Модуль проверки макетов  ${moduleUrl}   (админка пресетов — /, API — /v1)
  Бэкенд сайта             http://localhost:${BACKEND_PORT}
  Статическое зеркало КП   dist/proposal.html   (открыть через любой http-сервер)
  С телефона в той же сети http://${PUBLIC_HOST}:${FRONTEND_PORT}
Хранилище модуля: ${moduleEnv.DATABASE_URL ? 'PostgreSQL' : 'файл (layout-service/data/, только для демонстрации)'}
Ctrl+C — остановить всё.`);
