// HTTP-контракт модуля: маршруты, авторизация по ключам, форма ошибок и весь сценарий
// корзины через настоящий HTTP-сервер (порт выдаётся системой). Это то, что видит
// бэкенд сайта, — контракт описан в docs/layout-module.md.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createModuleServer, type AuthConfig } from '../src/server.ts';
import { createLayoutService, type LayoutService } from '../src/service.ts';
import { createFileStore } from '../src/store.ts';
import { makeBadPdf, makeGoodPdf } from '../../layout/test/make-pdf.ts';

const repoRoot = fileURLToPath(new URL('../../', import.meta.url));

async function start(opts: { auth?: AuthConfig; corsOrigins?: string[]; adminHtml?: string | null; bodyLimit?: number } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'gifts-layout-http-'));
  const service = createLayoutService({
    store: createFileStore(join(dir, 'store.json')),
    objectsDir: join(dir, 'objects'),
    seedRoot: repoRoot,
  });
  await service.init();
  const server: Server = createModuleServer({
    service,
    auth: opts.auth ?? { siteKey: null, adminKey: null },
    corsOrigins: opts.corsOrigins ?? [],
    adminHtml: 'adminHtml' in opts ? (opts.adminHtml as string | null) : null,
    bodyLimit: opts.bodyLimit,
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  const base = `http://127.0.0.1:${port}`;

  // Ответы всегда JSON, кроме страницы админки: возвращаем статус и разобранное тело.
  const call = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const res = await fetch(base + path, {
      method,
      headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    const json = res.headers.get('content-type')?.includes('json') ? JSON.parse(text) : null;
    return { status: res.status, json, text, headers: res.headers };
  };
  const stop = () => new Promise<void>((resolve) => server.close(() => resolve()));
  return { call, stop, base, service };
}

const pdf = (buf: Buffer, presetId: string) => ({ pdfBase64: buf.toString('base64'), fileName: 'maket.pdf', presetId });

test('здоровье и каталог: активные пресеты, реестр параметров, условия доработки', async () => {
  const app = await start();
  try {
    const health = await app.call('GET', '/v1/health');
    assert.equal(health.status, 200);
    assert.deepEqual(health.json, { ok: true, store: 'file' });
    assert.equal((await app.call('GET', '/healthz')).status, 200);

    const presets = await app.call('GET', '/v1/presets');
    assert.equal(presets.status, 200);
    assert.equal(presets.json.source, 'file');
    assert.ok(presets.json.presets.length >= 30);
    const sh = presets.json.presets.find((p: { id: string }) => p.id === 'SH');
    assert.equal(sh.preset.name, 'Шелкография, 1 цвет');
    assert.ok(sh.preset.parameters.some((p: { key: string; value?: unknown }) => p.key === 'min-line' && p.value === 0.3));

    const one = await app.call('GET', '/v1/presets/DTF');
    assert.equal(one.status, 200);
    assert.equal(one.json.preset.prototypeMethod, 'dtf');
    assert.equal((await app.call('GET', '/v1/presets/nope')).status, 404);

    const params = await app.call('GET', '/v1/parameters');
    assert.ok(params.json.parameters.some((p: { key: string }) => p.key === 'min-line'));
    const terms = await app.call('GET', '/v1/revision-terms');
    assert.equal(terms.json.version, 1);
    assert.ok(terms.json.text.length > 50);
  } finally {
    await app.stop();
  }
});

test('ошибки: 404 маршрута, 405 метода, 400 на битом JSON, 422 с полями, 413 на превышении лимита', async () => {
  const app = await start({ bodyLimit: 2000 });
  try {
    assert.equal((await app.call('GET', '/v1/nope')).status, 404);
    assert.equal((await app.call('PATCH', '/v1/presets')).status, 405);
    assert.equal((await app.call('POST', '/v1/presets/SH')).status, 405, 'GET-маршрут не принимает POST');

    const raw = await fetch(`${app.base}/v1/scenarios`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{не json' });
    assert.equal(raw.status, 400);
    assert.equal((await raw.json()).error.code, 'bad-json');

    const big = await fetch(`${app.base}/v1/layouts`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pdfBase64: 'A'.repeat(5000) }) });
    assert.equal(big.status, 413);
    assert.equal((await big.json()).error.code, 'too-large');

    const bad = await app.call('POST', '/v1/admin/presets', { preset: { id: 'x!', name: '', group: '', parameters: [] } });
    assert.equal(bad.status, 422);
    assert.equal(bad.json.error.code, 'validation');
    assert.deepEqual(
      bad.json.error.details.errors.map((e: { field: string }) => e.field).sort(),
      ['group', 'id', 'name', 'parameters'],
    );
    assert.ok(bad.json.error.message.length > 0);

    const notPdf = await app.call('POST', '/v1/layouts', { pdfBase64: Buffer.from('plain text').toString('base64') });
    assert.equal(notPdf.status, 422);
    assert.ok(notPdf.json.error.message.includes('PDF'));
  } finally {
    await app.stop();
  }
});

test('админка пресетов через HTTP: создать, изменить, история, архив, условия', async () => {
  const app = await start();
  try {
    const created = await app.call('POST', '/v1/admin/presets', {
      preset: {
        id: 'laser-leather',
        name: 'Лазерная гравировка на коже',
        group: 'Лазерная гравировка',
        parameters: [
          { key: 'fonts-to-curves' },
          { key: 'color-model', value: ['none'] },
          { key: 'min-line', value: 0.2 },
          { key: 'manual-note', value: 'Кожа — только натуральная.' },
        ],
      },
      comment: 'Новая технология',
      author: 'ivanov',
    });
    assert.equal(created.status, 201);
    assert.equal(created.json.version, 1);

    const list = await app.call('GET', '/v1/admin/presets?status=active');
    assert.ok(list.json.presets.some((p: { id: string; parametersCount: number }) => p.id === 'laser-leather' && p.parametersCount === 4));

    // добавить контрольный параметр со значением — новая версия
    const edited = await app.call('PUT', '/v1/admin/presets/laser-leather', {
      preset: { ...created.json.preset, parameters: [...created.json.preset.parameters, { key: 'min-letter-height', value: 4 }] },
      comment: 'Добавили высоту букв',
      author: 'ivanov',
    });
    assert.equal(edited.status, 200);
    assert.equal(edited.json.changed, true);
    assert.equal(edited.json.view.version, 2);

    const history = await app.call('GET', '/v1/admin/presets/laser-leather/versions');
    assert.deepEqual(
      history.json.versions.map((v: { version: number; author: string | null; comment: string | null; diff: unknown[] }) => [v.version, v.author, v.comment, v.diff.length]),
      [[2, 'ivanov', 'Добавили высоту букв', 1], [1, 'ivanov', 'Новая технология', 0]],
    );
    assert.equal(history.json.versions[0].diff[0].after, 'буквы от 4 мм — несоответствие');

    const restored = await app.call('POST', '/v1/admin/presets/laser-leather/versions/1/restore');
    assert.equal(restored.json.view.version, 3);
    assert.equal(restored.json.view.preset.parameters.length, 4);

    const archived = await app.call('POST', '/v1/admin/presets/laser-leather/status', { status: 'archived' });
    assert.equal(archived.json.status, 'archived');
    assert.equal((await app.call('DELETE', '/v1/admin/presets/laser-leather')).status, 200);
    assert.equal((await app.call('DELETE', '/v1/admin/presets/laser-leather')).status, 404);

    const terms = await app.call('PUT', '/v1/admin/revision-terms', { text: 'Новые условия доработки макета: срок — три дня, доработка силами дизайнеров поставщика.' });
    assert.equal(terms.status, 200);
    assert.equal(terms.json.version, 2);
    assert.equal((await app.call('GET', '/v1/revision-terms')).json.version, 2);
  } finally {
    await app.stop();
  }
});

test('сценарий корзины через HTTP: ошибки → сохранить без макета → повтор → заказ', async () => {
  const app = await start();
  try {
    const opened = await app.call('POST', '/v1/scenarios', { cartId: 'cart-http', customerId: 'C-100', lines: [{ lineId: 'L1', presetId: 'SH' }] });
    assert.equal(opened.status, 201);
    const id = opened.json.scenario.id;

    const badUpload = await app.call('PUT', `/v1/scenarios/${id}/lines/L1/layout`, pdf(makeBadPdf(), 'SH'));
    assert.equal(badUpload.status, 200);
    assert.equal(badUpload.json.report.ok, false);
    assert.equal(badUpload.json.verdict.blocked, true);

    const blocked = await app.call('POST', `/v1/scenarios/${id}/resolve`);
    assert.equal(blocked.status, 200);
    assert.equal(blocked.json.allowed, false);
    assert.deepEqual(blocked.json.verdict.options, ['save-without-layout', 'order-with-revision']);
    assert.equal(blocked.json.terms.version, 1);

    const noConsent = await app.call('POST', `/v1/scenarios/${id}/decisions`, { decision: 'order-with-revision' });
    assert.equal(noConsent.status, 422);

    const saved = await app.call('POST', `/v1/scenarios/${id}/decisions`, { decision: 'save-without-layout' });
    assert.equal(saved.status, 200);
    assert.equal(saved.json.verdict.blocked, false);
    assert.equal(saved.json.scenario.iteration, 2);
    assert.equal(saved.json.scenario.lines[0].layout.state, 'detached');

    const again = await app.call('POST', `/v1/scenarios/${id}/lines/L1/recheck`);
    assert.equal(again.json.verdict.blocked, true);

    const fixed = await app.call('PUT', `/v1/scenarios/${id}/lines/L1/layout`, pdf(makeGoodPdf(), 'SH'));
    assert.equal(fixed.json.report.ok, true);
    const allowed = await app.call('POST', `/v1/scenarios/${id}/resolve`);
    assert.equal(allowed.json.allowed, true);
    assert.equal(allowed.json.mode, 'clean');
    assert.equal(allowed.json.imprints[0].report.ok, true);

    const done = await app.call('POST', `/v1/scenarios/${id}/complete`, { token: allowed.json.permitToken, orderId: 'ORD-3001' });
    assert.equal(done.status, 200);
    assert.equal(done.json.orderId, 'ORD-3001');
    assert.equal(done.json.imprints[0].fileName, 'maket.pdf');
    assert.equal(done.json.agreement, null);

    const state = await app.call('GET', `/v1/scenarios/${id}`);
    assert.equal(state.json.scenario.status, 'completed');
  } finally {
    await app.stop();
  }
});

test('сценарий корзины через HTTP: оформить с доработкой — только с согласием на условия', async () => {
  const app = await start();
  try {
    const { scenario } = (await app.call('POST', '/v1/scenarios', { cartId: 'cart-rev', customerId: 'C-102', lines: [{ lineId: 'L1', presetId: 'SH' }] })).json;
    await app.call('PUT', `/v1/scenarios/${scenario.id}/lines/L1/layout`, pdf(makeBadPdf(), 'SH'));

    const terms = (await app.call('GET', '/v1/revision-terms')).json;
    const decided = await app.call('POST', `/v1/scenarios/${scenario.id}/decisions`, { decision: 'order-with-revision', termsVersion: terms.version });
    assert.equal(decided.status, 200);
    assert.equal(decided.json.mode, 'revision');

    const resolved = await app.call('POST', `/v1/scenarios/${scenario.id}/resolve`);
    assert.equal(resolved.json.allowed, true);
    assert.equal(resolved.json.mode, 'revision');
    assert.equal(resolved.json.verdict.blocked, true, 'несоответствия на месте — заказ идёт дизайнерам');
    assert.equal(resolved.json.imprints[0].needsRevision, true);
    assert.ok(resolved.json.imprints[0].report.counts.error >= 3);

    const done = await app.call('POST', `/v1/scenarios/${scenario.id}/complete`, { token: resolved.json.permitToken, orderId: 'ORD-3002' });
    assert.equal(done.status, 200);
    assert.equal(done.json.agreement.termsVersion, terms.version);
    assert.equal(done.json.agreement.customerId, 'C-102');
    assert.equal(done.json.agreement.termsFingerprint, terms.fingerprint);
  } finally {
    await app.stop();
  }
});

test('загрузка и проверка макетов через HTTP: объект, проверка по коду, загрузка с проверкой', async () => {
  const app = await start();
  try {
    const uploaded = await app.call('POST', '/v1/layouts', { ...pdf(makeGoodPdf(), 'SH'), customerId: 'C-100' });
    assert.equal(uploaded.status, 201);
    assert.match(uploaded.json.layoutId, /^[0-9a-f]{64}$/);
    assert.equal(uploaded.json.dedup, false);
    const dup = await app.call('POST', '/v1/layouts', pdf(makeGoodPdf(), 'SH'));
    assert.equal(dup.status, 200);
    assert.equal(dup.json.dedup, true);

    const checked = await app.call('POST', `/v1/layouts/${uploaded.json.layoutId}/check`, { presetId: 'DTF' });
    assert.equal(checked.json.report.ok, false, 'для DTF линии слишком тонкие');
    assert.equal((await app.call('POST', `/v1/layouts/${uploaded.json.layoutId}/check`, {})).status, 422);

    const direct = await app.call('POST', '/v1/checks', pdf(makeGoodPdf(), 'SH'));
    assert.equal(direct.json.layoutId, uploaded.json.layoutId);
    assert.equal(direct.json.report.ok, true);

    // файл макета отдаётся байт-в-байт — по нему дизайнер поставщика правит макет
    const good = makeGoodPdf();
    const file = await fetch(`${app.base}/v1/layouts/${uploaded.json.layoutId}/file`);
    assert.equal(file.status, 200);
    assert.equal(file.headers.get('content-type'), 'application/pdf');
    assert.match(file.headers.get('content-disposition') ?? '', /^attachment; filename\*=UTF-8''maket\.pdf$/);
    assert.equal(Buffer.from(await file.arrayBuffer()).equals(good), true, 'содержимое объекта не искажено');
    assert.equal((await fetch(`${app.base}/v1/layouts/${'0'.repeat(64)}/file`)).status, 404);
    assert.equal((await fetch(`${app.base}/v1/layouts/not-an-id/file`)).status, 400);
  } finally {
    await app.stop();
  }
});

test('ключи: без ключа — 401, чужая роль — 403, своя — 200; локальный режим — без авторизации', async () => {
  const app = await start({ auth: { siteKey: 'site-secret', adminKey: 'admin-secret' } });
  try {
    assert.equal((await app.call('GET', '/v1/presets')).status, 401);
    assert.equal((await app.call('GET', '/v1/presets', undefined, { Authorization: 'Bearer wrong' })).status, 403);
    assert.equal((await app.call('GET', '/v1/presets', undefined, { Authorization: 'Bearer admin-secret' })).status, 200, 'админский ключ открывает и сайту');
    assert.equal((await app.call('GET', '/v1/presets', undefined, { Authorization: 'Bearer site-secret' })).status, 200);
    assert.equal((await app.call('GET', '/v1/admin/presets', undefined, { Authorization: 'Bearer site-secret' })).status, 403, 'сервисный ключ не админит');
    assert.equal((await app.call('GET', '/v1/admin/presets', undefined, { Authorization: 'Bearer admin-secret' })).status, 200);
    assert.equal((await app.call('PUT', '/v1/admin/revision-terms', { text: 'x' }, { Authorization: 'Bearer site-secret' })).status, 403);
    assert.equal((await app.call('GET', '/healthz')).status, 200, 'здоровье — без ключа');
  } finally {
    await app.stop();
  }
  const open = await start();
  try {
    assert.equal((await open.call('GET', '/v1/admin/presets')).status, 200, 'локальный режим: ключей нет');
  } finally {
    await open.stop();
  }
});

test('CORS: разрешённые origin получают заголовки, остальные — нет; префлайт — 204', async () => {
  const app = await start({ corsOrigins: ['https://gifts.example'] });
  try {
    const ok = await app.call('GET', '/v1/health', undefined, { Origin: 'https://gifts.example' });
    assert.equal(ok.headers.get('access-control-allow-origin'), 'https://gifts.example');
    const other = await app.call('GET', '/v1/health', undefined, { Origin: 'https://evil.example' });
    assert.equal(other.headers.get('access-control-allow-origin'), null);
    const preflight = await fetch(`${app.base}/v1/presets`, { method: 'OPTIONS', headers: { Origin: 'https://gifts.example', 'Access-Control-Request-Method': 'POST' } });
    assert.equal(preflight.status, 204);
    assert.ok(preflight.headers.get('access-control-allow-headers')?.includes('Authorization'));
  } finally {
    await app.stop();
  }
});

test('страница админки: отдаётся, если собрана; иначе — понятный 404', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'gifts-layout-ui-'));
  const html = join(dir, 'admin.html');
  writeFileSync(html, '<!DOCTYPE html><html data-zcode-design><title>Админка</title></html>');
  const withPage = await start({ adminHtml: html });
  try {
    const page = await fetch(`${withPage.base}/`);
    assert.equal(page.status, 200);
    assert.ok(page.headers.get('content-type')?.includes('text/html'));
    assert.ok((await page.text()).includes('data-zcode-design'));
    assert.equal((await fetch(`${withPage.base}/admin`)).status, 200);
  } finally {
    await withPage.stop();
  }
  const noPage = await start({ adminHtml: null });
  try {
    const res = await noPage.call('GET', '/');
    assert.equal(res.status, 404);
    assert.equal(res.json.error.code, 'admin-ui-not-built');
  } finally {
    await noPage.stop();
  }
});
