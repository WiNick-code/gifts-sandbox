// Интеграция сайта с внешним модулем проверки макетов: настоящие HTTP-серверы модуля
// и роутов бэкенда в одном процессе (порты выдаёт системой). Проверяем контракт, по
// которому сайт живёт с модулем: каталог пресетов, сценарий корзины, оба решения по
// несоответствиям, заказ с макетами и отчётами — и то, что сайт не доверяет фронту
// в вопросах макетов (разрешение спрашивает у модуля сам).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtempSync } from 'node:fs';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createModuleServer } from '../../layout-service/src/server.ts';
import { createLayoutService } from '../../layout-service/src/service.ts';
import { createFileStore } from '../../layout-service/src/store.ts';
import { makeBadPdf, makeGoodPdf } from '../../layout/test/make-pdf.ts';

const require = createRequire(import.meta.url);
const repoRoot = fileURLToPath(new URL('../../', import.meta.url));
process.chdir(repoRoot); // engine.js резолвит пути от корня репозитория

// CommonJS-модули бэкенда без деклараций типов; express — зависимость бэкенда
// (backend/package.json, с workspaces ставится в корневой node_modules), её требует
// и layout-routes.js. В CI зависимости бэкенда не ставятся — там эти тесты
// пропускаются, как PostgreSQL-контракт без базы: прогонять там, где зависимости есть.
let makeEngine: any, makeLayoutClient: any, makeLayoutLibrary: any, makeOrderStore: any, makeLayoutRoutes: any;
let express: any = null;
try {
  ({ makeEngine } = require('../../backend/src/engine.js'));
  ({ makeLayoutClient } = require('../../backend/src/layout-client.js'));
  ({ makeLayoutLibrary } = require('../../backend/src/library.js'));
  ({ makeOrderStore } = require('../../backend/src/orders.js'));
  ({ makeLayoutRoutes } = require('../../backend/src/layout-routes.js'));
  express = require('express');
} catch {
  makeEngine = makeLayoutClient = makeLayoutLibrary = makeOrderStore = makeLayoutRoutes = express = null;
}

// Обёртка: без зависимостей бэкенда тесты сайта помечаются пропущенными с пояснением.
const siteTest = (name: string, fn: () => Promise<void>): void => {
  test(name, { skip: express ? false : 'зависимости бэкенда не установлены (npm install в корне)' }, fn);
};

type Json = any;
interface Site {
  call: (method: string, path: string, body?: unknown) => Promise<{ status: number; json: Json }>;
  base: string;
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

// Сайт — как в server.js: роуты вокруг модуля на /api, данные во временном каталоге.
async function startSite(layoutUrl: string | null): Promise<Site> {
  const dir = mkdtempSync(join(tmpdir(), 'gifts-site-'));
  const engine = makeEngine(null);
  await engine.loadFromDb();
  const app = express();
  app.use(express.json({ limit: '40mb' }));
  app.use(
    '/api',
    makeLayoutRoutes({
      layout: makeLayoutClient({ baseUrl: layoutUrl, key: null }),
      library: makeLayoutLibrary({ root: dir }),
      orderStore: makeOrderStore({ root: dir }),
      engine,
    }),
  );
  const server: Server = app.listen(0, '127.0.0.1');
  const base = await listen(server);
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(base + path, {
      method,
      headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const json = res.headers.get('content-type')?.includes('json') ? await res.json() : null;
    return { status: res.status, json };
  };
  return { call, base, stop: () => close(server) };
}

// ---- модуль: один на все тесты (файловое хранилище во временном каталоге) ----
const moduleDir = mkdtempSync(join(tmpdir(), 'gifts-layout-module-'));
const moduleService = createLayoutService({
  store: createFileStore(join(moduleDir, 'store.json')),
  objectsDir: join(moduleDir, 'objects'),
  seedRoot: repoRoot,
});
await moduleService.init();
const moduleServer = createModuleServer({
  service: moduleService,
  auth: { siteKey: null, adminKey: null },
  corsOrigins: [],
  adminHtml: null,
});
const moduleBase = await listen(moduleServer);
test.after(() => close(moduleServer));

const bad = makeBadPdf();
const good = makeGoodPdf();
const b64 = (buf: Buffer) => buf.toString('base64');
const SILK = 'Шелкография, 1 цвет'; // пресет SH: хороший макет проходит, плохой — нет

async function siteWithModule(): Promise<Site> {
  const site = await startSite(moduleBase);
  test.after(() => site.stop());
  return site;
}

// Открыть сценарий одной строки (пресет SH) и прикрепить к ней макет.
async function scenarioWithLayout(site: Site, cartId: string, customerId: string, pdf: Buffer, fileName: string) {
  const opened = await site.call('POST', '/api/layout/scenarios', { cartId, customerId, lines: [{ lineId: 'L1', presetId: 'SH' }] });
  // сайт отвечает 200 и для нового сценария, и для уже открытого этой корзиной
  assert.equal(opened.status, 200);
  const { id } = opened.json.scenario;
  const attached = await site.call('PUT', `/api/layout/scenarios/${id}/lines/L1/layout`, { pdfBase64: b64(pdf), fileName });
  assert.equal(attached.status, 200);
  return { id, attached: attached.json };
}

siteTest('без модуля: корзина без макетов оформляется, макеты недоступны — и сайт об этом говорит', async () => {
  const site = await startSite(null);
  try {
    const health = await site.call('GET', '/api/layout/health');
    assert.deepEqual(health.json, { configured: false, ok: false, source: null });

    const presets = await site.call('GET', '/api/layout/presets');
    assert.equal(presets.status, 503);
    assert.equal(presets.json.code, 'module-not-configured');
    assert.equal((await site.call('POST', '/api/layout/scenarios', { cartId: 'c', lines: [] })).status, 503);

    const order = await site.call('POST', '/api/order/launch', { customerId: 'C-101', lines: [{ sku: 'P-001', qty: 2 }] });
    assert.equal(order.status, 201);
    assert.equal(order.json.id, 'ORD-1001');
    assert.equal(order.json.needsLayoutRevision, false);
    assert.equal(order.json.lines[0].imprint, undefined, 'без сценария макетов в заказе нет');

    // сценарий без модуля оформить нельзя: сайт не умеет проверять макеты сам
    const blocked = await site.call('POST', '/api/order/launch', {
      customerId: 'C-101', scenarioId: 'any', lines: [{ sku: 'P-001', qty: 2, lineId: 'L1', presetId: 'SH' }],
    });
    assert.equal(blocked.status, 503);
  } finally {
    await site.stop();
  }
});

siteTest('сайт отдаёт каталог модуля: активные пресеты со сводкой требований', async () => {
  const site = await siteWithModule();
  const health = await site.call('GET', '/api/layout/health');
  assert.deepEqual(health.json, { configured: true, ok: true, source: 'file' });

  const catalog = await site.call('GET', '/api/layout/presets');
  assert.equal(catalog.status, 200);
  assert.ok(catalog.json.presets.length >= 30);
  const sh = catalog.json.presets.find((p: { id: string }) => p.id === 'SH');
  assert.equal(sh.preset.name, SILK);
  assert.equal(sh.preset.prototypeMethod, 'silk');
  assert.ok(Array.isArray(sh.summary) && sh.summary.some((s: string) => s.includes('0,3 мм')), 'сводка требований — сайту');
  assert.ok((await site.call('GET', '/api/layout/parameters')).json.parameters.some((p: { key: string }) => p.key === 'min-line'));
  assert.equal((await site.call('GET', '/api/layout/terms')).json.version, 1);
});

siteTest('сценарий «ошибки → сохранить корзину без макета → повторная проверка → заказ с макетом»', async () => {
  const site = await siteWithModule();
  const { id, attached } = await scenarioWithLayout(site, 'cart-1', 'C-101', bad, 'logo.pdf');
  assert.equal(attached.report.ok, false);
  assert.equal(attached.verdict.blocked, true);
  assert.equal(attached.scenario.lines[0].layout.state, 'attached');
  assert.equal(attached.scenario.iteration, 1);

  // Заказ не оформляется, пока клиент не решил, что делать с несоответствиями
  const launchLines = [{ sku: 'P-001', qty: 2, lineId: 'L1', presetId: 'SH' }];
  const blocked = await site.call('POST', '/api/order/launch', { customerId: 'C-101', cartId: 'cart-1', scenarioId: id, lines: launchLines });
  assert.equal(blocked.status, 200);
  assert.equal(blocked.json.status, 'layout_blocked');
  assert.equal(blocked.json.allowed, false);
  assert.equal(blocked.json.verdict.blocked, true);
  assert.deepEqual(blocked.json.verdict.options, ['save-without-layout', 'order-with-revision']);
  assert.equal(blocked.json.terms.version, 1);
  assert.equal(blocked.json.verdict.failing[0].fileName, 'logo.pdf');
  assert.equal((await site.call('GET', '/api/orders?customerId=C-101')).json.length, 0, 'заказа нет');

  // Решение 1: сохранить корзину без макета — макет снимается, отчёт остаётся, корзина запоминается
  const saved = await site.call('POST', `/api/layout/scenarios/${id}/decisions`, {
    decision: 'save-without-layout',
    customerId: 'C-101',
    cart: { lines: [{ product_id: 1, quantity: 2, presetId: 'SH' }] },
  });
  assert.equal(saved.status, 200);
  const line = saved.json.scenario.lines[0];
  assert.equal(line.layout.state, 'detached');
  assert.equal(line.layout.fileName, 'logo.pdf');
  assert.equal(line.layout.lastCheck.ok, false, 'клиент видит, что исправить');
  assert.ok(line.layout.lastCheck.issues.some((i: { severity: string }) => i.severity === 'error'));
  assert.equal(saved.json.verdict.blocked, false, 'снятые макеты оформление не блокируют');
  assert.equal(saved.json.scenario.iteration, 2, 'следующая проверка — новой попыткой');
  assert.equal(saved.json.scenario.decisions[0].kind, 'save-without-layout');
  assert.match(saved.json.savedCart.id, /^CRT-\d+$/);

  const savedCarts = await site.call('GET', '/api/carts/saved?customerId=C-101');
  assert.equal(savedCarts.json.length, 1);
  assert.equal(savedCarts.json[0].scenarioId, id);
  assert.equal(savedCarts.json[0].lines[0].product_id, 1, 'состав корзины сохранён — к ней можно вернуться');
  assert.equal((await site.call('GET', '/api/carts/saved/' + savedCarts.json[0].id + '?customerId=C-101')).json.scenarioId, id);
  // чужому клиенту сохранённая корзина не видна
  assert.equal((await site.call('GET', '/api/carts/saved/' + savedCarts.json[0].id + '?customerId=C-100')).status, 403);
  assert.equal((await site.call('GET', '/api/carts/saved/' + savedCarts.json[0].id)).status, 403);

  // Полный повтор сценария: исправленный макет загружается в ту же строку
  const fixed = await site.call('PUT', `/api/layout/scenarios/${id}/lines/L1/layout`, { pdfBase64: b64(good), fileName: 'logo-fixed.pdf' });
  assert.equal(fixed.status, 200);
  assert.equal(fixed.json.report.ok, true);
  assert.equal(fixed.json.scenario.lines[0].layout.state, 'attached');
  assert.equal(fixed.json.scenario.iteration, 2, 'попытка не сбрасывается');

  const order = await site.call('POST', '/api/order/launch', { customerId: 'C-101', cartId: 'cart-1', scenarioId: id, lines: launchLines });
  assert.equal(order.status, 201);
  assert.equal(order.json.id, 'ORD-1001');
  assert.equal(order.json.status, 'launched');
  assert.equal(order.json.needsLayoutRevision, false);
  assert.equal(order.json.revisionAgreement, null);
  assert.equal(order.json.layoutScenarioId, id);
  assert.equal(order.json.permitMode, 'clean');
  const imprint = order.json.lines[0].imprint;
  assert.equal(imprint.presetId, 'SH');
  assert.equal(imprint.presetName, SILK);
  assert.equal(imprint.fileName, 'logo-fixed.pdf');
  assert.equal(imprint.source, 'upload');
  assert.equal(imprint.needsRevision, false);
  assert.equal(imprint.report.ok, true);

  // Сценарий закрыт заказом; сохранённая корзина больше не нужна
  const done = await site.call('GET', `/api/layout/scenarios/${id}`);
  assert.equal(done.json.scenario.status, 'completed');
  assert.equal(done.json.scenario.orderId, 'ORD-1001');
  assert.equal((await site.call('GET', '/api/carts/saved?customerId=C-101')).json.length, 0);
  const orders = await site.call('GET', '/api/orders?customerId=C-101');
  assert.equal(orders.json.length, 1);
  assert.equal(orders.json[0].lines[0].imprint.layoutId, imprint.layoutId);

  const again = await site.call('POST', '/api/order/launch', { customerId: 'C-101', scenarioId: id, lines: launchLines });
  assert.equal(again.status, 409, 'завершённый сценарий — история заказа, оформить по нему снова нельзя');
  assert.equal(again.json.code, 'scenario-completed');
});

siteTest('сценарий «оформить заказ с доработкой макета»: только с согласием на действующие условия', async () => {
  const site = await siteWithModule();
  const { id } = await scenarioWithLayout(site, 'cart-2', 'C-101', bad, 'logo.pdf');

  const launch = (extra: Record<string, unknown> = {}) =>
    site.call('POST', '/api/order/launch', {
      customerId: 'C-101', cartId: 'cart-2', scenarioId: id,
      lines: [{ sku: 'P-001', qty: 2, lineId: 'L1', presetId: 'SH' }],
      layoutDecision: 'order-with-revision',
      ...extra,
    });

  // без согласия (версии прочитанных условий) модуль не выдаёт разрешение
  const noConsent = await launch();
  assert.equal(noConsent.status, 422);
  assert.match(noConsent.json.error, /согласие/);
  const staleConsent = await launch({ termsVersion: 99 });
  assert.equal(staleConsent.status, 409);
  assert.equal(staleConsent.json.code, 'terms-mismatch');
  assert.equal((await site.call('GET', '/api/orders?customerId=C-101')).json.length, 0);

  const order = await launch({ termsVersion: 1 });
  assert.equal(order.status, 201);
  assert.equal(order.json.needsLayoutRevision, true);
  assert.equal(order.json.permitMode, 'revision');
  assert.deepEqual(order.json.revisionAgreement, {
    termsVersion: 1,
    termsFingerprint: order.json.revisionAgreement.termsFingerprint,
    customerId: 'C-101',
    agreedAt: order.json.revisionAgreement.agreedAt,
  });
  assert.equal(order.json.revisionAgreement.termsVersion, 1);
  const imprint = order.json.lines[0].imprint;
  assert.equal(imprint.needsRevision, true);
  assert.equal(imprint.report.ok, false, 'дизайнеры получают макет вместе с отчётом о несоответствиях');
  assert.ok(imprint.report.issues.some((i: { severity: string }) => i.severity === 'error'));
  assert.equal(imprint.report.presetVersion, 1);

  // Файл макета — из хранилища модуля, байт-в-байт
  const file = await fetch(site.base + `/api/layout/${imprint.layoutId}/file`);
  assert.equal(file.status, 200);
  assert.equal(file.headers.get('content-type'), 'application/pdf');
  assert.equal(Buffer.from(await file.arrayBuffer()).equals(bad), true);
  assert.equal((await fetch(site.base + `/api/layout/${'0'.repeat(64)}/file`)).status, 404);
  assert.equal((await fetch(site.base + '/api/layout/not-an-id/file')).status, 400);

  const done = await site.call('GET', `/api/layout/scenarios/${id}`);
  assert.equal(done.json.scenario.status, 'completed');
  assert.equal(done.json.scenario.decisions[0].kind, 'order-with-revision');
  assert.equal(done.json.scenario.decisions[0].agreement.termsVersion, 1);
});

siteTest('оформление с доработкой не обходит условия оплаты: кредитный лимит — 409, сценарий ждёт повтор', async () => {
  const site = await siteWithModule();
  const { id } = await scenarioWithLayout(site, 'cart-3', 'C-102', bad, 'logo.pdf');
  const launch = (extra: Record<string, unknown>) =>
    site.call('POST', '/api/order/launch', {
      customerId: 'C-102', cartId: 'cart-3', scenarioId: id,
      lines: [{ sku: 'P-025', qty: 40, lineId: 'L1', presetId: 'SH' }],
      layoutDecision: 'order-with-revision', termsVersion: 1, ...extra,
    });
  const blocked = await launch({ outstandingDebt: 700000 });
  assert.equal(blocked.status, 409);
  assert.equal(blocked.json.code, 'credit-limit');
  const scenario = await site.call('GET', `/api/layout/scenarios/${id}`);
  assert.equal(scenario.json.scenario.status, 'open', 'заказ не оформлен — сценарий не закрыт');
  assert.equal(scenario.json.scenario.permit.mode, 'revision', 'согласие действует, пока корзина не изменилась');

  const order = await launch({});
  assert.equal(order.status, 201);
  assert.equal(order.json.customerId, 'C-102');
  assert.equal(order.json.needsLayoutRevision, true);
});

siteTest('сайт не доверяет фронту: состав заказа сверяется со сценарием, чужие корзина и клиент не проходят', async () => {
  const site = await siteWithModule();
  const { id } = await scenarioWithLayout(site, 'cart-4', 'C-101', bad, 'logo.pdf');

  // строк без идентификаторов нет в сценарии — с макетами так оформить нельзя
  const anonymous = await site.call('POST', '/api/order/launch', { customerId: 'C-101', scenarioId: id, lines: [{ sku: 'P-001', qty: 1 }] });
  assert.equal(anonymous.status, 400);
  assert.equal((await site.call('POST', '/api/order/launch', { customerId: 'C-101', lines: [] })).status, 400);
  assert.equal((await site.call('POST', '/api/order/launch', { lines: [{ sku: 'P-001', qty: 1 }] })).status, 400);

  const otherCart = await site.call('POST', '/api/order/launch', {
    customerId: 'C-101', cartId: 'someone-elses', scenarioId: id, lines: [{ sku: 'P-001', qty: 1, lineId: 'L1', presetId: 'SH' }],
  });
  assert.equal(otherCart.status, 409);
  assert.equal(otherCart.json.code, 'scenario-cart-mismatch');

  const otherCustomer = await site.call('POST', '/api/order/launch', {
    customerId: 'C-100', cartId: 'cart-4', scenarioId: id, lines: [{ sku: 'P-001', qty: 1, lineId: 'L1', presetId: 'SH' }],
  });
  assert.equal(otherCustomer.status, 403);
  assert.equal((await site.call('POST', '/api/order/launch', { customerId: 'C-101', scenarioId: 'нет-такого', lines: [{ sku: 'P-001', qty: 1, lineId: 'L1', presetId: 'SH' }] })).status, 404);
  assert.equal((await site.call('GET', '/api/orders?customerId=C-101')).json.length, 0);

  // Строка с плохим макетом ушла из корзины — из сценария она уходит тоже: макет к заказу не прилипает
  const reordered = await site.call('POST', '/api/order/launch', {
    customerId: 'C-101', cartId: 'cart-4', scenarioId: id, lines: [{ sku: 'P-002', qty: 3, lineId: 'L2', presetId: 'DTF' }],
  });
  assert.equal(reordered.status, 201);
  assert.equal(reordered.json.lines.length, 1);
  assert.equal(reordered.json.lines[0].imprint, undefined);
  const after = await site.call('GET', `/api/layout/scenarios/${id}`);
  assert.deepEqual(after.json.scenario.lines.map((l: { lineId: string }) => l.lineId), ['L2']);
});

siteTest('кабинет: проверка макета по пресету, «Мои макеты» — только прошедшие проверку', async () => {
  const site = await siteWithModule();
  // свои копии файлов (комментарий в хвосте PDF меняет хеш): объект — свой, имя — как загрузили
  const badLk = Buffer.concat([bad, Buffer.from('\n% кабинет\n')]);
  const goodLk = Buffer.concat([good, Buffer.from('\n% кабинет\n')]);

  const checkedBad = await site.call('POST', '/api/layout/check', { pdfBase64: b64(badLk), fileName: 'bad.pdf', presetId: 'SH', customerId: 'C-101' });
  assert.equal(checkedBad.status, 200);
  assert.equal(checkedBad.json.fileName, 'bad.pdf');
  assert.equal(checkedBad.json.report.ok, false);
  const refused = await site.call('POST', '/api/layout/library', { customerId: 'C-101', layoutId: checkedBad.json.layoutId, presetId: 'SH' });
  assert.equal(refused.status, 409);
  assert.equal(refused.json.code, 'layout-not-passed');

  const checked = await site.call('POST', '/api/layout/check', { pdfBase64: b64(goodLk), fileName: 'good.pdf', presetId: 'SH', customerId: 'C-101' });
  assert.equal(checked.json.report.ok, true);
  assert.equal(checked.json.dedup, false);
  const added = await site.call('POST', '/api/layout/library', { customerId: 'C-101', layoutId: checked.json.layoutId, presetId: 'SH' });
  assert.equal(added.status, 201);
  assert.equal(added.json.presetName, SILK);
  assert.equal(added.json.fileName, 'good.pdf');
  assert.equal((await site.call('POST', '/api/layout/library', { customerId: 'C-101' })).status, 400);
  const list = await site.call('GET', '/api/layout/library?customerId=C-101');
  assert.equal(list.json.length, 1);
  assert.equal(list.json[0].presetId, 'SH');
  assert.equal((await site.call('GET', '/api/layout/library?customerId=C-100')).json.length, 0, 'макеты — только своего клиента');

  // макет из кабинета — в корзину: сценарий прикрепляет существующий объект
  const opened = await site.call('POST', '/api/layout/scenarios', { cartId: 'cart-5', customerId: 'C-101', lines: [{ lineId: 'L1', presetId: 'SH' }] });
  const picked = await site.call('PUT', `/api/layout/scenarios/${opened.json.scenario.id}/lines/L1/layout`, { layoutId: checked.json.layoutId });
  assert.equal(picked.json.scenario.lines[0].layout.source, 'library');
  assert.equal(picked.json.scenario.lines[0].layout.fileName, 'good.pdf');

  const removed = await site.call('DELETE', `/api/layout/library?customerId=C-101&layoutId=${checked.json.layoutId}&presetId=SH`);
  assert.deepEqual(removed.json, { deleted: true });
  assert.equal((await site.call('DELETE', `/api/layout/library?customerId=C-101&layoutId=${checked.json.layoutId}&presetId=SH`)).status, 404);
  assert.equal((await site.call('GET', '/api/layout/library?customerId=C-101')).json.length, 0);
});

siteTest('корзина без макета: повторное решение обновляет ту же запись, удаление — явное', async () => {
  const site = await siteWithModule();
  const opened = await site.call('POST', '/api/layout/scenarios', { cartId: 'cart-6', customerId: 'C-101', lines: [{ lineId: 'L1', presetId: 'SH' }] });
  const { id } = opened.json.scenario;

  const attach = (pdf: Buffer, name: string) => site.call('PUT', `/api/layout/scenarios/${id}/lines/L1/layout`, { pdfBase64: b64(pdf), fileName: name });

  await attach(bad, 'a.pdf');
  const foreign = await site.call('POST', `/api/layout/scenarios/${id}/decisions`, { decision: 'save-without-layout', customerId: 'C-100', cart: { lines: [{ product_id: 1, quantity: 1 }] } });
  assert.equal(foreign.status, 403, 'чужой клиент не решает за владельца сценария');

  const mine = await site.call('POST', `/api/layout/scenarios/${id}/decisions`, { decision: 'save-without-layout', customerId: 'C-101', cart: { lines: [{ product_id: 1, quantity: 1 }] } });
  assert.equal(mine.status, 200);
  const cartId = mine.json.savedCart.id;
  assert.equal(mine.json.savedCart.iteration, 2);

  // тот же файл снова не прошёл — снова «сохранить без макета»: запись одна, попытка третья
  await site.call('POST', `/api/layout/scenarios/${id}/lines/L1/recheck`);
  const again = await site.call('POST', `/api/layout/scenarios/${id}/decisions`, { decision: 'save-without-layout', customerId: 'C-101', cart: { lines: [{ product_id: 1, quantity: 1 }, { product_id: 2, quantity: 5 }] } });
  assert.equal(again.json.savedCart.id, cartId);
  assert.equal(again.json.scenario.iteration, 3);
  assert.equal(again.json.scenario.decisions.length, 2, 'каждое решение — в истории сценария');
  const list = await site.call('GET', '/api/carts/saved?customerId=C-101');
  assert.equal(list.json.length, 1);
  assert.equal(list.json[0].lines.length, 2);

  assert.equal((await site.call('GET', '/api/carts/saved/CRT-9999?customerId=C-101')).status, 404);
  assert.equal((await site.call('DELETE', `/api/carts/saved/${cartId}`)).status, 403, 'без владельца корзину не удалить');
  assert.equal((await site.call('DELETE', `/api/carts/saved/${cartId}?customerId=C-100`)).status, 403, 'чужой клиент не удаляет');
  assert.equal((await site.call('DELETE', `/api/carts/saved/${cartId}?customerId=C-101`)).json.deleted, true);
  assert.equal((await site.call('GET', '/api/carts/saved?customerId=C-101')).json.length, 0);
});

siteTest('архив технологии: начатая корзина оформляется как была, новой корзине её не предлагают', async () => {
  // отдельный пресет: SH нужен остальным тестам
  await moduleService.createPreset(
    { id: 'retired-tech', name: 'Старая техника', group: 'Прочее', codes: 'OLD', parameters: [{ key: 'fonts-to-curves' }] },
    { comment: 'тест архивации' },
  );
  const site = await siteWithModule();
  const lines = [{ lineId: 'L1', presetId: 'retired-tech' }];
  const opened = await site.call('POST', '/api/layout/scenarios', { cartId: 'cart-retired', customerId: 'C-102', lines });
  assert.equal(opened.status, 200);
  const { id } = opened.json.scenario;
  const attached = await site.call('PUT', `/api/layout/scenarios/${id}/lines/L1/layout`, { pdfBase64: b64(good), fileName: 'old.pdf' });
  assert.equal(attached.json.report.ok, true);

  await moduleService.setStatus('retired-tech', 'archived');
  assert.equal(
    (await site.call('GET', '/api/layout/presets')).json.presets.some((p: Json) => p.id === 'retired-tech'),
    false,
    'архивную технологию сайт не предлагает',
  );

  // клиент вернулся к корзине: сценарий продолжается, макет и отчёт на месте
  const reopened = await site.call('POST', '/api/layout/scenarios', { cartId: 'cart-retired', customerId: 'C-102', lines });
  assert.equal(reopened.status, 200);
  assert.equal(reopened.json.scenario.id, id);
  assert.equal(reopened.json.scenario.lines[0].layout.state, 'attached');
  assert.equal(reopened.json.scenario.lines[0].presetName, 'Старая техника');

  const order = await site.call('POST', '/api/order/launch', {
    customerId: 'C-102',
    cartId: 'cart-retired',
    scenarioId: id,
    lines: [{ sku: 'P-001', qty: 1, lineId: 'L1', presetId: 'retired-tech' }],
  });
  assert.equal(order.status, 201, 'начатую корзину можно оформить');
  assert.equal(order.json.lines[0].imprint.presetName, 'Старая техника');

  // новая корзина с архивной технологией не открывается — сайт честно показывает отказ модуля
  const fresh = await site.call('POST', '/api/layout/scenarios', { cartId: 'cart-retired-2', customerId: 'C-102', lines });
  assert.equal(fresh.status, 422);
});
