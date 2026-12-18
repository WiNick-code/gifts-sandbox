// Интеграция конструктора КП: настоящие HTTP-роуты бэкенда в одном процессе (порт выдаёт
// система), ядро — то же, что в статической странице. Проверяем контракт, по которому живут
// кабинет и публичная страница: создать → правки → фиксация → публикация → гейт → события →
// кнопка → аналитика → копия; и границы доверия: чужой покупатель, правка итога, лимит
// попыток, cookie и CORS публичной страницы. Без зависимостей бэкенда тесты пропускаются.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';
import { bytesConcat, crc32 } from '../../proposal/src/index.ts';

const require = createRequire(import.meta.url);
const repoRoot = fileURLToPath(new URL('../../', import.meta.url));
process.chdir(repoRoot); // engine.js резолвит пути от корня репозитория

let makeEngine: any, makeProposalCore: any, makeProposalStore: any, makeProposalRoutes: any, makeProposalPdf: any;
let express: any = null;
let cors: any = null;
try {
  ({ makeEngine } = require('../../backend/src/engine.js'));
  ({ makeProposalCore } = require('../../backend/src/proposal-core.js'));
  ({ makeProposalStore } = require('../../backend/src/proposal-store.js'));
  ({ makeProposalRoutes } = require('../../backend/src/proposal-routes.js'));
  ({ makeProposalPdf } = require('../../backend/src/proposal-pdf.js'));
  express = require('express');
  cors = require('cors');
} catch {
  makeEngine = makeProposalCore = makeProposalStore = makeProposalRoutes = makeProposalPdf = express = cors = null;
}

const siteTest = (name: string, fn: () => Promise<void>): void => {
  test(name, { skip: express ? false : 'зависимости бэкенда не установлены (npm install в корне)' }, fn);
};

type Json = any;
interface Site {
  call: (method: string, path: string, body?: unknown, headers?: Record<string, string>) => Promise<{ status: number; json: Json; headers: Headers; bytes: Uint8Array }>;
  base: string;
  pdf: boolean;
  stop: () => Promise<void>;
}

const listen = (server: Server): Promise<string> =>
  new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as { port: number };
      resolve(`http://127.0.0.1:${port}`);
    });
  });
const close = (server: Server) => new Promise<void>((resolve) => server.close(() => resolve()));

// Сайт — как в server.js: свой cors с cookie для публичной страницы, лимит тела, роуты на /api.
async function startSite(): Promise<Site> {
  const dir = mkdtempSync(join(tmpdir(), 'gifts-kp-site-'));
  const engine = makeEngine(null);
  await engine.loadFromDb();
  const proposal = makeProposalCore(repoRoot);
  const store = makeProposalStore({ root: dir, core: proposal.core });
  const pdf = makeProposalPdf({ chromePath: null });
  const publicCors = cors({ origin: true, credentials: true });
  const generalCors = cors();
  const app = express();
  app.use((req: any, res: any, next: any) => (req.path.startsWith('/api/public') ? publicCors(req, res, next) : generalCors(req, res, next)));
  app.use(['/api/proposals', '/api/public'], express.json({ limit: '3mb' }));
  app.use(express.json());
  app.use('/api', makeProposalRoutes({ proposal, engine, store, pdf }));
  const server: Server = app.listen(0, '127.0.0.1');
  const base = await listen(server);
  const call = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const res = await fetch(base + path, {
      method,
      headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const bytes = new Uint8Array(await res.arrayBuffer());
    const json = res.headers.get('content-type')?.includes('json') ? JSON.parse(Buffer.from(bytes).toString('utf8')) : null;
    return { status: res.status, json, headers: res.headers, bytes };
  };
  return { call, base, pdf: pdf.available, dir, stop: () => close(server) } as Site;
}

// Настоящий PNG 16×16, собранный вручную: формат загрузки проверяется по байтам.
function pngDataUrl(): string {
  const chunk = (type: string, data: Uint8Array): Uint8Array => {
    const len = new Uint8Array(4);
    new DataView(len.buffer).setUint32(0, data.length);
    const body = bytesConcat([new TextEncoder().encode(type), data]);
    const crc = new Uint8Array(4);
    new DataView(crc.buffer).setUint32(0, crc32(body));
    return bytesConcat([len, body, crc]);
  };
  const ihdr = new Uint8Array(13);
  const view = new DataView(ihdr.buffer);
  view.setUint32(0, 16);
  view.setUint32(4, 16);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const raw = new Uint8Array(16 * (1 + 16 * 4));
  for (let y = 0; y < 16; y += 1) raw[y * 65] = 0;
  const file = bytesConcat([
    new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', new Uint8Array(deflateSync(raw))),
    chunk('IEND', new Uint8Array(0)),
  ]);
  return `data:image/png;base64,${Buffer.from(file).toString('base64')}`;
}

const INTERNAL_KEYS = ['internal', 'margin', 'candidates', 'baseUnitKop', 'markupPct', 'cost', 'listPriceKop', 'contractPriceKop', 'termsApplied', 'baseTotalKop'];
const keysOf = (value: unknown, acc = new Set<string>()): Set<string> => {
  if (Array.isArray(value)) value.forEach((v) => keysOf(v, acc));
  else if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) { acc.add(k); keysOf(v, acc); }
  return acc;
};
const LINES = [
  { sku: 'P-002', qty: 300, method: 'dtf', colors: 1 },
  { sku: 'P-001', qty: 150, imprint: { method: 'silk', colors: 1 } },
  { product_id: 31, qty: 200, method: 'none' },
];

siteTest('кабинет КП: сценарий от корзины до ссылки и аналитики', async () => {
  const site = await startSite();
  test.after(() => site.stop());
  const { call } = site;

  // создание из строк корзины: цены считаются на сервере
  const meta = await call('GET', '/api/proposals/meta');
  assert.equal(meta.status, 200);
  assert.equal(meta.json.templates.length, 3);
  assert.equal(meta.json.pdf, site.pdf);
  const created = await call('POST', '/api/proposals', { customerId: 'C-102', lines: LINES });
  assert.equal(created.status, 201, JSON.stringify(created.json));
  const id = created.json.id;
  let view = created.json.view;
  assert.equal(view.kind, 'draft');
  assert.equal(view.canEdit, true);
  assert.equal(view.prices.markupPct, 30, 'агентство — наценка 30 %');
  assert.equal(view.doc.positions, 3);
  assert.ok(view.doc.html.includes('data-kp-block'), 'блоки помечены для редактора');
  assert.ok(view.doc.html.includes('data:image/svg+xml;base64,'), 'иллюстрация из карточки товара — в документе');
  assert.ok(view.seller.brand === 'АО «Медиа Групп»', 'пометка «(вымышл.)» в документ не попадает');
  assert.equal((await call('POST', '/api/proposals', { customerId: 'C-102', lines: [] })).status, 400);
  assert.equal((await call('POST', '/api/proposals', { customerId: 'C-999', lines: LINES })).status, 400);

  // расчёт корзины до создания — экран «Корзина → КП»: та же сумма, что уходит в черновик
  const preview = await call('POST', '/api/proposals/preview', { customerId: 'C-102', lines: LINES });
  assert.equal(preview.status, 200, JSON.stringify(preview.json));
  assert.equal(preview.json.total, view.prices.total, 'расчёт и черновик — одна сумма');
  assert.equal(preview.json.totalLabel, view.prices.totalLabel);
  assert.deepEqual(preview.json.rows.map((r: Json) => r.imprintName !== null), [true, true, false]);
  // наценка в процентах — поле покупателя (есть и в списке КП); базовых цен и себестоимости в расчёте нет
  assert.deepEqual(
    [...keysOf(preview.json)].filter((k) => INTERNAL_KEYS.includes(k) && k !== 'markupPct'),
    [],
    'в расчёте нет внутренних цен',
  );

  // правки и настройки; ошибочные значения — 400
  const intro = { type: 'doc', content: [{ type: 'p', content: [{ type: 'text', text: 'Добрый день!' }] }] };
  const edited = await call('PUT', `/api/proposals/${id}/overrides`, { customerId: 'C-102', patch: { 'doc.intro': intro, 'item.l1.name': 'Термокружка с логотипом' } });
  assert.equal(edited.status, 200, JSON.stringify(edited.json));
  assert.ok(edited.json.view.doc.html.includes('Добрый день!'));
  assert.equal((await call('PUT', `/api/proposals/${id}/overrides`, { customerId: 'C-102', patch: { 'doc.intro': { type: 'image', src: 'x' } } })).status, 400);
  const settings = await call('PUT', `/api/proposals/${id}/settings`, { customerId: 'C-102', patch: { templateId: 'catalog', markupPct: 10, recipientCompany: 'ООО «Поляр»' } });
  assert.equal(settings.status, 200);
  view = settings.json.view;
  assert.equal(view.doc.layout, 'catalog');
  assert.equal(view.prices.markupPct, 10);
  assert.ok(view.doc.html.includes('Термокружка с логотипом'), 'правка пережила смену шаблона');
  assert.equal((await call('PUT', `/api/proposals/${id}/settings`, { customerId: 'C-102', patch: { templateId: 'nope' } })).status, 400);

  // загрузка картинки: PNG по байтам принимается, SVG — нет
  const asset = await call('POST', `/api/proposals/${id}/assets`, { customerId: 'C-102', dataUrl: pngDataUrl(), sku: 'P-002', alt: 'Своя картинка' });
  assert.equal(asset.status, 201, JSON.stringify(asset.json));
  const ref = asset.json.image.ref as string;
  assert.ok(ref.startsWith('asset:'));
  assert.equal((await call('POST', `/api/proposals/${id}/assets`, { customerId: 'C-102', dataUrl: 'data:image/svg+xml;base64,PHN2Zy8+' })).status, 400);
  const picked = await call('PUT', `/api/proposals/${id}/overrides`, { customerId: 'C-102', patch: { 'item.l1.image': ref } });
  assert.equal(picked.status, 200);
  assert.ok(picked.json.view.doc.html.includes('data:image/png;base64,'), 'загрузка — в документе');

  // черновик не публикуют; итог не правят
  assert.equal((await call('POST', `/api/proposals/${id}/publish`, { customerId: 'C-102', mode: 'password', password: 'пароль' })).status, 409);
  const fin = await call('POST', `/api/proposals/${id}/finalize`, { customerId: 'C-102' });
  assert.equal(fin.status, 200);
  view = fin.json.view;
  assert.equal(view.kind, 'final');
  assert.match(view.number as string, /^КП-\d{4}\/1001$/);
  assert.equal((await call('PUT', `/api/proposals/${id}/overrides`, { customerId: 'C-102', patch: { 'doc.intro': null } })).status, 409);
  assert.equal((await call('PUT', `/api/proposals/${id}/settings`, { customerId: 'C-102', patch: { title: 'x' } })).status, 409);

  // публикация за паролем: в состоянии — хеш, не пароль
  assert.equal((await call('POST', `/api/proposals/${id}/publish`, { customerId: 'C-102', mode: 'password', password: '12' })).status, 400);
  const pub = await call('POST', `/api/proposals/${id}/publish`, { customerId: 'C-102', mode: 'password', password: 'секрет', expiresDays: 7 });
  assert.equal(pub.status, 200);
  const token = pub.json.view.publication.token as string;
  assert.match(token, /^[0-9a-f]{32}$/);
  const saved = readFileSync(join((site as unknown as { dir: string }).dir, 'backend', 'proposals.json'), 'utf8');
  assert.ok(saved.includes('scrypt$'), 'пароль хранится хешем scrypt');
  assert.equal(saved.includes('секрет'), false, 'открытого пароля в хранилище нет');

  // чужой покупатель
  assert.equal((await call('GET', `/api/proposals/${id}?customerId=C-101`)).status, 403);
  assert.equal((await call('GET', `/api/proposals/${id}/history?customerId=C-101`)).status, 403);
  assert.equal((await call('GET', `/api/proposals/${id}/analytics?customerId=C-101`)).status, 403);
  assert.equal((await call('POST', `/api/proposals/${id}/copy`, { customerId: 'C-101' })).status, 403);
  assert.equal((await call('GET', '/api/proposals?customerId=C-101')).json.items.length, 0);
  assert.equal((await call('GET', '/api/proposals/p999?customerId=C-102')).status, 404);

  // список и история
  const list = await call('GET', '/api/proposals?customerId=C-102');
  assert.equal(list.json.items[0].status, 'published');
  assert.equal(list.json.items[0].statusLabel, 'Опубликовано');
  assert.equal(list.json.countLabel, '1 предложение');
  assert.equal(list.json.items[0].totalLabel, view.prices.totalLabel);
  const history = await call('GET', `/api/proposals/${id}/history?customerId=C-102`);
  assert.deepEqual(history.json.map((h: { kind: string; changes: unknown[] }) => [h.kind, h.changes.length]), [['draft', 0], ['final', 0]]);

  // ---- публичная часть ----
  const cover = await call('GET', `/api/public/${token}`);
  assert.equal(cover.status, 200);
  assert.equal(cover.json.status, 'active');
  assert.equal(cover.json.accessMode, 'password');
  assert.deepEqual([...keysOf(cover.json)].filter((k) => INTERNAL_KEYS.includes(k)), [], 'в обложке нет внутренних полей');
  assert.equal(JSON.stringify(cover.json).includes('702 000') || JSON.stringify(cover.json).includes('702\u00a0000'), false, 'в обложке нет цен');
  assert.equal((await call('GET', '/api/public/' + '0'.repeat(32))).status, 200);
  assert.equal((await call('GET', '/api/public/' + '0'.repeat(32))).json.status, 'missing');

  // гейт: 401 с остатком попыток, 429 после пяти, cookie — только HttpOnly
  const wrong = await call('POST', `/api/public/${token}/unlock`, { password: 'не то' });
  assert.equal(wrong.status, 401);
  assert.equal(wrong.json.attemptsLeft, 4);
  assert.equal((await call('POST', `/api/public/${token}/unlock`, { password: 'x' })).status, 401);
  assert.equal((await call('POST', `/api/public/${token}/unlock`, { password: 'y' })).status, 401);
  assert.equal((await call('POST', `/api/public/${token}/unlock`, { password: 'z' })).status, 401);
  assert.equal((await call('POST', `/api/public/${token}/unlock`, { password: 'w' })).status, 401);
  const locked = await call('POST', `/api/public/${token}/unlock`, { password: 'секрет' });
  assert.equal(locked.status, 429, 'верный пароль после пяти неверных не входит');
  assert.ok(locked.json.retryAfterSec > 0);
  assert.equal((await call('GET', `/api/public/${token}/view`)).status, 403, 'без открытого доступа документа нет');

  // повторная публикация (теперь по email) закрывает прежнюю ссылку: у новой счётчик попыток чистый
  const pub2 = await call('POST', `/api/proposals/${id}/publish`, { customerId: 'C-102', mode: 'email', emails: 'Zakup@Polar.example, dir@polar.example' });
  assert.equal(pub2.status, 200);
  assert.equal((await call('GET', `/api/public/${token}`)).json.status, 'revoked', 'повторная публикация закрывает прежнюю ссылку');
  assert.equal((await call('POST', `/api/public/${token}/unlock`, { password: 'секрет' })).status, 410);
  const token2 = pub2.json.view.publication.token;
  assert.equal((await call('POST', `/api/public/${token2}/unlock`, { email: 'zakup@polar.example' })).status, 400, 'без согласия не входит');
  const ok = await call('POST', `/api/public/${token2}/unlock`, { email: 'Zakup@Polar.example', consent: true });
  assert.equal(ok.status, 200);
  assert.equal(ok.json.viewer, 'zakup@polar.example');
  assert.equal(JSON.stringify(ok.json).includes(ok.headers.get('set-cookie')?.split('=')[1]?.split(';')[0] ?? '@@'), false, 'идентификатор сессии наружу не отдаётся');
  const setCookie = ok.headers.get('set-cookie') ?? '';
  assert.match(setCookie, /HttpOnly/i);
  assert.match(setCookie, /Path=\/api\/public\/[0-9a-f]{32}/);
  assert.match(setCookie, /SameSite=Lax/i);
  const cookie = setCookie.split(';')[0];

  // CORS: публичная страница — с cookie и явным origin, кабинет — общий
  const origin = { Origin: 'http://localhost:3000' };
  const pubView = await call('GET', `/api/public/${token2}/view`, undefined, { ...origin, Cookie: cookie });
  assert.equal(pubView.status, 200);
  assert.equal(pubView.headers.get('access-control-allow-origin'), 'http://localhost:3000');
  assert.equal(pubView.headers.get('access-control-allow-credentials'), 'true');
  assert.equal(pubView.json.html.includes('data-kp-block'), false);
  assert.equal(pubView.json.html.includes('data-kp-item'), true);
  assert.deepEqual([...keysOf(pubView.json)].filter((k) => INTERNAL_KEYS.includes(k)), [], 'в публичном документе нет внутренних полей');
  assert.ok(pubView.json.css.includes('.kp-table'), 'стили документа — с документом');
  const preflight = await fetch(site.base + `/api/public/${token2}/events`, { method: 'OPTIONS', headers: { ...origin, 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'content-type' } });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('access-control-allow-credentials'), 'true');
  const cabinet = await call('GET', '/api/proposals?customerId=C-102', undefined, origin);
  assert.equal(cabinet.headers.get('access-control-allow-origin'), '*');

  // события и кнопка: время считает ядро, зритель — из сессии доступа
  const ev = (events: unknown[]) => call('POST', `/api/public/${token2}/events`, { sessionId: 'sess-0001', events }, { Cookie: cookie });
  assert.equal((await ev([{ t: 'start' }, { t: 'hb', item: 1 }, { t: 'download', format: 'pdf' }])).status, 204);
  assert.equal((await ev([{ t: 'cta', action: 'approve', name: 'Иван', email: 'ivan@polar.example' }])).status, 400, 'без согласия кнопка не проходит');
  assert.equal((await ev([{ t: 'cta', action: 'approve', name: 'Иван', email: 'ivan@polar.example', consent: true }])).status, 204);
  assert.equal((await ev([{ t: 'cta', action: 'order', name: 'Иван', email: 'ivan@polar.example', consent: true }])).status, 204, 'вторая кнопка за сеанс молча игнорируется');
  const an = await call('GET', `/api/proposals/${id}/analytics?customerId=C-102`);
  assert.equal(an.json.views, 1);
  assert.equal(an.json.cta.length, 1);
  assert.equal(an.json.cta[0].email, 'ivan@polar.example');
  assert.equal(an.json.uniqueViewers, 1, 'зритель известен: вход по email');
  assert.equal((await call('GET', '/api/proposals?customerId=C-102')).json.items[0].status, 'approved');
  const notices = await call('GET', '/api/proposals/notices?customerId=C-102');
  assert.equal(notices.json.notices.length, 1);
  assert.equal(notices.json.notices[0].actionLabel, 'Согласовано');
  assert.ok(notices.json.notices[0].atLabel.length > 0, 'дата уведомления — подписью');
  assert.equal((await call('POST', '/api/proposals/notices/read', { customerId: 'C-102', ids: 'all' })).json.notices[0].read, true);

  // файлы: Excel и Word собирает ядро, PDF — 503 без Chromium (или настоящий PDF, если он есть)
  for (const format of ['xlsx', 'docx']) {
    const file = await call('GET', `/api/proposals/${id}/download/${format}?customerId=C-102`);
    assert.equal(file.status, 200, format);
    assert.equal(file.bytes[0], 0x50);
    assert.equal(file.bytes[1], 0x4b, format + ' — ZIP');
    assert.match(file.headers.get('content-disposition') ?? '', /attachment; filename=/);
    assert.match(file.headers.get('access-control-expose-headers') ?? '', /Content-Disposition/, 'имя файла видно браузеру с другого origin');
  }
  // страница печати — тот же документ HTML-ом: её открывает браузер, когда PDF на сервере не настроен
  const print = await call('GET', `/api/proposals/${id}/print?customerId=C-102`);
  assert.equal(print.status, 200);
  assert.ok(print.bytes && Buffer.from(print.bytes).toString('utf8').startsWith('<!DOCTYPE html>'));
  assert.equal((await call('GET', `/api/proposals/${id}/print?customerId=C-101`)).status, 403);
  const publicFile = await call('GET', `/api/public/${token2}/download/docx`, undefined, { Cookie: cookie });
  assert.equal(publicFile.status, 200);
  assert.ok(Buffer.from(publicFile.bytes).includes(Buffer.from('word/media/')), 'в Word уходят растровые иллюстрации');
  assert.equal((await call('GET', `/api/public/${token2}/download/pdf`)).status, 403, 'без доступа файла нет');
  assert.equal((await call('GET', `/api/public/${token2}/print`)).status, 403, 'без доступа и страницы печати нет');
  const publicPrint = await call('GET', `/api/public/${token2}/print`, undefined, { Cookie: cookie });
  assert.equal(publicPrint.status, 200);
  assert.ok(Buffer.from(publicPrint.bytes).toString('utf8').includes('<style>'), 'стили документа — внутри страницы');
  const pdfFile = await call('GET', `/api/proposals/${id}/download/pdf?customerId=C-102`, undefined, { Cookie: cookie });
  if (site.pdf) {
    assert.equal(pdfFile.status, 200);
    assert.equal(Buffer.from(pdfFile.bytes.subarray(0, 5)).toString('latin1'), '%PDF-');
  } else {
    assert.equal(pdfFile.status, 503, 'без Chromium PDF честно недоступен');
  }
  assert.equal((await call('GET', `/api/proposals/${id}/download/exe?customerId=C-102`)).status, 400);

  // копия итога — снова черновик с родителем; отзыв ссылки
  const copy = await call('POST', `/api/proposals/${id}/copy`, { customerId: 'C-102' });
  assert.equal(copy.status, 200);
  assert.equal(copy.json.view.kind, 'draft');
  assert.equal((await call('POST', `/api/proposals/${id}/copy`, { customerId: 'C-102' })).status, 409, 'текущая версия уже черновик');
  const hist2 = await call('GET', `/api/proposals/${id}/history?customerId=C-102`);
  assert.equal(hist2.json.length, 3);
  assert.equal(hist2.json[2].parentId, hist2.json[1].id);
  const pubId = pub2.json.view.publication.id;
  assert.equal((await call('POST', `/api/proposals/${id}/revoke`, { customerId: 'C-101', publicationId: pubId })).status, 403);
  const revoked = await call('POST', `/api/proposals/${id}/revoke`, { customerId: 'C-102', publicationId: pubId });
  assert.equal(revoked.status, 200);
  assert.equal(revoked.json.view.publication, null);
  assert.equal((await call('GET', `/api/public/${token2}`)).json.status, 'revoked');
  assert.equal((await call('POST', `/api/proposals/${id}/revoke`, { customerId: 'C-102', publicationId: pubId })).status, 409, 'ссылка уже отозвана — повторный отзыв не проходит');

  const storeFile = join((site as unknown as { dir: string }).dir, 'backend', 'proposals.json');
  assert.equal(existsSync(storeFile), true, 'хранилище кабинета — файл backend/proposals.json');
});
