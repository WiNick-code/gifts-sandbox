// Расценка строки корзины — общая для сайта (frontend/pages/cart.js) и статичной страницы
// (frontend/lib/priced-line.js): движок отвечает строками в порядке отправки, поэтому строка
// узнаёт свою расценку по месту. Регресс: один товар двумя строками с разным тиражом — второй
// строке показывалась сумма первой (нашлось при проверке стенда на PostgreSQL 9.12.2026).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../../frontend/lib/priced-line.js', import.meta.url), 'utf8');
// ESM-синтаксис в .js без «type» в манифесте фронтенда — в Node грузим из data:-URL
const load = async (): Promise<any> =>
  (await import('data:text/javascript;base64,' + Buffer.from(source, 'utf8').toString('base64'))).pricedLineAt;

// Ответ POST /api/cart/price на корзину «кружка ×50, кружка ×100»: те же 315 ₽/шт., разные суммы
const priced = {
  total: 47250,
  savings: 5250,
  lines: [
    { product_id: 11, sku: 'P-011', qty: 50, unitPrice: 315, total: 15750 },
    { product_id: 11, sku: 'P-011', qty: 100, unitPrice: 315, total: 31500 },
  ],
};
const mug50 = { product_id: 11, quantity: 50 };
const mug100 = { product_id: 11, quantity: 100 };

test('расценка строки: один товар двумя строками с разным тиражом — у каждой своя сумма', async () => {
  const pricedLineAt = await load();
  assert.equal(pricedLineAt(priced, 0, mug50).total, 15750);
  assert.equal(pricedLineAt(priced, 1, mug100).total, 31500, 'второй строке — её сумма, а не первой');
});

test('расценка строки: id и тираж сравниваются как числа, строка на месте чужая или расценки нет — null', async () => {
  const pricedLineAt = await load();
  assert.equal(pricedLineAt(priced, 0, { product_id: '11', quantity: '50' })?.total, 15750);
  // корзина изменилась, расценка ещё прежняя: на месте другая позиция
  assert.equal(pricedLineAt(priced, 0, { product_id: 11, quantity: 100 }), null);
  assert.equal(pricedLineAt(priced, 1, { product_id: 12, quantity: 100 }), null);
  // строк стало больше, чем в расценке; расценки ещё нет
  assert.equal(pricedLineAt(priced, 2, mug100), null);
  assert.equal(pricedLineAt(null, 0, mug50), null);
  assert.equal(pricedLineAt(undefined, 0, mug50), null);
});
