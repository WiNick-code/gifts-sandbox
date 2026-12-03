// Проверка — исполняемая спецификация: какой факт при каком требовании даёт какой пункт.
// «Прошел проверку» = нет пунктов severity='error'; оценки — warning, технолог — manual.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inflateSync } from 'node:zlib';
import { analyzePdf } from '../src/analyze.ts';
import { checkLayout, specFingerprint } from '../src/check.ts';
import { loadSpecs } from '../src/load.ts';
import type { CommonSpec, LayoutFacts, LayoutSpec } from '../src/types.ts';
import { makeBadPdf, makeGoodPdf } from './make-pdf.ts';

// Факты «файл не читается»: остальные поля неважны — проверка останавливается на этом.
const unreadable = (msg: string): LayoutFacts => ({
  ok: false,
  parseError: msg,
  encrypted: false,
  pageCount: 0,
  fonts: [],
  images: [],
  colorSpaces: [],
  spotColorNames: [],
  hasTransparency: false,
  hasGradients: false,
  hasHiddenLayers: false,
  hasOptionalContent: false,
  minLineWidthMm: null,
  minTextHeightMm: null,
  minFillDensityPct: null,
  maxInkSumPct: null,
  minMarginMm: null,
  warnings: [],
});

const root = new URL('../..', import.meta.url).pathname;
const catalog = loadSpecs(root);
const spec = (id: string): LayoutSpec => {
  const s = catalog.technologies.find((t) => t.id === id);
  if (!s) throw new Error(`нет технологии ${id}`);
  return s;
};
const common: CommonSpec = catalog.common;

const ids = (issues: Array<{ id: string }>): string[] => issues.map((i) => i.id);
const bySeverity = (issues: Array<{ id: string; severity: string }>, sev: string) =>
  issues.filter((i) => i.severity === sev).map((i) => i.id);

test('макет в кривых проходит шелкографию: только пункты «проверит технолог»', async () => {
  const facts = await analyzePdf(new Uint8Array(makeGoodPdf()), inflateSync);
  const { ok, issues } = checkLayout(facts, spec('SH'), common);
  assert.equal(ok, true);
  assert.equal(bySeverity(issues, 'error').length, 0);
  assert.equal(bySeverity(issues, 'warning').length, 0);
  // формулировки ТТ, которые проверяет технолог, присутствуют всегда
  assert.ok(bySeverity(issues, 'manual').length >= 2);
});

test('плохой макет против шелкографии: конкретные несоответствия по пунктам', async () => {
  const facts = await analyzePdf(new Uint8Array(makeBadPdf()), inflateSync);
  const { ok, issues } = checkLayout(facts, spec('SH'), common);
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
  const { ok, issues } = checkLayout(facts, spec('I'), common);
  assert.equal(ok, false);
  const errors = bySeverity(issues, 'error');
  assert.ok(errors.includes('small-text'), '8 pt ≈ 2,8 мм < 5 мм');
  assert.ok(errors.includes('thin-lines'), '0,07 мм < 1 мм');
});

test('требования разные: один и тот же макет проходит SH (0,3 мм), но не DTF (0,6 мм)', async () => {
  const facts = await analyzePdf(new Uint8Array(makeGoodPdf()), inflateSync);
  assert.equal(checkLayout(facts, spec('SH'), common).ok, true);
  const dtf = checkLayout(facts, spec('DTF'), common);
  assert.equal(dtf.ok, false, 'линия 0,35 мм тоньше 0,6 мм DTF');
  assert.ok(ids(dtf.issues).includes('thin-lines'));
});

test('лазер не нормирует цвет: RGB не несоответствие', async () => {
  const facts = await analyzePdf(new Uint8Array(makeBadPdf()), inflateSync);
  const { issues } = checkLayout(facts, spec('LM'), common);
  assert.ok(!ids(issues).includes('rgb-not-allowed'), 'цвет зависит от материала');
  assert.ok(!ids(issues).includes('cmyk-not-allowed'));
  // но шрифты и прозрачность остаются общими нарушениями
  assert.ok(ids(issues).includes('fonts-not-curves'));
});

test('охранное поле тиснения (18 мм) — оценка: предупреждение, не блокирует', async () => {
  const facts = await analyzePdf(new Uint8Array(makeGoodPdf()), inflateSync);
  // контент в ≈17,6 мм от края — для тиснения с полем 18 мм это предупреждение
  const { ok, issues } = checkLayout(facts, spec('T1'), common);
  assert.equal(ok, true, 'оценки не блокируют заказ');
  assert.ok(bySeverity(issues, 'warning').includes('guard-field'));
  const g = issues.find((i) => i.id === 'guard-field');
  assert.equal(g?.expected, 'не менее 18 мм');
});

test('файл, который не распарсен, даёт единственный пункт «не читается»', async () => {
  const { ok, issues } = checkLayout(
    unreadable('Файл не похож на PDF: нет заголовка %PDF'),
    spec('SH'),
    common,
  );
  assert.equal(ok, false);
  assert.deepEqual(ids(issues), ['pdf-unreadable']);
});

test('отпечаток ТТ: стабильный для одной спецификации, меняется при правке требований', () => {
  const s = spec('SH');
  assert.equal(specFingerprint(s, common), specFingerprint(s, common));
  const changed: LayoutSpec = { ...s, requirements: { ...s.requirements, minLineMm: 0.4 } };
  assert.notEqual(specFingerprint(s, common), specFingerprint(changed, common));
});
