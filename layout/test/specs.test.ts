// Справочник техтребований — данные, а не код: тест фиксирует форму и полноту каталога
// (все виды нанесения с gifts.ru на месте, уникальность, маппинг методов прототипа).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadSpecs, validateSpecs } from '../src/load.ts';
import type { SpecsCatalog } from '../src/types.ts';

const root = new URL('../..', import.meta.url).pathname;
const catalog: SpecsCatalog = loadSpecs(root);

test('каталог читается и проходит валидацию формы', () => {
  assert.doesNotThrow(() => validateSpecs(catalog));
  assert.ok(catalog.technologies.length >= 30, 'все виды нанесения gifts.ru на месте');
});

test('id уникальны, группы заполнены', () => {
  const ids = new Set<string>();
  for (const t of catalog.technologies) {
    assert.ok(!ids.has(t.id), `дубль id: ${t.id}`);
    ids.add(t.id);
    assert.ok(t.group.length > 0, `${t.id}: группа нужна для группировки в селекторе`);
    assert.ok(t.codes.length > 0, `${t.id}: коды gifts.ru нужны для сверки`);
    assert.ok(t.requirements.colorModels.length > 0);
  }
});

test('методам корзины прототипа назначены ровно по одной технологии', () => {
  const byMethod = new Map<string, string[]>();
  for (const t of catalog.technologies) {
    if (!t.prototypeMethod) continue;
    const list = byMethod.get(t.prototypeMethod) ?? [];
    list.push(t.id);
    byMethod.set(t.prototypeMethod, list);
  }
  for (const method of ['silk', 'laser', 'dtf', 'embroidery']) {
    assert.deepEqual(byMethod.get(method)?.length, 1, `${method}: одна технология`);
  }
  assert.equal(byMethod.get('silk')?.[0], 'SH');
  assert.equal(byMethod.get('embroidery')?.[0], 'I');
});

test('ключевые требования каталога совпадают со страницей gifts.ru', () => {
  const by = (id: string) => catalog.technologies.find((t) => t.id === id);
  assert.equal(by('SH')?.requirements.minLineMm, 0.3, 'шелкография 1 цвет: позитивы от 0,3');
  assert.equal(by('SH')?.requirements.minRasterDensityPct, 20);
  assert.equal(by('T2')?.requirements.minKnockoutMm, 0.5, 'тиснение фольгой: выворотка от 0,5');
  assert.equal(by('T1')?.requirements.guardFieldMm, 18, 'тиснение: поле 18 мм');
  assert.equal(by('I')?.requirements.minLetterHeightMm, 5, 'вышивка: буквы от 5 мм');
  assert.equal(by('IO')?.requirements.minLetterHeightMm, 10, 'объёмная вышивка: буквы от 10 мм');
  assert.equal(by('SB')?.requirements.maxInkSumPct, 330, 'сублимация: сумма красок ≤ 330%');
  assert.equal(by('AR')?.requirements.minRasterDpi, 160, 'тампопечать на шарах: от 160 dpi');
  assert.deepEqual(by('UV')?.requirements.colorModels, ['cmyk', 'cmyk-white']);
  assert.deepEqual(by('DTF')?.requirements.colorModels, ['cmyk-white', 'cmyk']);
  assert.deepEqual(by('LM')?.requirements.colorModels, ['none'], 'лазер: цвет зависит от материала');
  assert.equal(by('RP')?.requirements.guardFieldMm, 2, 'ленты: поле 2 мм');
  assert.equal(by('F1')?.requirements.maxSpotColors, 1, 'флекс: 1 цвет по каталогу');
});

test('общие требования ко всем макетам', () => {
  assert.equal(catalog.common.fileFormat, 'pdf');
  assert.equal(catalog.common.fontsToCurves, true);
  assert.equal(catalog.common.minRasterDpi, 300);
  assert.ok(catalog.common.forbiddenEffects.includes('прозрачность'));
  assert.ok(catalog.common.manualNotes.length > 0);
});
