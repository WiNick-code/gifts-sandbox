// Цена нанесения: JS-копия правил (frontend/lib/imprint-rules.js) не должна разойтись
// с сервисом калькулятора. Эталон — сам calculator/main.py: helpers/imprint-reference.py
// (python3 -I, только стандартная библиотека) берёт из него таблицу PRINTING_RULES
// и строки формулы calculate() и исполняет их на тех же входах, что и копия.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { promisify } from 'node:util';

const run = promisify(execFile);
const root = new URL('../../', import.meta.url);
const hasPython = async (): Promise<boolean> => {
  try {
    await run('python3', ['-I', '-c', 'import sys; print(sys.version_info[0])']);
    return true;
  } catch {
    return false;
  }
};

const CASES: Array<[method: string, quantity: number, colors: number]> = [
  ['silk', 50, 1], ['silk', 100, 1], ['silk', 100, 2], ['silk', 7, 3],
  ['laser', 1, 1], ['laser', 999, 4], ['dtf', 49, 1], ['dtf', 50, 4],
  ['embroidery', 29, 2], ['embroidery', 30, 4], ['embroidery', 1000, 1],
];

test('правила цены нанесения — те же, что в сервисе калькулятора (calculator/main.py)', async (t) => {
  if (!(await hasPython())) return t.skip('нет python3 — сверить с calculator/main.py нечем');

  const reference = JSON.parse(
    (await run('python3', [
      '-I',
      new URL('engine/test/helpers/imprint-reference.py', root).pathname,
      new URL('calculator/main.py', root).pathname,
      JSON.stringify(CASES.map(([method, quantity, colors]) => ({ method, quantity, colors }))),
    ])).stdout,
  );

  // Модуль — ESM-синтаксис в .js без «type»: «module» в манифесте фронтенда (Next так и
  // собирает), поэтому в Node его грузим из data:-URL — тем же кодом, что уходит в сборку.
  const source = readFileSync(new URL('frontend/lib/imprint-rules.js', root), 'utf8');
  const twin = (await import('data:text/javascript;base64,' + Buffer.from(source, 'utf8').toString('base64'))) as any;

  assert.deepEqual(Object.keys(twin.PRINTING_RULES).sort(), Object.keys(reference.rules).sort(), 'набор методов нанесения');
  for (const [method, rules] of Object.entries<any>(reference.rules)) {
    const copy = twin.PRINTING_RULES[method];
    for (const field of ['name', 'min_qty_for_free_setup', 'base_price', 'color_price', 'setup_fee', 'days']) {
      assert.deepEqual(copy[field], rules[field], `${method}.${field}`);
    }
  }
  for (const [i, [method, quantity, colors]] of CASES.entries()) {
    const got = twin.calculateImprintLocal({ productId: 1, method, quantity, colors });
    const want = reference.cases[i];
    assert.equal(got.price_per_unit, want.price_per_unit, `${method} × ${quantity}, цветов ${colors}: за штуку`);
    assert.equal(got.setup_fee, want.setup_fee, `${method} × ${quantity}, цветов ${colors}: приладка`);
    assert.equal(got.total_price, want.total_price, `${method} × ${quantity}, цветов ${colors}: сумма`);
    assert.equal(got.print_method_name, reference.rules[method].name);
    assert.equal(got.production_days, reference.rules[method].days);
  }
});

test('цена нанесения: копия самодостаточна — пороги приладки, крайние значения, неизвестный метод', async () => {
  const source = readFileSync(new URL('frontend/lib/imprint-rules.js', root), 'utf8');
  const twin = (await import('data:text/javascript;base64,' + Buffer.from(source, 'utf8').toString('base64'))) as any;

  // шелкография: 45 ₽ база + 15 ₽ за цвет, приладка 1500 ₽ до 100 шт.
  assert.deepEqual(
    [twin.calculateImprintLocal({ productId: 1, method: 'silk', quantity: 99, colors: 1 }).total_price,
     twin.calculateImprintLocal({ productId: 1, method: 'silk', quantity: 100, colors: 1 }).total_price],
    [60 * 99 + 1500, 60 * 100],
  );
  // тираж и цвета приводятся к допустимым: 0 → 1 штука, 9 цветов → 4
  assert.equal(twin.calculateImprintLocal({ productId: 1, method: 'embroidery', quantity: 0, colors: 9 }).quantity, 1);
  assert.equal(twin.calculateImprintLocal({ productId: 1, method: 'embroidery', quantity: 0, colors: 9 }).price_per_unit, 250 + 30 * 4);
  assert.throws(() => twin.calculateImprintLocal({ productId: 1, method: 'unknown', quantity: 10, colors: 1 }), /Неизвестный метод/);
  assert.deepEqual(twin.IMPRINT_METHODS, ['silk', 'laser', 'dtf', 'embroidery']);
});
