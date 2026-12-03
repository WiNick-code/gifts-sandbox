// Хранилище макетов (Git-метод) — исполняемая спецификация контрактов бэкенда:
// дедупликация по содержимому, кеш проверок по паре (содержимое, технология),
// библиотека кабинета «только после пройденной проверки, только удаление»,
// неизменяемость сохранённых макетов, заказы с отчётами проверки.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
// @ts-expect-error — CommonJS-модуль бэкенда без деклараций типов
import { makeLayoutStore } from '../../backend/src/layouts.js';
// @ts-expect-error — CommonJS-модуль бэкенда без деклараций типов
import { makeOrderStore } from '../../backend/src/orders.js';
import { makeBadPdf, makeGoodPdf } from './make-pdf.ts';

const repoRoot = new URL('../..', import.meta.url).pathname;
const specsFile = join(repoRoot, 'seed', 'layout-specs.json');

async function makeStore() {
  const root = mkdtempSync(join(tmpdir(), 'gifts-layouts-'));
  const store = makeLayoutStore({ root, specsPath: specsFile, moduleRoot: repoRoot });
  await store.initSpecs();
  return { root, store };
}

test('объекты: тот же файл — тот же layoutId, второй копии не появляется', async () => {
  const { root, store } = await makeStore();
  const bytes = new Uint8Array(makeGoodPdf());
  const first = store.saveLayout(bytes, { fileName: 'logo.pdf', uploadedBy: 'C-100' });
  const second = store.saveLayout(bytes, { fileName: 'другое-имя.pdf' });
  assert.equal(first.layoutId, second.layoutId);
  assert.equal(second.dedup, true);
  const files = readdirSync(join(root, 'backend', 'uploads'));
  assert.equal(files.length, 1);
  // имя файла хранится от первой загрузки — метаданные объекта неизменны
  assert.equal(store.getEntry(first.layoutId).fileName, 'logo.pdf');
});

test('кеш проверок: то же содержимое и технология — тот же отчёт без пересчёта', async () => {
  const { store } = await makeStore();
  const { layoutId } = store.saveLayout(new Uint8Array(makeGoodPdf()), { fileName: 'a.pdf' });
  const r1 = await store.checkLayoutById(layoutId, 'SH');
  const r2 = await store.checkLayoutById(layoutId, 'SH');
  assert.equal(r1.checkedAt, r2.checkedAt, 'второй вызов взят из кеша');
  assert.equal(r1.ok, true);
  // другая технология — новая проверка
  const dtf = await store.checkLayoutById(layoutId, 'DTF');
  assert.equal(dtf.ok, false, 'линия 0,35 мм тоньше 0,6 мм DTF');
});

test('библиотека кабинета: сохранить можно только прошедший проверку макет', async () => {
  const { store } = await makeStore();
  const bad = store.saveLayout(new Uint8Array(makeBadPdf()), { fileName: 'bad.pdf' });
  const good = store.saveLayout(new Uint8Array(makeGoodPdf()), { fileName: 'good.pdf' });

  await assert.rejects(() => store.addSaved('C-100', bad.layoutId, 'SH'), (e: Error & { status?: number }) => e.status === 409);

  await store.addSaved('C-100', good.layoutId, 'SH');
  const saved = store.listSaved('C-100');
  assert.equal(saved.length, 1);
  assert.equal(saved[0].layoutId, good.layoutId);
  assert.equal(saved[0].techName, 'Шелкография, 1 цвет');
  assert.equal(saved[0].ok, true);

  // повторное сохранение той же пары — идемпотентно
  await store.addSaved('C-100', good.layoutId, 'SH');
  assert.equal(store.listSaved('C-100').length, 1);
});

test('удаление — единственная операция; файл-объект остаётся (Git-метод)', async () => {
  const { root, store } = await makeStore();
  const { layoutId } = store.saveLayout(new Uint8Array(makeGoodPdf()), { fileName: 'g.pdf' });
  await store.addSaved('C-100', layoutId, 'SH');
  store.removeSaved('C-100', layoutId, 'SH');
  assert.equal(store.listSaved('C-100').length, 0);
  assert.throws(() => store.removeSaved('C-100', layoutId, 'SH'), (e: Error & { status?: number }) => e.status === 404);
  // объект жив: ссылку можно дать снова без повторной загрузки
  const again = store.saveLayout(new Uint8Array(makeGoodPdf()), { fileName: 'снова.pdf' });
  assert.equal(again.layoutId, layoutId);
  assert.equal(readdirSync(join(root, 'backend', 'uploads')).length, 1);
  // перезагруженный в корзину макет по-прежнему проверяем
  const r = await store.checkLayoutById(layoutId, 'SH');
  assert.equal(r.ok, true);
});

test('справочник: без БД — источник файл, каталог полный', async () => {
  const { store } = await makeStore();
  const list = store.specsList();
  assert.equal(list.source, 'files');
  assert.ok(list.technologies.length >= 30);
  assert.equal(list.common.fileFormat, 'pdf');
  assert.throws(() => store.getSpec('нет-такой'), (e: Error & { status?: number }) => e.status === 404);
});

test('заказы: id растут, список по клиенту отсортирован, отчёт приложен к строке', async () => {
  const root = mkdtempSync(join(tmpdir(), 'gifts-orders-'));
  const orders = makeOrderStore({ root });
  const line = {
    sku: 'P-001',
    name: 'Ручка',
    qty: 10,
    unitPrice: 100,
    total: 1000,
    imprint: { techId: 'SH', techName: 'Шелкография, 1 цвет', layoutId: 'abc', fileName: 'g.pdf', source: 'upload', report: { ok: false, issues: [{ id: 'fonts-not-curves', severity: 'error', message: 'шрифты' }] } },
  };
  const o1 = orders.create({ id: orders.nextId('ORD'), customerId: 'C-100', status: 'launched', fixedAt: '2026-12-02T10:00:00.000Z', total: 1000, needsLayoutRevision: true, lines: [line] });
  orders.create({ id: orders.nextId('DRF'), customerId: 'C-100', status: 'draft', fixedAt: '2026-12-02T12:00:00.000Z', total: 500, needsLayoutRevision: false, lines: [] });
  assert.equal(o1.id, 'ORD-1001');
  const list = orders.listByCustomer('C-100');
  assert.equal(list.length, 2);
  assert.equal(list[0].status, 'draft', 'новые выше');
  assert.equal(list[1].lines[0].imprint.report.issues[0].id, 'fonts-not-curves');
  assert.equal(orders.listByCustomer('C-101').length, 0);
});
