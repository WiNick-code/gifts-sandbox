// Минимальный маршрутизатор поверх node:http: модулю нужны только JSON-запросы,
// параметры пути и ответы с кодом — без веб-фреймворка, чтобы внешняя зависимость
// оставалась одна (драйвер PostgreSQL).

import type { IncomingMessage, ServerResponse } from 'node:http';

export class HttpError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export interface RequestContext {
  req: IncomingMessage;
  res: ServerResponse;
  params: Record<string, string>; // :id из пути
  query: URLSearchParams;
  body: unknown; // разобранный JSON (у GET/DELETE — undefined)
}

export interface HandlerResult {
  status?: number; // по умолчанию 200
  body?: unknown; // JSON-тело (не задаётся вместе с raw)
  headers?: Record<string, string>;
  raw?: Uint8Array; // бинарное тело вместо JSON (файл макета)
}

export type Handler = (ctx: RequestContext) => Promise<HandlerResult | void> | HandlerResult | void;

interface Route {
  method: string;
  parts: string[];
  handler: Handler;
}

type Match =
  | { kind: 'found'; handler: Handler; params: Record<string, string> }
  | { kind: 'method-allowed'; allow: string[] }
  | { kind: 'none' };

// Тело читается целиком с лимитом: макеты приходят base64 внутри JSON (до 25 МБ → ~34 МБ).
// При превышении остаток не накапливается, но дочитывается — только тогда клиент получает
// корректный 413, а не обрыв соединения на полпути.
export function readJsonBody(req: IncomingMessage, limitBytes: number): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let overflow = false;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > limitBytes) {
        if (!overflow) {
          overflow = true;
          chunks.length = 0; // освобождаем уже принятое
        }
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (overflow) return reject(new HttpError(413, 'too-large', 'Тело запроса превышает допустимый размер'));
      if (!chunks.length) return resolve(undefined);
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(new HttpError(400, 'bad-json', 'Тело запроса — не корректный JSON'));
      }
    });
    req.on('error', (e) => reject(new HttpError(400, 'bad-request', `Не удалось прочитать запрос: ${e.message}`)));
  });
}

export function createRouter() {
  const routes: Route[] = [];

  const add = (method: string, path: string, handler: Handler): void => {
    routes.push({ method, parts: path.split('/').filter(Boolean), handler });
  };

  const match = (method: string, pathname: string): Match => {
    const parts = pathname.split('/').filter(Boolean);
    let allowed: string[] = [];
    for (const route of routes) {
      if (route.parts.length !== parts.length) continue;
      const params: Record<string, string> = {};
      let ok = true;
      route.parts.forEach((part, i) => {
        if (part.startsWith(':')) params[part.slice(1)] = decodeURIComponent(parts[i]);
        else if (part !== parts[i]) ok = false;
      });
      if (!ok) continue;
      if (route.method === method) return { kind: 'found', handler: route.handler, params };
      allowed = [...new Set([...allowed, route.method])];
    }
    return allowed.length ? { kind: 'method-allowed', allow: allowed } : { kind: 'none' };
  };

  return {
    get: (path: string, handler: Handler) => add('GET', path, handler),
    post: (path: string, handler: Handler) => add('POST', path, handler),
    put: (path: string, handler: Handler) => add('PUT', path, handler),
    patch: (path: string, handler: Handler) => add('PATCH', path, handler),
    delete: (path: string, handler: Handler) => add('DELETE', path, handler),
    match,
    routes,
  };
}

export type Router = ReturnType<typeof createRouter>;
