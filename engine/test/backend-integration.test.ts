// Интеграция движка с бэкендом прототипа: каталог, расчёт, заказы, состояние акций.
// Проверяем слой backend/src/engine.js — те же данные и правила, что получит Express.
// Без PostgreSQL (iMac) движок работает на JSON-фолбэке с идентичными данными;
// маппинг строк БД → карточки движка проверяем отдельно (catalogFromDb.toProduct/toCustomer).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const require = createRequire(import.meta.url);
const root = path.resolve(fileURLToPath(new URL('../../', import.meta.url)));
process.chdir(root); // engine.js резолвит пути от корня репозитория

const { makeEngine, catalogFromDb } = require('../../backend/src/engine.js');

// Без pool — файловый источник (локальный запуск без Docker)
const engine = makeEngine(null);
await engine.loadFromDb();

const price = (customer: string, sku: string, qty: number, date: string) =>
  engine.priceCart(customer, [{ sku, qty }], date);

test('каталог прототипа: 40 товаров, sku P-001..P-040, себестоимость на месте', async () => {
  assert.equal(engine.catalog.products.size, 40);
  const p1 = engine.catalog.products.get('P-001');
  assert.equal(p1.name, 'Ежедневник кожаный');
  assert.equal(p1.listPrice, 2500);
  assert.ok(p1.cost > 0 && p1.cost < p1.listPrice, 'cost = 65% цены при генерации');
  assert.equal(p1.attributes['Бренд'], 'Moleskine');
  assert.equal(engine.source, 'files', 'без БД — файловый фолбэк');
});

test('соответствие id БД ↔ sku движка детерминировано', async () => {
  assert.equal(engine.skuById.get('1'), 'P-001');
  assert.equal(engine.skuById.get('40'), 'P-040');
  assert.equal(engine.idBySku.get('P-012'), 12);
});

test('расчёт корзины без клиента-договора: прайс + акция на посуду −10%', async () => {
  // Кружка керамическая P-011: прайс 350, акция «Посуда −10%» → 315
  const priced = await price('C-101', 'P-011', 100, '2026-12-01');
  assert.equal(priced.lines[0].unitPrice, 315);
  assert.equal(priced.lines[0].applied.termId, 'proto-dishes-10');
});

test('договор против акции: у C-100 на посуде акция −10% глубже договора −7%', async () => {
  const priced = await price('C-100', 'P-011', 10, '2026-12-01');
  assert.equal(priced.lines[0].unitPrice, 315);
  assert.equal(priced.lines[0].applied.source, 'promo');
  // а на остальном ассортименте у C-100 действует базовая −5%
  const other = await price('C-100', 'P-001', 1, '2026-12-01');
  assert.equal(other.lines[0].unitPrice, 2375); // 2500 − 5%
  assert.equal(other.lines[0].applied.source, 'contract');
});

test('порог количества: электроника −15% от 100 шт.', async () => {
  const few = await price('C-101', 'P-003', 50, '2026-12-01'); // флешка 1200
  assert.equal(few.lines[0].unitPrice, 1200);
  assert.ok(few.lines[0].candidates.some((c: { termId: string; status: string }) => c.termId === 'proto-electronics-volume' && c.status === 'not_eligible'));
  const many = await price('C-101', 'P-003', 100, '2026-12-01');
  assert.equal(many.lines[0].unitPrice, 1020); // −15%
});

test('агентская акция поверх договора: корпоративные подарки у C-102', async () => {
  // Антистресс P-033 (250): договор −8% = 230, акция агентам −7% поверх = 213.9
  const priced = await price('C-102', 'P-033', 100, '2026-12-01');
  assert.equal(priced.lines[0].unitPrice, 213.9);
  assert.equal(priced.lines[0].applied.termId, 'proto-agency-gifts');
});

test('запуск заказа: предоплата, отсрочка, кредитный лимит', async () => {
  const lines = [{ sku: 'P-001', qty: 10 }]; // 25 000 − 5% = 23 750 у C-100
  const prepay = await engine.launchOrder('C-100', lines, '2026-12-01');
  assert.equal(prepay.status, 'awaiting_prepayment');
  const deferral = await engine.launchOrder('C-101', lines, '2026-12-01');
  assert.equal(deferral.status, 'launched');
  assert.equal(deferral.total, 25000); // у C-101 нет договора — прайс
  const blocked = await engine.launchOrder('C-102', [{ sku: 'P-025', qty: 40 }], '2026-12-01', { outstandingDebt: 700000 });
  // Чемодан 8500 × 40 = 340 000 − 8% = 312 800; + долг 700 000 > лимита 800 000
  assert.equal(blocked.status, 'blocked_credit_limit');
});

test('ручное отключение акции действует на расчёт и переживает повторное включение', async () => {
  await engine.setPromoEnabled('proto-dishes-10', false);
  const priced = await price('C-101', 'P-011', 100, '2026-12-01');
  assert.equal(priced.lines[0].unitPrice, 350); // акция выключена — прайс
  const rejected = priced.lines[0].candidates.find((c: { termId: string }) => c.termId === 'proto-dishes-10');
  assert.ok(rejected.reason.includes('отключена администратором'));
  assert.ok((await engine.getDisabled()).includes('proto-dishes-10'), 'состояние читается');

  await engine.setPromoEnabled('proto-dishes-10', true);
  const back = await price('C-101', 'P-011', 100, '2026-12-01');
  assert.equal(back.lines[0].unitPrice, 315); // повторное включение — как было
  assert.deepEqual(await engine.getDisabled(), []);
});

test('архивная акция прототипа не действует: зонты −12% завершилась 15.11', async () => {
  const priced = await price('C-101', 'P-005', 10, '2026-12-01'); // зонт 1500
  assert.equal(priced.lines[0].unitPrice, 1500);
});

test('правила прототипа валидны: 7 условий (4 акции + 3 договора)', () => {
  assert.equal(engine.catalog.terms.length, 7);
});

test('маппинг строк БД → карточки движка (catalogFromDb): поля и типы', () => {
  const c = catalogFromDb({ query: async () => ({ rows: [] }) }); // пул-заглушка
  const product = c.toProduct({
    id: 11, sku: 'P-011', name: 'Кружка керамическая', description: 'Кружка с логотипом',
    category: 'Посуда', brand: 'Pasabahce', price: '350.00', cost: '227.50',
  });
  assert.equal(product.sku, 'P-011');
  assert.equal(product.listPrice, 350, 'DECIMAL из pg приходит строкой — приводим к числу');
  assert.equal(product.cost, 227.5);
  assert.equal(product.attributes['Бренд'], 'Pasabahce');
  assert.equal(product.productId, 11);

  const prepay = c.toCustomer({ id: 'C-100', name: 'ООО «Альянс Трейд»', segment: 'reseller', payment_type: 'prepay' });
  assert.deepEqual(prepay.payment, { type: 'prepay' });
  const limit = c.toCustomer({
    id: 'C-102', name: 'АО «Медиа Групп»', segment: 'agency',
    payment_type: 'deferral_limit', payment_days: '30', payment_limit: '800000.00',
  });
  assert.deepEqual(limit.payment, { type: 'deferral_limit', days: 30, limit: 800000 });
});
