// Проверка — исполняемая спецификация: какой факт при каком параметре пресета даёт
// какой пункт. «Прошел проверку» = нет пунктов severity='error'; оценки — warning,
// технолог — manual. Состав проверки задаёт пресет, а не код.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inflateSync } from 'node:zlib';
import { analyzePdf } from '../src/analyze.ts';
import { checkLayout } from '../src/check.ts';
import { loadPresets } from '../src/load.ts';
import type { LayoutFacts, LayoutPreset } from '../src/types.ts';
import { makeFacts } from './facts.ts';
import { makeBadPdf, makeGoodPdf } from './make-pdf.ts';

const root = new URL('../..', import.meta.url).pathname;
const seed = loadPresets(root);
const preset = (id: string): LayoutPreset => {
  const p = seed.presets.find((x) => x.id === id);
  if (!p) throw new Error(`нет пресета ${id}`);
  return p;
};
// Пресет без одного параметра: «администратор убрал требование из пресета».
const without = (p: LayoutPreset, key: string): LayoutPreset => ({
  ...p,
  parameters: p.parameters.filter((x) => x.key !== key),
});

const ids = (issues: Array<{ id: string }>): string[] => issues.map((i) => i.id);
const bySeverity = (issues: Array<{ id: string; severity: string }>, sev: string) =>
  issues.filter((i) => i.severity === sev).map((i) => i.id);

test('макет в кривых проходит шелкографию: только пункты «проверит технолог»', async () => {
  const facts = await analyzePdf(new Uint8Array(makeGoodPdf()), inflateSync);
  const { ok, issues } = checkLayout(facts, preset('SH'));
  assert.equal(ok, true);
  assert.equal(bySeverity(issues, 'error').length, 0);
  assert.equal(bySeverity(issues, 'warning').length, 0);
  // формулировки ТТ, которые проверяет технолог, присутствуют всегда
  assert.ok(bySeverity(issues, 'manual').length >= 2);
});

test('плохой макет против шелкографии: конкретные несоответствия по пунктам', async () => {
  const facts = await analyzePdf(new Uint8Array(makeBadPdf()), inflateSync);
  const { ok, issues } = checkLayout(facts, preset('SH'));
  assert.equal(ok, false);
  const errors = bySeverity(issues, 'error');
  assert.ok(errors.includes('fonts-not-curves'), 'шрифты не в кривых');
  assert.ok(errors.includes('rgb-not-allowed'), 'RGB запрещён');
  assert.ok(errors.includes('thin-lines'), 'линия 0,07 мм < 0,3 мм');
  assert.ok(errors.includes('low-dpi'), '72 dpi < 300');
  assert.ok(errors.includes('transparency'), 'прозрачность запрещена');
  assert.ok(errors.includes('gradients'), 'градиент запрещён');
  // у пунктов есть ожидание и факт
  const thin = issues.find((i) => i.id === 'thin-lines');
  assert.equal(thin?.expected, 'не менее 0,3 мм');
  assert.ok(thin?.actual?.startsWith('0,0'));
});

test('тот же плохой макет против вышивки: добавляется мелкий текст', async () => {
  const facts = await analyzePdf(new Uint8Array(makeBadPdf()), inflateSync);
  const { ok, issues } = checkLayout(facts, preset('I'));
  assert.equal(ok, false);
  const errors = bySeverity(issues, 'error');
  assert.ok(errors.includes('small-text'), '8 pt ≈ 2,8 мм < 5 мм');
  assert.ok(errors.includes('thin-lines'), '0,07 мм < 1 мм');
});

test('требования разные: один и тот же макет проходит SH (0,3 мм), но не DTF (0,6 мм)', async () => {
  const facts = await analyzePdf(new Uint8Array(makeGoodPdf()), inflateSync);
  assert.equal(checkLayout(facts, preset('SH')).ok, true);
  const dtf = checkLayout(facts, preset('DTF'));
  assert.equal(dtf.ok, false, 'линия 0,35 мм тоньше 0,6 мм DTF');
  assert.ok(ids(dtf.issues).includes('thin-lines'));
});

test('лазер не нормирует цвет: RGB не несоответствие', async () => {
  const facts = await analyzePdf(new Uint8Array(makeBadPdf()), inflateSync);
  const { issues } = checkLayout(facts, preset('LM'));
  assert.ok(!ids(issues).includes('rgb-not-allowed'), 'цвет зависит от материала');
  assert.ok(!ids(issues).includes('cmyk-not-allowed'));
  // но шрифты и прозрачность остаются общими нарушениями
  assert.ok(ids(issues).includes('fonts-not-curves'));
});

test('охранное поле тиснения (18 мм) — оценка: предупреждение, не блокирует', async () => {
  const facts = await analyzePdf(new Uint8Array(makeGoodPdf()), inflateSync);
  // контент в ≈17,6 мм от края — для тиснения с полем 18 мм это предупреждение
  const { ok, issues } = checkLayout(facts, preset('T1'));
  assert.equal(ok, true, 'оценки не блокируют заказ');
  assert.ok(bySeverity(issues, 'warning').includes('guard-field'));
  const g = issues.find((i) => i.id === 'guard-field');
  assert.equal(g?.expected, 'не менее 18 мм');
});

test('файл, который не распарсен, даёт единственный пункт «не читается»', () => {
  const { ok, issues } = checkLayout(
    makeFacts({ ok: false, parseError: 'Файл не похож на PDF: нет заголовка %PDF' }),
    preset('SH'),
  );
  assert.equal(ok, false);
  assert.deepEqual(ids(issues), ['pdf-unreadable']);
});

test('зашифрованный файл — несоответствие независимо от пресета', () => {
  const { ok, issues } = checkLayout(makeFacts({ encrypted: true }), preset('SH'));
  assert.equal(ok, false);
  assert.ok(ids(issues).includes('encrypted'));
});

test('состав проверки задаёт пресет: убрали параметр — требования нет', () => {
  const facts = makeFacts({
    fonts: [{ name: 'Helvetica', subtype: 'Type1' }],
    hasGradients: true,
    colorSpaces: ['DeviceRGB'],
  });
  const full = checkLayout(facts, preset('SH'));
  assert.ok(bySeverity(full.issues, 'error').includes('fonts-not-curves'));
  const relaxed = without(without(without(preset('SH'), 'fonts-to-curves'), 'no-gradients'), 'color-model');
  const { ok, issues } = checkLayout(facts, relaxed);
  assert.equal(ok, true, 'без этих параметров макет не блокируется');
  assert.ok(!ids(issues).includes('fonts-not-curves'));
  assert.ok(!ids(issues).includes('gradients'));
  assert.ok(!ids(issues).includes('rgb-not-allowed'));
});

test('значение параметра — порог: 0,3 мм проходит, 0,4 мм нет', () => {
  const facts = makeFacts({ minLineWidthMm: 0.35 });
  const withLine = (value: number): LayoutPreset => ({
    id: 'test-line',
    name: 'Тест',
    group: 'Тест',
    parameters: [{ key: 'min-line', value }],
  });
  assert.equal(checkLayout(facts, withLine(0.3)).ok, true);
  assert.equal(checkLayout(facts, withLine(0.4)).ok, false);
});

test('строгость параметра в пресете: охранное поле можно сделать блокирующим', () => {
  const facts = makeFacts({ minMarginMm: 5 });
  const p = preset('T1');
  assert.equal(checkLayout(facts, p).ok, true, 'по умолчанию оценка — предупреждение');
  const strict: LayoutPreset = {
    ...p,
    parameters: p.parameters.map((x) => (x.key === 'min-guard-field' ? { ...x, severity: 'error' } : x)),
  };
  const { ok, issues } = checkLayout(facts, strict);
  assert.equal(ok, false);
  assert.equal(issues.find((i) => i.id === 'guard-field')?.severity, 'error');
});

test('неизвестный параметр проверка пропускает — его отсекает валидация пресета', () => {
  const broken = { ...preset('SH'), parameters: [...preset('SH').parameters, { key: 'no-such-param', value: 1 }] };
  assert.deepEqual(checkLayout(makeFacts(), broken), checkLayout(makeFacts(), preset('SH')));
});

test('пункт указывает на параметр пресета, из которого вырос', async () => {
  const facts = await analyzePdf(new Uint8Array(makeBadPdf()), inflateSync);
  const { issues } = checkLayout(facts, preset('SH'));
  assert.equal(issues.find((i) => i.id === 'low-dpi')?.parameter, 'min-raster-dpi');
  assert.equal(issues.find((i) => i.id === 'rgb-not-allowed')?.parameter, 'color-model');
});
