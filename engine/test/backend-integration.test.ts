// Интеграция движка с бэкендом прототипа: каталог из данных прототипа, роуты расчёта.
// Проверяем слой backend/src/engine.js — те же данные и правила, что получит Express.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const require = createRequire(import.meta.url);
const root = path.resolve(fileURLToPath(new URL('../../', import.meta.url)));
process.chdir(root); // engine.js резолвит пути от корня репозитория

const engine = require('../../backend/src/engine.js');

const fmtError = (e) => e.message;

test('каталог прототипа: 40 товаров, sku P-001..P-040, себестоимость на месте', () => {
  assert.equal(engine.catalog.products.size, 40);
  const p1 = engine.catalog.products.get('P-001');
  assert.equal(p1.name, 'Ежедневник кожаный');
  assert.equal(p1.listPrice, 2500);
  assert.ok(p1.cost > 0 && p1.cost < p1.listPrice, 'cost = 65% цены при генерации');
  assert.equal(p1.attributes['Бренд'], 'Moleskine');
});

test('соответствие id БД ↔ sku движка детерминировано', () => {
  assert.equal(engine.skuById.get('1'), 'P-001');
  assert.equal(engine.skuById.get('40'), 'P-040');
  assert.equal(engine.idBySku.get('P-012'), 12);
});

test('расчёт корзины без клиента-договора: прайс + акция на посуду −10%', () => {
  // Кружка керамическая P-011: прайс 350, акция «Посуда −10%» → 315
  const priced = engine.priceCart('C-101', [{ sku: 'P-011', qty: 100 }], '2026-12-01');
  assert.equal(priced.lines[0].unitPrice, 315);
  assert.equal(priced.lines[0].applied.termId, 'proto-dishes-10');
});

test('договор точнее акции: посуда −7% (ДС) у C-100 выигрывает у акции −10%... нет, акция глубже', () => {
  // Кружка P-011 у C-100: акция −10% = 315, договор −7% = 325.5 → акция глубже.
  const priced = engine.priceCart('C-100', [{ sku: 'P-011', qty: 10 }], '2026-12-01');
  assert.equal(priced.lines[0].unitPrice, 315);
  assert.equal(priced.lines[0].applied.source, 'promo');
  // а на остальном ассортименте у C-100 действует базовая −5%
  const other = engine.priceCart('C-100', [{ sku: 'P-001', qty: 1 }], '2026-12-01');
  assert.equal(other.lines[0].unitPrice, 2375); // 2500 − 5%
  assert.equal(other.lines[0].applied.source, 'contract');
});

test('порог количества: электроника −15% от 100 шт.', () => {
  const few = engine.priceCart('C-101', [{ sku: 'P-003', qty: 50 }], '2026-12-01'); // флешка 1200
  assert.equal(few.lines[0].unitPrice, 1200);
  assert.ok(few.lines[0].candidates.some((c) => c.termId === 'proto-electronics-volume' && c.status === 'not_eligible'));
  const many = engine.priceCart('C-101', [{ sku: 'P-003', qty: 100 }], '2026-12-01');
  assert.equal(many.lines[0].unitPrice, 1020); // −15%
});

test('агентская акция поверх договора: корпоративные подарки у C-102', () => {
  // Антистресс P-033 (250): договор −8% = 230, акция агентам −7% поверх = 213.9
  const priced = engine.priceCart('C-102', [{ sku: 'P-033', qty: 100 }], '2026-12-01');
  assert.equal(priced.lines[0].unitPrice, 213.9);
  assert.equal(priced.lines[0].applied.termId, 'proto-agency-gifts');
});

test('запуск заказа: предоплата, отсрочка, кредитный лимит', () => {
  const lines = [{ sku: 'P-001', qty: 10 }]; // 25 000 − 5% = 23 750 у C-100
  const prepay = engine.launchOrder('C-100', lines, '2026-12-01');
  assert.equal(prepay.status, 'awaiting_prepayment');
  const deferral = engine.launchOrder('C-101', lines, '2026-12-01');
  assert.equal(deferral.status, 'launched');
  assert.equal(deferral.total, 25000); // у C-101 нет договора — прайс
  const blocked = engine.launchOrder('C-102', [{ sku: 'P-025', qty: 40 }], '2026-12-01', { outstandingDebt: 700000 });
  // Чемодан 8500 × 40 = 340 000 − 8% = 312 800; + долг 700 000 > лимита 800 000
  assert.equal(blocked.status, 'blocked_credit_limit');
});

test('ручное отключение акции действует на расчёт', () => {
  engine.setPromoEnabled('proto-dishes-10', false);
  const priced = engine.priceCart('C-101', [{ sku: 'P-011', qty: 100 }], '2026-12-01');
  assert.equal(priced.lines[0].unitPrice, 350); // акция выключена — прайс
  const rejected = priced.lines[0].candidates.find((c) => c.termId === 'proto-dishes-10');
  assert.ok(rejected.reason.includes('отключена администратором'));
  engine.setPromoEnabled('proto-dishes-10', true);
  const back = engine.priceCart('C-101', [{ sku: 'P-011', qty: 100 }], '2026-12-01');
  assert.equal(back.lines[0].unitPrice, 315); // повторное включение — как было
});

test('архивная акция прототипа не действует: зонты −12% завершилась 15.11', () => {
  const priced = engine.priceCart('C-101', [{ sku: 'P-005', qty: 10 }], '2026-12-01'); // зонт 1500
  assert.equal(priced.lines[0].unitPrice, 1500);
});

test('правила прототипа валидны (стартовая проверка engine.js не бросает)', () => {
  // loadPrototypeCatalog бросает при ошибках валидации — дошли сюда, значит правила чистые.
  // 7 условий: 4 акции + 3 договорных.
  assert.equal(engine.catalog.terms.length, 7);
});
