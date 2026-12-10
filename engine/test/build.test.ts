// Демо-страница считает тем же кодом, что и тесты: проверяем, что собранное ядро даёт те же цены.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { inflateSync } from 'node:zlib';
import { bundleData, bundleEngine, bundleLayout, buildPage } from '../../scripts/build-web.ts';
import { makeBadPdf } from '../../layout/test/make-pdf.ts';

const root = new URL('../..', import.meta.url).pathname;

// Исполняем собранный для браузера бандл как модуль из data:-URL: код тот же, что уходит
// в демо-страницу, но без запуска гостевого vm-контекста.
async function importBundle<T>(code: string, names: string): Promise<T> {
  const url = 'data:text/javascript;base64,' + Buffer.from(`${code}\nexport const api = { ${names} };`, 'utf8').toString('base64');
  const mod = (await import(url)) as { api: T };
  return mod.api;
}

test('собранное для браузера ядро считает так же, как исходное', async () => {
  const api = await importBundle<{ priceCart: Function; validateCatalog: Function }>(
    bundleEngine(),
    'priceCart, launchOrder, validateCatalog',
  );
  const data = JSON.parse(bundleData());
  const catalog = {
    products: new Map(data.products.map((p: { sku: string }) => [p.sku, p])),
    customers: new Map(data.customers.map((c: { id: string }) => [c.id, c])),
    terms: data.terms,
  };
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
  for (const tpl of ['index.html', 'admin.html', 'presets.html', 'promo-edit.html', 'layout.html', 'layout-admin.html', 'cart-demo.html', 'catalog.html']) {
    const html = buildPage(tpl);
    assert.ok(html.includes('[data-palette="green"]'), `${tpl}: нет зелёной палитры`);
    assert.ok(html.includes('[data-palette="red"]'), `${tpl}: нет красной палитры`);
    assert.ok(html.includes('gifts.palette'), `${tpl}: нет переключателя палитры`);
    assert.ok(html.includes('data-palette-toggle'), `${tpl}: нет кнопки переключения`);
    assert.ok(!html.includes('href="theme.css"'), `${tpl}: css не заинлайнен`);
  }
});

test('страница проверки макета собирается: метки заменены, пресеты встроены', () => {
  const html = buildPage('layout.html');
  assert.ok(html.startsWith('<!DOCTYPE html>'));
  assert.ok(!html.includes('/*__ENGINE__*/') && !html.includes('/*__DATA__*/'));
  assert.ok(html.includes('function analyzePdf')); // ядро layout/ развёрнуто
  assert.ok(html.includes('function checkLayout'));
  assert.ok(html.includes('Шелкография, 1 цвет')); // предустановленные пресеты встроены
  assert.ok(html.includes('data-palette-toggle')); // палитры едины со всеми страницами
  assert.ok(html.includes('Техтребования gifts.ru')); // ссылка на источник требований
  assert.ok(html.includes('layout-admin.html')); // переход в админку пресетов
});

test('админка пресетов собирается: реестр параметров, редактор и демо-данные встроены', () => {
  const html = buildPage('layout-admin.html');
  assert.ok(html.startsWith('<!DOCTYPE html>'));
  assert.ok(!html.includes('/*__ENGINE__*/') && !html.includes('/*__DATA__*/'));
  assert.ok(html.includes('data-zcode-design'));
  for (const fn of ['function validatePreset', 'function describeParameter', 'function diffParameters', 'function baseParameters']) {
    assert.ok(html.includes(fn), `нет ${fn}`);
  }
  assert.ok(html.includes('const PARAMS'), 'реестр контрольных параметров встроен');
  assert.ok(html.includes('Контрольные параметры') && html.includes('Новый пресет'));
  assert.ok(html.includes('Шелкография, 1 цвет')); // демо-режим начинается с предустановленных
  assert.ok(html.includes('data-palette-toggle'));
});

test('каталог-зеркало собирается: серверные блоки и маршруты прототипа встроены, меток не осталось', () => {
  const html = buildPage('catalog.html');
  assert.ok(html.startsWith('<!DOCTYPE html>'));
  assert.equal(/\/\*__[A-Z]+__\*\//.test(html), false, 'меток сборки не осталось');
  // цены и запуск заказа — ядро движка, как на бэкенде
  assert.ok(html.includes('function priceCart') && html.includes('function launchOrder'), 'ядро движка встроено');
  // макеты и сценарий корзины — ядро проверки с автоматом сценария, как в модуле
  for (const fn of ['function analyzePdf', 'function checkLayout', 'function createScenario', 'function scenarioVerdict']) {
    assert.ok(html.includes(fn), `нет ${fn}`);
  }
  // каталог, поиск и подсказки — код самого бэкенда (backend/src/catalog-fallback.js)
  assert.ok(
    html.includes('function autocomplete') && html.includes('function markAll') &&
      html.includes('const WEIGHTS = { name: 3, brand: 2, category: 1, description: 1 };'),
    'код каталога и поиска бэкенда не встроен',
  );
  // цена нанесения — правила калькулятора (с main.py их сверяет imprint-rules.test.ts)
  assert.ok(html.includes('const PRINTING_RULES') && html.includes('function calculateImprintLocal'), 'правила цены нанесения не встроены');
  // расценка строки корзины — по месту (frontend/lib/priced-line.js; саму функцию проверяет priced-line.test.ts)
  assert.ok(html.includes('function pricedLineAt') && html.includes('PRICED_LINE.pricedLineAt('), 'расценка строки корзины не встроена');
  // данные прототипа, каталог технологий и условия доработки — из кода модуля
  assert.ok(html.includes('Ежедневник кожаный'), 'товары прототипа встроены');
  assert.ok(html.includes('ООО «Альянс Трейд»'), 'клиенты прототипа встроены');
  assert.ok(html.includes('proto-dishes-10') && html.includes('c100-base-5'), 'условия rules-prototype встроены');
  assert.ok(html.includes('Шелкография, 1 цвет'), 'каталог технологий встроен');
  assert.ok(html.includes('1. Заказ оформляется с макетом в том виде, в каком он загружен'), 'условия доработки не встроены');
  // маршруты — как у серверного прототипа: /, /search, /catalog/[category], /product/[id], /cart
  for (const route of ['^#\\/search\\?q=', '^#\\/catalog\\/', '^#\\/product\\/', "h === '#/cart'"]) {
    assert.ok(html.includes(route), `нет маршрута ${route}`);
  }
  assert.ok(html.includes('Расчет нанесения логотипа') && html.includes('Добавить в корзину'), 'карточка товара на месте');
  assert.ok(html.includes('Запустить заказ') && html.includes('Сохранить корзину без макета'), 'корзина и выбор из двух вариантов на месте');
  assert.ok(html.includes('data-palette-toggle'));
});

test('демо корзины собирается: автомат сценария и пресеты встроены, меток не осталось', () => {
  const html = buildPage('cart-demo.html');
  assert.ok(html.startsWith('<!DOCTYPE html>'));
  assert.equal(/\/\*__[A-Z]+__\*\//.test(html), false, 'меток сборки не осталось');
  for (const fn of ['function createScenario', 'function scenarioVerdict', 'function saveWithoutLayout', 'function orderWithRevision', 'function issueCleanPermit', 'function completeScenario', 'const imprintsOf']) {
    assert.ok(html.includes(fn), `нет ${fn} — автомат сценария не встроен`);
  }
  assert.ok(html.includes('function analyzePdf') && html.includes('function checkLayout'), 'ядро проверки встроено');
  assert.ok(html.includes('Шелкография, 1 цвет'), 'предустановленные пресеты встроены');
  assert.ok(html.includes('Сохранить корзину без макета') && html.includes('Оформить заказ с доработкой'), 'диалог двух вариантов на месте');
  assert.ok(html.includes('data-palette-toggle'));
});

test('собранный для браузера чекер макетов считает так же, как исходный модуль', async () => {
  const api = await importBundle<{ analyzePdf: Function; checkLayout: Function }>(
    bundleLayout(),
    'analyzePdf, checkLayout',
  );

  const seed = JSON.parse(readFileSync(join(root, 'seed/layout-presets.json'), 'utf8'));
  const sh = seed.presets.find((t: { id: string }) => t.id === 'SH');
  assert.ok(sh, 'пресет SH встроен');

  const facts = await api.analyzePdf(new Uint8Array(makeBadPdf()), inflateSync);
  const bundled = api.checkLayout(facts, sh);
  assert.equal(bundled.ok, false);
  assert.ok(bundled.issues.some((i: { id: string }) => i.id === 'fonts-not-curves'));

  // Те же пункты, что даёт исходный модуль (импорт исходника — из layout/src).
  const { checkLayout: checkSource } = await import('../../layout/src/check.ts');
  const source = checkSource(facts, sh);
  assert.deepEqual(
    bundled.issues.map((i: { id: string }) => i.id).sort(),
    source.issues.map((i) => i.id).sort(),
    'пункты бандла и исходного модуля совпадают',
  );
});
