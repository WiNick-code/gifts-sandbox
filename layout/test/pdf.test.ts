// Тесты парсера и анализатора PDF: синтетические файлы из make-pdf.ts должны давать
// предсказуемые факты. Это спецификация того, что именно анализатор видит в макете.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inflateSync } from 'node:zlib';
import { analyzePdf } from '../src/analyze.ts';
import type { Inflate } from '../src/types.ts';
import {
  makeBadPdf,
  makeEncryptedPdf,
  makeGoodPdf,
  makeHiddenLayersPdf,
  makeImageDpiPdf,
  makeMultiPagePdf,
} from './make-pdf.ts';

const inflate: Inflate = (data) => inflateSync(data);

test('векторный макет в кривых: Pantone, без шрифтов, без прозрачности', async () => {
  const facts = await analyzePdf(new Uint8Array(makeGoodPdf()), inflate);
  assert.equal(facts.ok, true);
  assert.equal(facts.pageCount, 1);
  assert.equal(facts.fonts.length, 0, 'шрифтов быть не должно');
  assert.ok(facts.colorSpaces.includes('Separation'), 'залит плашечный цвет');
  assert.deepEqual(facts.spotColorNames, ['Pantone 285 C']);
  assert.equal(facts.hasTransparency, false);
  assert.equal(facts.hasGradients, false);
  assert.equal(facts.hasHiddenLayers, false);
  // линия 1 pt ≈ 0,353 мм
  assert.ok(facts.minLineWidthMm != null && Math.abs(facts.minLineWidthMm - 0.3528) < 0.01);
  // заливка 100% — плотность не ниже порога
  assert.equal(facts.minFillDensityPct, 100);
  // контент в 50 pt (≈17,6 мм) от края
  assert.ok(facts.minMarginMm != null && facts.minMarginMm > 17 && facts.minMarginMm < 18);
  assert.equal(facts.images.length, 0);
});

test('плохой макет: шрифты, RGB, тонкие линии, 72 dpi, прозрачность, градиент', async () => {
  const facts = await analyzePdf(new Uint8Array(makeBadPdf()), inflate);
  assert.equal(facts.ok, true);
  assert.equal(facts.fonts.length, 1);
  assert.equal(facts.fonts[0].name, 'Helvetica');
  assert.equal(facts.fonts[0].subtype, 'Type1');
  assert.ok(facts.colorSpaces.includes('DeviceRGB'));
  assert.equal(facts.hasTransparency, true, 'ca 0.5 — прозрачность');
  assert.equal(facts.hasGradients, true, 'оператор sh — градиент');
  // линия 0,2 pt ≈ 0,071 мм
  assert.ok(facts.minLineWidthMm != null && Math.abs(facts.minLineWidthMm - 0.0706) < 0.005);
  // текст 8 pt ≈ 2,82 мм
  assert.ok(facts.minTextHeightMm != null && Math.abs(facts.minTextHeightMm - 2.822) < 0.05);
  // картинка 100 px на 100 pt → 72 dpi
  assert.equal(facts.images.length, 1);
  assert.ok(facts.images[0].dpi != null && Math.abs(facts.images[0].dpi - 72) < 1);
  assert.equal(facts.images[0].colorSpace, 'DeviceRGB');
});

test('скрытые слои: OCProperties с OFF', async () => {
  const facts = await analyzePdf(new Uint8Array(makeHiddenLayersPdf()), inflate);
  assert.equal(facts.ok, true);
  assert.equal(facts.hasOptionalContent, true);
  assert.equal(facts.hasHiddenLayers, true);
});

test('зашифрованный PDF помечается, содержимое не разбирается', async () => {
  const facts = await analyzePdf(new Uint8Array(makeEncryptedPdf()), inflate);
  assert.equal(facts.ok, true);
  assert.equal(facts.encrypted, true);
  assert.ok(facts.warnings.some((w) => w.includes('зашифрован')));
});

test('не-PDF файл: ok=false с причиной', async () => {
  const facts = await analyzePdf(new Uint8Array(Buffer.from('это не pdf, извините', 'utf8')), inflate);
  assert.equal(facts.ok, false);
  assert.ok(facts.parseError?.includes('%PDF'));
});

test('многостраничный PDF: все страницы в фактах', async () => {
  const facts = await analyzePdf(new Uint8Array(makeMultiPagePdf(3)), inflate);
  assert.equal(facts.ok, true);
  assert.equal(facts.pageCount, 3);
  // контент на третьей странице ближе к краю (52 < 54 от левого края) — поле по минимуму
  assert.ok(facts.minMarginMm != null);
});

test('dpi картинки считается по матрице размещения', async () => {
  const ok300 = await analyzePdf(new Uint8Array(makeImageDpiPdf(300)), inflate);
  assert.equal(ok300.images.length, 1);
  assert.ok(ok300.images[0].dpi != null && ok300.images[0].dpi >= 299 && ok300.images[0].dpi <= 301);
  const low = await analyzePdf(new Uint8Array(makeImageDpiPdf(150)), inflate);
  assert.ok(low.images[0].dpi != null && low.images[0].dpi >= 149 && low.images[0].dpi <= 151);
});
