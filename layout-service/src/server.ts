// Точка входа внешнего модуля проверки макетов: конфигурация из окружения, выбор
// хранилища (PostgreSQL, если задан DATABASE_URL, иначе файл), авторизация по ключам
// и HTTP-маршруты. Модуль не знает о сайте: сайт обращается к нему по HTTP
// (контракт — docs/layout-module.md), админка пресетов — его собственная страница.
//
// Роли ключей (Authorization: Bearer <ключ>):
//   LAYOUT_SERVICE_KEY — сайт: проверка макетов и сценарий корзины;
//   LAYOUT_ADMIN_KEY   — админка пресетов и условий доработки (плюс всё, что сайту).
// Если не задан ни один ключ — локальный режим: модуль слушает только localhost
// и отвечает без авторизации. С ключами — на всех интерфейсах (или на HOST).

import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRouter, HttpError, readJsonBody, type Handler, type HandlerResult } from './http.ts';
import { MAX_PDF_BYTES, ServiceError, createLayoutService, type LayoutService } from './service.ts';
import { createFileStore, type Store } from './store.ts';
import { PRESET_ID_RE } from '../../layout/src/preset.ts';

const serviceRoot = fileURLToPath(new URL('..', import.meta.url)); // layout-service/
const BEARER = /^Bearer\s+(.+)$/i;

export interface AuthConfig {
  siteKey: string | null;
  adminKey: string | null;
}

export interface ModuleServerOptions {
  service: LayoutService;
  auth: AuthConfig;
  corsOrigins: string[];
  adminHtml: string | null; // путь к собранной странице админки (null — не отдавать)
  bodyLimit?: number;
}

type Json = Record<string, unknown>;
type Headers = Record<string, string>;

const errorBody = (code: string, message: string, details?: unknown): Json => ({
  error: details === undefined ? { code, message } : { code, message, details },
});

const bearer = (req: IncomingMessage): string | null => {
  const header = req.headers.authorization;
  if (typeof header !== 'string') return null;
  const m = header.trim().match(BEARER);
  return m ? m[1].trim() : null;
};

const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);
const bodyOf = (ctx: { body: unknown }): Json => (ctx.body ?? {}) as Json;

// Код пресета в пути — только из разрешённых символов (как при создании): дальше он идёт
// в запросы хранилища параметром, но и на входе маршрута отсекаем чужое.
const presetIdOf = (raw: string): string => {
  if (!PRESET_ID_RE.test(raw)) {
    throw new ServiceError(400, 'bad-preset-id', 'Код пресета: 1–64 символа, латиница, цифры, «-», «_», «.»');
  }
  return raw;
};

export function createModuleServer(options: ModuleServerOptions): Server {
  const { service, auth, corsOrigins } = options;
  // макет 25 МБ в base64 ≈ 34 МБ JSON — плюс запас на поля запроса
  const bodyLimit = options.bodyLimit ?? Math.ceil((MAX_PDF_BYTES * 4) / 3) + 1024 * 1024;
  const openMode = !auth.siteKey && !auth.adminKey;
  const router = createRouter();

  const send = (res: ServerResponse, status: number, body: unknown, headers: Headers = {}, raw?: Uint8Array): void => {
    if (raw) {
      res.writeHead(status, { 'Content-Type': 'application/pdf', 'Content-Length': raw.byteLength, ...headers });
      res.end(raw);
      return;
    }
    const json = JSON.stringify(body);
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
    res.end(json);
  };

  const cors = (req: IncomingMessage): Headers => {
    const origin = req.headers.origin;
    if (!origin || (!corsOrigins.includes(origin) && !corsOrigins.includes('*'))) return {};
    return {
      'Access-Control-Allow-Origin': origin,
      'Access-Control-Allow-Headers': 'Authorization, Content-Type, X-Layout-Author',
      'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
      Vary: 'Origin',
    };
  };

  // Ключ роли: у сайта — сервисный ключ, у админки — административный (он же открывает сайту).
  const deny = (req: IncomingMessage, role: 'site' | 'admin'): HandlerResult | null => {
    if (openMode) return null;
    const key = bearer(req);
    if (!key) return { status: 401, body: errorBody('unauthorized', 'Нужен ключ доступа: Authorization: Bearer <ключ>') };
    const expected = role === 'admin' ? [auth.adminKey] : [auth.siteKey, auth.adminKey];
    if (!expected.includes(key)) {
      return {
        status: 403,
        body: errorBody('forbidden', role === 'admin' ? 'Ключ не даёт доступа к администрации пресетов' : 'Ключ не даёт доступа к модулю'),
      };
    }
    return null;
  };

  const safe = (handler: Handler): Handler => async (ctx) => {
    try {
      return await handler(ctx);
    } catch (e) {
      if (e instanceof ServiceError) return { status: e.status, body: errorBody(e.code, e.message, e.details) };
      if (e instanceof HttpError) return { status: e.status, body: errorBody(e.code, e.message) };
      console.error('Модуль макетов: внутренняя ошибка', e);
      return { status: 500, body: errorBody('internal', 'Внутренняя ошибка модуля') };
    }
  };
  const route = (role: 'site' | 'admin', method: 'get' | 'post' | 'put' | 'delete', path: string, handler: Handler): void => {
    router[method](path, safe((ctx) => deny(ctx.req, role) ?? handler(ctx)));
  };

  // Конверт администратора: { preset, comment?, author? } — автор из поля или заголовка.
  const envelope = (ctx: { req: IncomingMessage; body: unknown }): { preset: unknown; meta: { author?: string | null; comment?: string | null } } => {
    const b = bodyOf(ctx);
    const author = str(b.author) ?? str(ctx.req.headers['x-layout-author']);
    return { preset: b.preset, meta: { author, comment: str(b.comment) } };
  };

  const serveAdmin = (res: ServerResponse, headers: Headers): void => {
    if (options.adminHtml && existsSync(options.adminHtml)) {
      const html = readFileSync(options.adminHtml);
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache', 'Content-Length': html.length, ...headers });
      res.end(html);
      return;
    }
    send(res, 404, errorBody('admin-ui-not-built', 'Страница админки не собрана: выполните npm run build в корне репозитория'), headers);
  };

  // ---- служебное ----
  router.get('/healthz', async () => ({ body: await service.health() }));
  route('site', 'get', '/v1/health', async () => ({ body: await service.health() }));

  // ---- каталог (сайт: корзина, кабинет, админка) ----
  route('site', 'get', '/v1/parameters', async () => ({ body: { parameters: service.parameters() } }));
  route('site', 'get', '/v1/presets', async (ctx) => {
    const catalog = await service.catalog(); // только активные — что можно выбрать для новой строки
    return { body: { presets: catalog.presets, source: catalog.source } };
  });
  route('site', 'get', '/v1/presets/:id', async (ctx) => {
    try {
      return { body: await service.getPreset(ctx.params.id) };
    } catch (e) {
      if (e instanceof ServiceError && e.status === 404) {
        return { status: 404, body: errorBody('preset-not-found', `Пресет ${ctx.params.id} не найден`) };
      }
      throw e;
    }
  });
  route('site', 'get', '/v1/revision-terms', async () => ({ body: await service.getRevisionTerms() }));

  // ---- макеты (сайт) ----
  route('site', 'post', '/v1/layouts', async (ctx) => {
    const b = bodyOf(ctx);
    const saved = await service.upload(b, { uploadedBy: str(b.customerId) });
    return { status: saved.dedup ? 200 : 201, body: saved };
  });
  route('site', 'post', '/v1/layouts/:id/check', async (ctx) => {
    const { presetId } = bodyOf(ctx);
    if (typeof presetId !== 'string' || !presetId) throw new ServiceError(422, 'validation', 'Укажите presetId — пресет техтребований');
    const checked = await service.checkLayoutView(ctx.params.id, presetId);
    return { body: checked };
  });
  route('site', 'post', '/v1/checks', async (ctx) => {
    const b = bodyOf(ctx);
    return { body: await service.uploadAndCheck(b, { uploadedBy: str(b.customerId) }) };
  });
  // Сам файл макета — дизайнерам поставщика и в карточку заказа: содержимое неизменяемого объекта.
  route('site', 'get', '/v1/layouts/:id/file', async (ctx) => {
    const file = await service.readLayout(ctx.params.id);
    return {
      raw: file.bytes,
      headers: { 'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(file.fileName)}` },
    };
  });

  // ---- сценарий корзины (сайт) ----
  route('site', 'post', '/v1/scenarios', async (ctx) => ({ status: 201, body: await service.openScenario(ctx.body) }));
  route('site', 'get', '/v1/scenarios/:id', async (ctx) => ({ body: await service.getScenario(ctx.params.id) }));
  route('site', 'put', '/v1/scenarios/:id/lines', async (ctx) => ({ body: await service.syncScenario(ctx.params.id, bodyOf(ctx).lines) }));
  route('site', 'put', '/v1/scenarios/:id/lines/:lineId/layout', async (ctx) => ({
    body: await service.attachLayout(ctx.params.id, ctx.params.lineId, ctx.body),
  }));
  route('site', 'delete', '/v1/scenarios/:id/lines/:lineId/layout', async (ctx) => ({
    body: await service.removeLayout(ctx.params.id, ctx.params.lineId),
  }));
  route('site', 'post', '/v1/scenarios/:id/lines/:lineId/recheck', async (ctx) => ({
    body: await service.recheckLine(ctx.params.id, ctx.params.lineId),
  }));
  route('site', 'post', '/v1/scenarios/:id/resolve', async (ctx) => ({ body: await service.resolve(ctx.params.id) }));
  route('site', 'post', '/v1/scenarios/:id/decisions', async (ctx) => ({ body: await service.decide(ctx.params.id, ctx.body) }));
  route('site', 'post', '/v1/scenarios/:id/complete', async (ctx) => ({ body: await service.complete(ctx.params.id, ctx.body) }));

  // ---- админка пресетов ----
  route('admin', 'get', '/v1/admin/presets', async (ctx) => {
    const status = ctx.query.get('status');
    const list = await service.listPresets(status === 'active' || status === 'archived' ? status : 'all');
    return { body: { presets: list, source: (await service.health()).store } };
  });
  route('admin', 'post', '/v1/admin/presets', async (ctx) => {
    const { preset, meta } = envelope(ctx);
    return { status: 201, body: await service.createPreset(preset, meta) };
  });
  route('admin', 'post', '/v1/admin/validate', async (ctx) => ({ body: service.validate(bodyOf(ctx).preset) }));
  route('admin', 'put', '/v1/admin/presets/:id', async (ctx) => {
    const { preset, meta } = envelope(ctx);
    return { body: await service.updatePreset(ctx.params.id, preset, meta) };
  });
  route('admin', 'post', '/v1/admin/presets/:id/status', async (ctx) => ({
    body: await service.setStatus(ctx.params.id, bodyOf(ctx).status),
  }));
  route('admin', 'delete', '/v1/admin/presets/:id', async (ctx) => ({ body: await service.deletePreset(presetIdOf(ctx.params.id)) }));
  route('admin', 'get', '/v1/admin/presets/:id/versions', async (ctx) => ({ body: { versions: await service.listVersions(ctx.params.id) } }));
  route('admin', 'get', '/v1/admin/presets/:id/versions/:version', async (ctx) => ({
    body: await service.getVersion(ctx.params.id, Number(ctx.params.version)),
  }));
  // Откат: прежняя версия переиздаётся как новая — история остаётся непрерывной.
  route('admin', 'post', '/v1/admin/presets/:id/versions/:version/restore', async (ctx) => {
    const version = Number(ctx.params.version);
    const old = await service.getVersion(ctx.params.id, version);
    const { meta } = envelope(ctx);
    return { body: await service.updatePreset(ctx.params.id, old.document, { ...meta, comment: meta.comment ?? `Возврат к версии ${version}` }) };
  });
  route('admin', 'put', '/v1/admin/revision-terms', async (ctx) => ({ body: await service.setRevisionTerms(ctx.body) }));

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const headers = cors(req);
    if (req.method === 'OPTIONS') {
      res.writeHead(204, headers);
      res.end();
      return;
    }
    try {
      if (url.pathname === '/' || url.pathname === '/admin' || url.pathname === '/index.html') return serveAdmin(res, headers);
      const found = router.match(req.method ?? 'GET', url.pathname);
      if (found.kind === 'none') {
        return send(res, 404, errorBody('route-not-found', `Нет маршрута ${req.method} ${url.pathname}`), headers);
      }
      if (found.kind === 'method-allowed') {
        return send(res, 405, errorBody('method-not-allowed', `Маршрут ${url.pathname} не принимает ${req.method}`), { ...headers, Allow: found.allow.join(', ') });
      }
      const reqBody = req.method === 'GET' || req.method === 'HEAD' ? undefined : await readJsonBody(req, bodyLimit);
      const result = await found.handler({ req, res, params: found.params, query: url.searchParams, body: reqBody });
      if (!result) {
        res.writeHead(204, headers);
        res.end();
        return;
      }
      send(res, result.status ?? 200, result.body, { ...headers, ...result.headers }, result.raw);
    } catch (e) {
      if (e instanceof HttpError) return send(res, e.status, errorBody(e.code, e.message), headers);
      console.error('Модуль макетов: ошибка обработки запроса', e);
      return send(res, 500, errorBody('internal', 'Внутренняя ошибка модуля'), headers);
    }
  });
  // Разбор 25-мегабайтного макета не мгновенный — не рвём соединение раньше времени.
  server.requestTimeout = 300_000;
  server.headersTimeout = 60_000;
  return server;
}

// ---- запуск из командной строки ----

const isMainModule = (argv1: string | undefined): boolean => {
  if (!argv1) return false;
  try {
    return fileURLToPath(import.meta.url) === join(argv1);
  } catch {
    return false;
  }
};

export async function main(): Promise<Server> {
  const env = process.env;
  const databaseUrl = env.DATABASE_URL ?? '';
  // PostgreSQL-хранилище подгружаем только когда оно нужно: без БД модуль работает
  // на файле и не требует установленного драйвера.
  const store: Store = databaseUrl
    ? (await import('./store-pg.ts')).createPgStore(databaseUrl)
    : createFileStore(env.LAYOUT_DATA_FILE || join(serviceRoot, 'data', 'store.json'));

  const service = createLayoutService({
    store,
    objectsDir: env.LAYOUT_OBJECTS_DIR || join(serviceRoot, 'data', 'objects'),
    seedRoot: env.GIFTS_ROOT || join(serviceRoot, '..'),
  });

  const auth: AuthConfig = { siteKey: env.LAYOUT_SERVICE_KEY || null, adminKey: env.LAYOUT_ADMIN_KEY || null };
  const hasKeys = Boolean(auth.siteKey || auth.adminKey);
  const host = env.HOST || (hasKeys ? '0.0.0.0' : '127.0.0.1');
  const port = Number(env.PORT) || 3002;

  const started = await service.init();
  if (started.store === 'file') {
    console.log('ВНИМАНИЕ: DATABASE_URL не задан — хранилище файловое (только для локального запуска и тестов).');
  }
  const server = createModuleServer({
    service,
    auth,
    corsOrigins: (env.LAYOUT_CORS_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean),
    adminHtml: env.LAYOUT_ADMIN_HTML || join(serviceRoot, '..', 'dist', 'layout-admin.html'),
  });
  await new Promise<void>((resolve) => server.listen(port, host, resolve));
  console.log(`Модуль проверки макетов: http://${host}:${port} (админка — /)`);
  console.log(`Хранилище: ${started.store}; предустановлено пресетов при старте: ${started.seeded}`);
  console.log(hasKeys ? 'Доступ: по ключам (LAYOUT_SERVICE_KEY — сайт, LAYOUT_ADMIN_KEY — админка)' : 'Доступ: без ключей, только localhost (локальный режим)');
  return server;
}

if (isMainModule(process.argv[1])) {
  main().catch((e) => {
    console.error('Модуль проверки макетов не запустился:', e.message);
    process.exit(1);
  });
}
