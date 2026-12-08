// Сценарии использования модуля (слой между HTTP и хранилищем): предустановленные
// пресеты, администрирование с версиями, проверки с кешем и — главное — сценарий
// корзины по требованиям: всё хорошо → заказ с макетом; ошибки → «сохранить без
// макета» с повторным запуском проверки или «оформить с доработкой» по согласию.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ServiceError, createLayoutService, MAX_PDF_BYTES, type LayoutService } from '../src/service.ts';
import { createFileStore } from '../src/store.ts';
import type { LayoutPreset } from '../../layout/src/types.ts';
import { makeBadPdf, makeGoodPdf } from '../../layout/test/make-pdf.ts';

const repoRoot = fileURLToPath(new URL('../../', import.meta.url));

async function makeService() {
  const dir = mkdtempSync(join(tmpdir(), 'gifts-layout-svc-'));
  let clock = Date.parse('2026-12-07T10:00:00.000Z');
  const service = createLayoutService({
    store: createFileStore(join(dir, 'store.json')),
    objectsDir: join(dir, 'objects'),
    seedRoot: repoRoot,
    now: () => new Date((clock += 1000)).toISOString(),
  });
  return { service, started: await service.init() };
}

const upload = (service: LayoutService, pdf: Buffer, presetId: string) =>
  service.uploadAndCheck({ pdfBase64: pdf.toString('base64'), fileName: 'maket.pdf', presetId });

const attach = (service: LayoutService, scenarioId: string, lineId: string, pdf: Buffer) =>
  service.attachLayout(scenarioId, lineId, { pdfBase64: pdf.toString('base64'), fileName: 'maket.pdf' });

async function expectError(promise: Promise<unknown>, status: number, code: string): Promise<ServiceError> {
  const err = await promise.then(
    () => null,
    (e) => e,
  );
  assert.ok(err instanceof ServiceError, `ожидали ServiceError, получили ${String(err)}`);
  assert.equal(err.status, status, `статус ${err.status} ≠ ${status}: ${err.message}`);
  assert.equal(err.code, code, `код ${err.code} ≠ ${code}`);
  return err;
}

const lines = (ids: Array<[string, string]>) => ids.map(([lineId, presetId]) => ({ lineId, presetId }));

test('старт: предустановленные пресеты gifts.ru ставятся один раз и не затираются', async () => {
  const { service, started } = await makeService();
  assert.equal(started.store, 'file');
  assert.ok(started.seeded >= 30, 'все виды нанесения предустановлены');
  const again = await service.init();
  assert.equal(again.seeded, 0, 'повторный старт ничего не досевает');
  const view = await service.getPreset('SH');
  assert.equal(view.version, 1);
  assert.equal(view.preset.name, 'Шелкография, 1 цвет');
  await service.updatePreset('SH', { ...view.preset, name: 'Шелкография (правка)' }, { comment: 'правка' });
  const third = await service.init();
  assert.equal(third.seeded, 0);
  assert.equal((await service.getPreset('SH')).preset.name, 'Шелкография (правка)', 'правка администратора пережила рестарт');
});

test('каталог: только активные пресеты; архивный читается по коду, но не выбирается', async () => {
  const { service } = await makeService();
  const catalog = await service.catalog();
  assert.ok(catalog.presets.length >= 30);
  assert.equal(catalog.presets.some((p) => p.status !== 'active'), false);
  // сайту нужна готовая сводка требований: формулировки те же, что в админке
  const sh = catalog.presets.find((p) => p.id === 'SH');
  assert.ok(sh, 'пресет SH в каталоге');
  assert.ok(sh.summary.some((s) => s.includes('0,3 мм')), 'порог линий — в сводке');
  assert.equal(sh.summary.some((s) => s.includes('Выворотка')), false, 'пункты технолога — не в сводке, их считают отдельно');
  assert.ok(sh.manualCount >= 3);
  await service.setStatus('SH', 'archived');
  assert.equal((await service.catalog()).presets.some((p) => p.id === 'SH'), false);
  assert.equal((await service.getPreset('SH')).status, 'archived', 'история заказов читает архивный пресет');
  await expectError(service.openScenario({ cartId: 'c', lines: lines([['L1', 'SH']]) }), 422, 'validation');
  assert.deepEqual((await service.listPresets('archived')).map((p) => p.id), ['SH']);
});

test('новый пресет: валидация, дубль кода, занятый метод калькулятора', async () => {
  const { service } = await makeService();
  const bad = await expectError(service.createPreset({ id: 'new-1', name: '', group: 'Г', parameters: [] }), 422, 'validation');
  type Err = { details?: { errors: Array<{ field: string }> } };
  const fields = (bad as unknown as Err).details?.errors.map((e) => e.field).sort();
  assert.deepEqual(fields, ['name', 'parameters']);

  const doc: LayoutPreset = {
    id: 'uv-glass',
    name: 'УФ-печать на стекле',
    group: 'УФ-печать',
    codes: 'UVG',
    parameters: [
      { key: 'fonts-to-curves' },
      { key: 'min-raster-dpi', value: 600 },
      { key: 'color-model', value: ['cmyk', 'cmyk-white'] },
      { key: 'min-line', value: 0.2 },
      { key: 'manual-note', value: 'Стекло — только с грунтом.' },
    ],
  };
  const created = await service.createPreset(doc, { author: 'technologist', comment: 'Новая технология' });
  assert.equal(created.version, 1);
  assert.equal(created.status, 'active');
  assert.equal(created.fingerprint.length, 8);
  assert.equal((await service.listVersions('uv-glass'))[0].author, 'technologist');

  await expectError(service.createPreset(doc), 409, 'preset-exists');
  await expectError(
    service.createPreset({ ...doc, id: 'another', prototypeMethod: 'silk' }, {}),
    422,
    'validation',
  );
  assert.deepEqual(service.validate(doc), { valid: true, errors: [] });
});

test('правка пресета: новая версия при изменении, история с расхождением, откат', async () => {
  const { service } = await makeService();
  const v1 = await service.getPreset('SH');
  const stricter = { ...v1.preset, parameters: v1.preset.parameters.map((p) => (p.key === 'min-line' ? { ...p, value: 0.5 } : p)) };
  const edit = await service.updatePreset('SH', stricter, { comment: 'Ужесточили линии' });
  assert.equal(edit.changed, true);
  assert.equal(edit.view.version, 2);
  assert.equal((await service.getPreset('SH')).version, 2, 'проверки теперь идут по версии 2');

  const same = await service.updatePreset('SH', stricter, { comment: 'ничего не меняем' });
  assert.equal(same.changed, false, 'идентичное содержимое не плодит версий');
  assert.equal(same.view.version, 2);

  await expectError(service.updatePreset('SH', { ...stricter, id: 'other' }), 422, 'validation');
  await expectError(service.updatePreset('SH', { ...stricter, parameters: [{ key: 'no-such' }] }), 422, 'validation');

  const history = await service.listVersions('SH');
  assert.deepEqual(history.map((v) => v.version), [2, 1]);
  assert.deepEqual(history[0].diff, [
    {
      key: 'min-line',
      title: 'Мин. толщина линий (позитивы)',
      change: 'changed',
      before: 'позитивы от 0,3 мм — несоответствие',
      after: 'позитивы от 0,5 мм — несоответствие',
    },
  ]);
  assert.deepEqual(history[1].diff, [], 'первая версия — с чем сравнивать нечего');

  const v1Record = await service.getVersion('SH', 1);
  const restored = await service.updatePreset('SH', v1Record.document, { comment: 'Возврат к версии 1' });
  assert.equal(restored.view.version, 3, 'откат — тоже новая версия: история непрерывна');
  assert.equal(restored.view.fingerprint, v1.fingerprint, 'параметры вернулись к версии 1');
  await expectError(service.getVersion('SH', 9), 404, 'version-not-found');
});

test('удаление: свободный пресет удаляется, использованный — только архив', async () => {
  const { service } = await makeService();
  const created = await service.createPreset({ id: 'tmp-1', name: 'Временный', group: 'Тест', parameters: [{ key: 'bleed', value: 2 }] });
  assert.equal(created.version, 1);
  await upload(service, makeGoodPdf(), 'tmp-1');
  const err = await expectError(service.deletePreset('tmp-1'), 409, 'preset-in-use');
  assert.ok(err.message.includes('проверок — 1'));
  const free = await service.createPreset({ id: 'tmp-2', name: 'Свободный', group: 'Тест', parameters: [{ key: 'bleed', value: 2 }] });
  assert.equal(free.id, 'tmp-2');
  assert.deepEqual(await service.deletePreset('tmp-2'), { deleted: true });
  await expectError(service.deletePreset('tmp-2'), 404, 'preset-not-found');
  await expectError(service.setStatus('tmp-1', 'deleted'), 422, 'validation');
});

test('проверка макета: кеш по (содержимое, версия пресета), правка пресета перепроверяет', async () => {
  const { service } = await makeService();
  const good = await upload(service, makeGoodPdf(), 'SH');
  assert.equal(good.report.ok, true);
  assert.equal(good.report.presetVersion, 1);
  assert.equal(good.dedup, false);
  const again = await upload(service, makeGoodPdf(), 'SH');
  assert.equal(again.dedup, true, 'тот же файл — тот же объект (Git-метод)');
  assert.equal(again.layoutId, good.layoutId);
  assert.equal(again.report.checkedAt, good.report.checkedAt, 'из кеша: пересчёта не было');

  const bad = await upload(service, makeBadPdf(), 'SH');
  assert.equal(bad.report.ok, false);
  assert.ok(bad.report.issues.map((i) => i.id).includes('fonts-not-curves'));
  assert.equal(bad.report.counts.error, bad.report.issues.filter((i) => i.severity === 'error').length);
  assert.equal((await upload(service, makeGoodPdf(), 'DTF')).report.ok, false, 'линия 0,35 мм тоньше 0,6 мм DTF');
  assert.equal((await upload(service, makeGoodPdf(), 'DTF')).report.presetName, 'DTF-печать с трансфером');

  // правка пресета → новая версия → тот же макет проверен заново
  const v1 = await service.getPreset('SH');
  await service.updatePreset('SH', { ...v1.preset, parameters: v1.preset.parameters.map((p) => (p.key === 'min-line' ? { ...p, value: 0.5 } : p)) });
  const after = await service.checkLayout(good.layoutId, 'SH');
  assert.equal(after.presetVersion, 2);
  assert.equal(after.ok, false, 'ужесточили линии — макет больше не проходит');
  assert.notEqual(after.checkedAt, good.report.checkedAt);

  await expectError(service.checkLayout(good.layoutId, 'no-such-preset'), 404, 'preset-not-found');
  await expectError(service.checkLayout('f'.repeat(64), 'SH'), 404, 'layout-not-found');
  await expectError(service.checkLayout('../etc/passwd', 'SH'), 400, 'bad-layout-id');
});

test('загрузка: не PDF и пустой файл отвергаются, лимит 25 МБ', async () => {
  const { service } = await makeService();
  await expectError(service.upload({ pdfBase64: Buffer.from('not a pdf').toString('base64') }), 422, 'validation');
  await expectError(service.upload({}), 422, 'validation');
  await expectError(
    service.saveLayout(new Uint8Array(MAX_PDF_BYTES + 1).fill(32)),
    413,
    'too-large',
  );
  const saved = await service.upload({ pdfBase64: makeGoodPdf().toString('base64'), fileName: '../../etc/passwd.pdf' });
  assert.equal(saved.fileName, 'passwd.pdf', 'имя файла — только базовое имя, без пути');
});

test('сценарий «всё хорошо»: заказ разрешён, макет присоединён с отчётом', async () => {
  const { service } = await makeService();
  const opened = (await service.openScenario({ cartId: 'cart-1', customerId: 'C-100', lines: lines([['L1', 'SH']]) })) as {
    scenario: { id: string };
    verdict: { blocked: boolean };
  };
  assert.equal(opened.verdict.blocked, false);
  const id = opened.scenario.id;
  await attach(service, id, 'L1', makeGoodPdf());
  const resolved = (await service.resolve(id)) as { allowed: boolean; mode: string; permitToken: string; imprints: Array<{ needsRevision: boolean; report: { ok: boolean; presetName: string } }> };
  assert.equal(resolved.allowed, true);
  assert.equal(resolved.mode, 'clean');
  assert.ok(resolved.permitToken);
  assert.equal(resolved.imprints.length, 1);
  assert.equal(resolved.imprints[0].needsRevision, false);
  assert.equal(resolved.imprints[0].report.ok, true);
  assert.equal(resolved.imprints[0].report.presetName, 'Шелкография, 1 цвет');

  await expectError(service.complete(id, { token: 'wrong', orderId: 'ORD-1' }), 409, 'permit-invalid');
  const done = (await service.complete(id, { token: resolved.permitToken, orderId: 'ORD-1' })) as {
    orderId: string;
    mode: string;
    agreement: unknown;
    imprints: unknown[];
  };
  assert.equal(done.orderId, 'ORD-1');
  assert.equal(done.mode, 'clean');
  assert.equal(done.agreement, null);
  assert.equal(done.imprints.length, 1);
  const view = (await service.getScenario(id)) as { scenario: { status: string; orderId: string } };
  assert.equal(view.scenario.status, 'completed');
  assert.equal(view.scenario.orderId, 'ORD-1');
  // та же корзина после заказа начинает новый сценарий
  const reopened = (await service.openScenario({ cartId: 'cart-1', lines: lines([['L1', 'SH']]) })) as { scenario: { id: string; iteration: number } };
  assert.notEqual(reopened.scenario.id, id);
  assert.equal(reopened.scenario.iteration, 1);
});

test('сценарий «ошибки — сохранить без макета»: снятие, повторная проверка, полный повтор', async () => {
  const { service } = await makeService();
  const { scenario } = (await service.openScenario({ cartId: 'cart-2', customerId: 'C-100', lines: lines([['L1', 'SH']]) })) as { scenario: { id: string } };
  const id = scenario.id;
  await attach(service, id, 'L1', makeBadPdf());

  const blocked = (await service.resolve(id)) as {
    allowed: boolean;
    verdict: { blocked: boolean; options: string[]; failing: Array<{ errors: number; presetName: string }> };
    terms: { version: number };
  };
  assert.equal(blocked.allowed, false, 'с ошибками заказ не оформляется');
  assert.equal(blocked.verdict.blocked, true);
  assert.deepEqual(blocked.verdict.options, ['save-without-layout', 'order-with-revision'], 'ровно два варианта');
  assert.ok(blocked.verdict.failing[0].errors >= 3);
  assert.equal(blocked.verdict.failing[0].presetName, 'Шелкография, 1 цвет');
  assert.equal(blocked.terms.version, 1);

  await expectError(service.decide(id, { decision: 'ship-it' }), 422, 'validation');

  // вариант 1: сохранить корзину без макета
  const saved = (await service.decide(id, { decision: 'save-without-layout' })) as {
    scenario: { iteration: number; lines: Array<{ layout: { state: string; lastCheck?: { issues: unknown[] } }; stale: boolean }> };
    verdict: { blocked: boolean; detached: number; options: string[] };
  };
  assert.equal(saved.verdict.blocked, false, 'корзина готова к оформлению без макета');
  assert.equal(saved.verdict.detached, 1);
  assert.deepEqual(saved.verdict.options, []);
  assert.equal(saved.scenario.iteration, 2, 'следующая проверка — новая попытка');
  const line = saved.scenario.lines[0];
  assert.equal(line.layout.state, 'detached');
  assert.ok(line.layout.lastCheck && line.layout.lastCheck.issues.length >= 3, 'последний отчёт сохранён: клиент видит, что исправлять');

  await expectError(service.decide(id, { decision: 'save-without-layout' }), 409, 'nothing-failing');

  // повторный запуск на том же файле: сценарий повторяется, снова те же два варианта
  const same = (await service.recheckLine(id, 'L1')) as { verdict: { blocked: boolean; options: string[] } };
  assert.equal(same.verdict.blocked, true, 'файл не исправлен — результат тот же');
  assert.deepEqual(same.verdict.options, ['save-without-layout', 'order-with-revision']);

  // а теперь исправленный макет: попытка 2, заказ разрешён
  await attach(service, id, 'L1', makeGoodPdf());
  const ok = (await service.resolve(id)) as { allowed: boolean; mode: string; verdict: { iteration: number } };
  assert.equal(ok.allowed, true);
  assert.equal(ok.mode, 'clean');
  assert.equal(ok.verdict.iteration, 2);
});

test('сценарий «оформить с доработкой»: только с согласием на действующие условия', async () => {
  const { service } = await makeService();
  const { scenario } = (await service.openScenario({ cartId: 'cart-3', customerId: 'C-102', lines: lines([['L1', 'SH'], ['L2', 'DTF']]) })) as { scenario: { id: string } };
  const id = scenario.id;
  await attach(service, id, 'L1', makeBadPdf());
  await attach(service, id, 'L2', makeGoodPdf()); // DTF: линия 0,35 мм тоньше 0,6 — тоже с ошибкой

  await expectError(service.decide(id, { decision: 'order-with-revision' }), 422, 'validation'); // без согласия
  await expectError(service.decide(id, { decision: 'order-with-revision', termsVersion: 5 }), 409, 'terms-mismatch');

  const terms = await service.setRevisionTerms({
    text: '1. Дизайнеры поставщика исправляют макет по перечню несоответствий.\n2. Срок доработки — 2 рабочих дня, стоимость — по прейскуранту.',
  });
  assert.equal(terms.version, 2, 'правка условий — новая версия: прежние согласия не действуют');
  // согласие на старую версию не подходит
  await expectError(service.decide(id, { decision: 'order-with-revision', termsVersion: 1 }), 409, 'terms-mismatch');

  const decided = (await service.decide(id, { decision: 'order-with-revision', termsVersion: 2 })) as {
    permitToken: string;
    mode: string;
    verdict: { blocked: boolean };
  };
  assert.equal(decided.mode, 'revision');
  assert.ok(decided.permitToken);

  const resolved = (await service.resolve(id)) as {
    allowed: boolean;
    mode: string;
    permitToken: string;
    imprints: Array<{ needsRevision: boolean; lineId: string }>;
  };
  assert.equal(resolved.allowed, true, 'с согласием заказ оформляется — макет уходит дизайнерам');
  assert.equal(resolved.mode, 'revision');
  assert.deepEqual(resolved.imprints.map((i) => [i.lineId, i.needsRevision]), [['L1', true], ['L2', true]]);

  const done = (await service.complete(id, { token: resolved.permitToken ?? decided.permitToken, orderId: 'ORD-2002' })) as {
    agreement: { termsVersion: number; customerId: string; agreedAt: string };
    imprints: Array<{ needsRevision: boolean; report: { issues: Array<{ severity: string }> } }>;
  };
  assert.equal(done.agreement.termsVersion, 2, 'согласие зафиксировано с версией условий');
  assert.equal(done.agreement.customerId, 'C-102');
  assert.ok(done.imprints.every((i) => i.needsRevision));
  assert.ok(done.imprints[0].report.issues.some((i) => i.severity === 'error'), 'заказ несёт полный отчёт — дизайнерам');
  // сценарий закрыт заказом: новое разрешение по нему не выдаётся, даже если в нём осталось согласие
  await expectError(service.resolve(id), 409, 'scenario-completed');
  await expectError(service.decide(id, { decision: 'order-with-revision', termsVersion: 2 }), 409, 'scenario-completed');
});

test('без единого макета заказ разрешён; смена технологии в строке перепроверяет макет', async () => {
  const { service } = await makeService();
  const { scenario } = (await service.openScenario({ cartId: 'cart-4', lines: lines([['L1', 'SH']]) })) as { scenario: { id: string } };
  const id = scenario.id;
  const none = (await service.resolve(id)) as { allowed: boolean; mode: string; imprints: unknown[] };
  assert.equal(none.allowed, true);
  assert.equal(none.mode, 'no-layout');
  assert.deepEqual(none.imprints, []);

  await attach(service, id, 'L1', makeGoodPdf());
  await service.syncScenario(id, lines([['L1', 'DTF']]));
  const view = (await service.getScenario(id)) as { scenario: { lines: Array<{ presetId: string; stale: boolean }> } };
  assert.equal(view.scenario.lines[0].presetId, 'DTF');
  assert.equal(view.scenario.lines[0].stale, true, 'отчёт был по другому пресету');
  const resolved = (await service.resolve(id)) as { allowed: boolean; verdict: { failing: Array<{ issues: Array<{ id: string }> }> } };
  assert.equal(resolved.allowed, false, 'для DTF макет не проходит — перепроверено автоматически');
  assert.ok(resolved.verdict.failing[0].issues.some((i) => i.id === 'thin-lines'));

  await service.syncScenario(id, []);
  const emptied = (await service.getScenario(id)) as { scenario: { lines: unknown[] } };
  assert.deepEqual(emptied.scenario.lines, []);
  await expectError(service.attachLayout(id, 'L9', { pdfBase64: makeGoodPdf().toString('base64') }), 404, 'line-not-found');
});

test('архив технологии: начатая корзина переживает архивацию, новые строки — только с активным пресетом', async () => {
  const { service } = await makeService();
  const { scenario } = (await service.openScenario({ cartId: 'cart-5', customerId: 'C-100', lines: lines([['L1', 'SH']]) })) as {
    scenario: { id: string };
  };
  const id = scenario.id;
  await attach(service, id, 'L1', makeGoodPdf());
  await service.setStatus('SH', 'archived');

  // та же корзина: сценарий продолжается, макет и отчёт строки на месте
  const reopened = (await service.openScenario({ cartId: 'cart-5', lines: lines([['L1', 'SH']]) })) as {
    scenario: { id: string; lines: Array<{ presetId: string; presetName: string; layout: { state: string } }> };
  };
  assert.equal(reopened.scenario.id, id, 'сценарий начатой корзины не открывается заново');
  assert.equal(reopened.scenario.lines[0].layout.state, 'attached', 'макет строки сохранён');
  assert.equal(reopened.scenario.lines[0].presetName, 'Шелкография, 1 цвет', 'архивный пресет читается по коду');
  await service.syncScenario(id, lines([['L1', 'SH']])); // та же строка тем же пресетом — состав не меняется
  const resolved = (await service.resolve(id)) as { allowed: boolean; permitToken: string };
  assert.equal(resolved.allowed, true, 'начатую корзину можно оформить');
  const done = (await service.complete(id, { token: resolved.permitToken, orderId: 'ORD-5' })) as {
    imprints: Array<{ presetName: string; needsRevision: boolean }>;
  };
  assert.equal(done.imprints[0].presetName, 'Шелкография, 1 цвет', 'заказ помнит архивную технологию');

  // новая строка сценария — только с действующей технологией
  const second = (await service.openScenario({ cartId: 'cart-6', lines: lines([['L1', 'DTF']]) })) as { scenario: { id: string } };
  const sid = second.scenario.id;
  await expectError(service.syncScenario(sid, lines([['L1', 'DTF'], ['L2', 'SH']])), 422, 'validation');
  await expectError(service.syncScenario(sid, lines([['L1', 'SH']])), 422, 'validation'); // смена технологии на архивную
  await expectError(service.syncScenario(sid, lines([['L1', 'no-such-preset']])), 422, 'validation'); // неизвестный пресет
  await expectError(service.openScenario({ cartId: 'cart-6', lines: lines([['L1', 'DTF'], ['L2', 'SH']]) }), 422, 'validation');
  // новый сценарий с архивной технологией не открывается — для новых корзин её не существует
  await expectError(service.openScenario({ cartId: 'cart-7', lines: lines([['L1', 'SH']]) }), 422, 'validation');
  const untouched = (await service.getScenario(sid)) as { scenario: { lines: Array<{ lineId: string; presetId: string }> } };
  assert.deepEqual(untouched.scenario.lines.map((l) => [l.lineId, l.presetId]), [['L1', 'DTF']], 'отказ не меняет сценарий');
});

test('макет из кабинета: прикрепление существующего объекта и повторное его использование', async () => {
  const { service } = await makeService();
  const uploaded = await service.upload({ pdfBase64: makeGoodPdf().toString('base64'), fileName: 'logo.pdf' }, { uploadedBy: 'C-100' });
  const { scenario } = (await service.openScenario({ cartId: 'cart-5', lines: lines([['L1', 'SH']]) })) as { scenario: { id: string } };
  const res = (await service.attachLayout(scenario.id, 'L1', { layoutId: uploaded.layoutId })) as {
    report: { ok: boolean };
    scenario: { lines: Array<{ layout: { source: string; fileName: string } }> };
  };
  assert.equal(res.report.ok, true);
  assert.equal(res.scenario.lines[0].layout.source, 'library');
  assert.equal(res.scenario.lines[0].layout.fileName, 'logo.pdf');
  await expectError(service.attachLayout(scenario.id, 'L1', { layoutId: 'e'.repeat(64) }), 404, 'layout-not-found');
  const removed = (await service.removeLayout(scenario.id, 'L1')) as { scenario: { lines: Array<{ layout: { state: string } }> } };
  assert.equal(removed.scenario.lines[0].layout.state, 'none');
  await expectError(service.recheckLine(scenario.id, 'L1'), 422, 'validation');
});

test('условия доработки: стартовый текст, правки версиями, слишком короткий отвергается', async () => {
  const { service } = await makeService();
  const terms = await service.getRevisionTerms();
  assert.equal(terms.version, 1);
  assert.ok(terms.text.includes('дизайнеры поставщика'));
  assert.equal(terms.fingerprint.length, 8);
  assert.equal(terms.updatedAt, null);
  await expectError(service.setRevisionTerms({ text: 'коротко' }), 422, 'validation');
  const next = await service.setRevisionTerms({ text: 'Новые условия доработки макета: срок три дня, доработка бесплатна.'.repeat(1) });
  assert.equal(next.version, 2);
  assert.equal((await service.getRevisionTerms()).version, 2);
});

test('реестр параметров отдаётся админке полностью', async () => {
  const { service } = await makeService();
  const params = service.parameters();
  assert.ok(params.length >= 15);
  const minLine = params.find((p) => p.key === 'min-line');
  assert.equal(minLine?.kind, 'number');
  assert.equal(minLine?.unit, 'мм');
  assert.deepEqual(minLine?.severities, ['error', 'warning']);
  const note = params.find((p) => p.key === 'manual-note');
  assert.deepEqual(note?.severities, ['manual']);
  assert.ok(params.some((p) => p.common), 'есть базовый набор для нового пресета');
});
