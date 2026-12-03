// Демо-страница считает тем же кодом, что и тесты: проверяем, что собранное ядро даёт те же цены.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { inflateSync } from 'node:zlib';
import { bundleData, bundleEngine, bundleLayout, buildPage } from '../../scripts/build-web.ts';
import { makeBadPdf } from '../../layout/test/make-pdf.ts';

const root = new URL('../..', import.meta.url).pathname;

test('собранное для браузера ядро считает так же, как исходное', () => {
  const ctx: Record<string, unknown> = {};
  vm.createContext(ctx);
  vm.runInContext(`${bundleEngine()}\nthis.api = { priceCart, launchOrder, validateCatalog };`, ctx);
  const data = JSON.parse(bundleData());
  const catalog = {
    products: new Map(data.products.map((p: { sku: string }) => [p.sku, p])),
    customers: new Map(data.customers.map((c: { id: string }) => [c.id, c])),
    terms: data.terms,
  };
  const api = ctx.api as { priceCart: Function; validateCatalog: Function };
  const cart = api.priceCart(catalog, 'C-001', [{ sku: 'NY-01', qty: 10 }, { sku: 'PEN-02', qty: 100 }], '2026-12-01');
  assert.equal(cart.lines[0].unitPrice, 756.5);
  assert.equal(cart.lines[1].unitPrice, 273.6);
  assert.equal(api.validateCatalog(catalog).filter((i: { level: string }) => i.level === 'error').length, 0);
});

test('страница собирается: метки заменены, данные встроены', () => {
  const html = buildPage('index.html');
  assert.ok(html.startsWith('<!DOCTYPE html>'));
  assert.ok(!html.includes('/*__ENGINE__*/') && !html.includes('/*__DATA__*/'));
  assert.ok(html.includes('function priceCart'));
  assert.ok(html.includes('promo-ny-15'));
});

test('админка акций собирается: метки заменены, есть статусы и отключение', () => {
  const html = buildPage('admin.html');
  assert.ok(html.startsWith('<!DOCTYPE html>'));
  assert.ok(!html.includes('/*__ENGINE__*/') && !html.includes('/*__DATA__*/'));
  assert.ok(html.includes('function promoPhase'));
  assert.ok(html.includes('gifts.promo-off'));
  assert.ok(html.includes('promo-edit.html') && html.includes('presets.html'));
  // в админке — только акции, договорные условия в список не попадают
  assert.ok(html.includes('promo-ny-15'));
});

test('страница пресетов собирается: механики и конструктор на месте', () => {
  const html = buildPage('presets.html');
  assert.ok(html.startsWith('<!DOCTYPE html>'));
  assert.ok(!html.includes('/*__ENGINE__*/') && !html.includes('/*__DATA__*/'));
  assert.ok(html.includes('function mechanicStatus'));
  assert.ok(html.includes('percent-off-contract')); // справочник встроен
  assert.ok(html.includes('dialog')); // конструктор — модальное окно
  assert.ok(html.includes('Новая механика'));
});

test('страница настройки акции собирается: конструктор, предпросмотр, валидатор', () => {
  const html = buildPage('promo-edit.html');
  assert.ok(html.startsWith('<!DOCTYPE html>'));
  assert.ok(!html.includes('/*__ENGINE__*/') && !html.includes('/*__DATA__*/'));
  assert.ok(html.includes('function validateCatalog')); // живая проверка черновика
  assert.ok(html.includes('Мин. маржа')); // ограничители в форме
  assert.ok(html.includes('Предпросмотр условия'));
});

test('палитры: три схемы и переключатель встроены во все страницы', () => {
  for (const tpl of ['index.html', 'admin.html', 'presets.html', 'promo-edit.html']) {
    const html = buildPage(tpl);
    assert.ok(html.includes('[data-palette="green"]'), `${tpl}: нет зелёной палитры`);
    assert.ok(html.includes('[data-palette="red"]'), `${tpl}: нет красной палитры`);
    assert.ok(html.includes('gifts.palette'), `${tpl}: нет переключателя палитры`);
    assert.ok(html.includes('data-palette-toggle'), `${tpl}: нет кнопки переключения`);
    assert.ok(!html.includes('href="theme.css"'), `${tpl}: css не заинлайнен`);
  }
});

test('страница проверки макета собирается: метки заменены, каталог ТТ встроен', () => {
  const html = buildPage('layout.html');
  assert.ok(html.startsWith('<!DOCTYPE html>'));
  assert.ok(!html.includes('/*__ENGINE__*/') && !html.includes('/*__DATA__*/'));
  assert.ok(html.includes('function analyzePdf')); // ядро layout/ развёрнуто
  assert.ok(html.includes('function checkLayout'));
  assert.ok(html.includes('Шелкография, 1 цвет')); // справочник ТТ встроен
  assert.ok(html.includes('data-palette-toggle')); // палитры едины со всеми страницами
  assert.ok(html.includes('Техтребования gifts.ru')); // ссылка на источник требований
});

test('собранный для браузера чекер макетов считает так же, как исходный модуль', async () => {
  const ctx: Record<string, unknown> = {};
  vm.createContext(ctx);
  vm.runInContext(`${bundleLayout()}\nthis.api = { analyzePdf, checkLayout };`, ctx);
  const api = ctx.api as { analyzePdf: Function; checkLayout: Function };

  const specs = JSON.parse(readFileSync(join(root, 'seed/layout-specs.json'), 'utf8'));
  const sh = specs.technologies.find((t: { id: string }) => t.id === 'SH');
  assert.ok(sh, 'спецификация SH встроена');

  const facts = await api.analyzePdf(new Uint8Array(makeBadPdf()), inflateSync);
  const bundled = api.checkLayout(facts, sh, specs.common);
  assert.equal(bundled.ok, false);
  assert.ok(bundled.issues.some((i: { id: string }) => i.id === 'fonts-not-curves'));

  // Те же пункты, что даёт исходный модуль (импорт исходника — из layout/src).
  // Array.from: у массива из гостевого vm-контекста другой прототип, deepStrictEqual
  // различает их даже при одинаковом содержимом — собираем host-массив.
  const { checkLayout: checkSource } = await import('../../layout/src/check.ts');
  const source = checkSource(facts, sh, specs.common);
  assert.deepEqual(
    Array.from(bundled.issues, (i: { id: string }) => i.id).sort(),
    source.issues.map((i) => i.id).sort(),
    'пункты бандла и исходного модуля совпадают',
  );
});
