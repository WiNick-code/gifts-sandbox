// Предустановленные пресеты и работа с пресетом как с данными. Тест фиксирует
// полноту сида (все виды нанесения gifts.ru на месте, ключевые требования совпадают
// со страницей gifts.ru), валидацию, отпечаток и расхождение версий.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadPresets, validateSeed } from '../src/load.ts';
import {
  PRESET_ID_RE,
  baseParameters,
  describeParameter,
  diffParameters,
  presetFingerprint,
  validatePreset,
} from '../src/preset.ts';
import { PARAMS_BY_KEY } from '../src/params.ts';
import type { PresetParameter } from '../src/types.ts';

const root = new URL('../..', import.meta.url).pathname;
const seed = loadPresets(root);
const by = (id: string) => seed.presets.find((p) => p.id === id);
const param = (id: string, key: string): PresetParameter | undefined =>
  by(id)?.parameters.find((p) => p.key === key);

test('сид читается и проходит валидацию', () => {
  assert.doesNotThrow(() => validateSeed(seed));
  assert.ok(seed.presets.length >= 30, 'все виды нанесения gifts.ru на месте');
});

test('id уникальны, группы и коды заполнены, параметры — из реестра', () => {
  const ids = new Set<string>();
  for (const p of seed.presets) {
    assert.ok(!ids.has(p.id), `дубль id: ${p.id}`);
    ids.add(p.id);
    assert.match(p.id, PRESET_ID_RE);
    assert.ok(p.group.length > 0, `${p.id}: группа нужна для группировки в селекторе`);
    assert.ok(p.codes && p.codes.length > 0, `${p.id}: коды gifts.ru нужны для сверки`);
    assert.ok(p.parameters.length > 0, `${p.id}: пресет без параметров ничего не проверяет`);
    for (const x of p.parameters) {
      assert.ok(PARAMS_BY_KEY.has(x.key), `${p.id}: неизвестный параметр ${x.key}`);
    }
  }
});

test('общие требования gifts.ru входят в каждый предустановленный пресет', () => {
  for (const p of seed.presets) {
    for (const key of ['fonts-to-curves', 'no-transparency', 'no-gradients', 'no-hidden-layers', 'color-model']) {
      assert.ok(param(p.id, key), `${p.id}: нет общего параметра ${key}`);
    }
  }
  // растр от 300 dpi везде, кроме тампопечати на шарах (160)
  for (const p of seed.presets) {
    assert.equal(param(p.id, 'min-raster-dpi')?.value, p.id === 'AR' ? 160 : 300, p.id);
  }
});

test('методам калькулятора прототипа назначены ровно по одному пресету', () => {
  const byMethod = new Map<string, string[]>();
  for (const p of seed.presets) {
    if (!p.prototypeMethod) continue;
    const list = byMethod.get(p.prototypeMethod) ?? [];
    list.push(p.id);
    byMethod.set(p.prototypeMethod, list);
  }
  for (const method of ['silk', 'laser', 'dtf', 'embroidery']) {
    assert.equal(byMethod.get(method)?.length, 1, `${method}: один пресет`);
  }
  assert.equal(byMethod.get('silk')?.[0], 'SH');
  assert.equal(byMethod.get('embroidery')?.[0], 'I');
});

test('ключевые требования сида совпадают со страницей gifts.ru', () => {
  assert.equal(param('SH', 'min-line')?.value, 0.3, 'шелкография 1 цвет: позитивы от 0,3');
  assert.equal(param('SH', 'min-raster-density')?.value, 20);
  assert.equal(param('SH', 'max-spot-colors')?.value, 1);
  assert.deepEqual(param('SH', 'color-model')?.value, ['pantone-c']);
  assert.equal(param('T2', 'min-knockout')?.value, 0.5, 'тиснение фольгой: выворотка от 0,5');
  assert.equal(param('T1', 'min-guard-field')?.value, 18, 'тиснение: поле 18 мм');
  assert.equal(param('I', 'min-letter-height')?.value, 5, 'вышивка: буквы от 5 мм');
  assert.equal(param('IO', 'min-letter-height')?.value, 10, 'объёмная вышивка: буквы от 10 мм');
  assert.equal(param('SB', 'max-ink-sum')?.value, 330, 'сублимация: сумма красок ≤ 330%');
  assert.equal(param('AR', 'min-raster-dpi')?.value, 160, 'тампопечать на шарах: от 160 dpi');
  assert.deepEqual(param('UV', 'color-model')?.value, ['cmyk', 'cmyk-white']);
  assert.deepEqual(param('DTF', 'color-model')?.value, ['cmyk-white', 'cmyk']);
  assert.deepEqual(param('LM', 'color-model')?.value, ['none'], 'лазер: цвет зависит от материала');
  assert.equal(param('RP', 'min-guard-field')?.value, 2, 'ленты: поле 2 мм');
  assert.equal(param('F1', 'max-spot-colors')?.value, 1, 'флекс: 1 цвет по каталогу');
  assert.equal(param('SL', 'bleed')?.value, 2, 'наклейки: вылет 2 мм');
});

test('валидация пресета: обязательные поля, значения, дубли, неизвестные ключи', () => {
  const good = { id: 'silk-test', name: 'Шелкография', group: 'Шелкография', parameters: baseParameters() };
  assert.deepEqual(validatePreset(good), []);

  const fields = (p: unknown) => validatePreset(p).map((e) => e.field).sort();
  assert.deepEqual(fields({ ...good, name: '  ' }), ['name']);
  assert.deepEqual(fields({ ...good, group: '' }), ['group']);
  assert.deepEqual(fields({ ...good, id: 'не латиница' }), ['id']);
  assert.deepEqual(fields({ ...good, parameters: [] }), ['parameters']);
  assert.deepEqual(fields({ ...good, prototypeMethod: 'offset' }), ['prototypeMethod']);

  const badValues = {
    ...good,
    parameters: [
      { key: 'min-line', value: 'много' },
      { key: 'min-raster-dpi', value: 10 },
      { key: 'color-model', value: [] },
      { key: 'color-model', value: ['none', 'cmyk'] },
      { key: 'manual-note', value: '   ' },
      { key: 'no-such-parameter', value: 1 },
      { key: 'bleed', severity: 'error' },
      { key: 'min-guard-field', severity: 'manual' },
    ],
  };
  const errors = validatePreset(badValues);
  assert.deepEqual(errors.map((e) => e.field), [
    'parameters[0].value',
    'parameters[1].value',
    'parameters[2].value',
    'parameters[3].value',
    'parameters[3]',
    'parameters[4].value',
    'parameters[5].key',
    'parameters[6].severity',
    'parameters[6].value',
    'parameters[7].severity',
    'parameters[7].value',
  ]);
  // дубли: один и тот же параметр дважды, «пункт для технолога» — сколько угодно
  const dup = {
    ...good,
    parameters: [
      { key: 'min-line', value: 0.3 },
      { key: 'min-line', value: 0.5 },
      { key: 'manual-note', value: 'Один' },
      { key: 'manual-note', value: 'Два' },
    ],
  };
  assert.deepEqual(validatePreset(dup).map((e) => e.field), ['parameters[1]']);
  assert.deepEqual(validatePreset(null).map((e) => e.field), ['id', 'name', 'group', 'parameters']);
});

test('отпечаток: стабилен, не зависит от порядка и названия, меняется от значения и строгости', () => {
  const p = by('SH')!;
  assert.equal(presetFingerprint(p), presetFingerprint(p));
  assert.equal(
    presetFingerprint({ ...p, name: 'Другое название' }),
    presetFingerprint(p),
    'переименование не меняет проверку',
  );
  assert.equal(presetFingerprint({ ...p, parameters: [...p.parameters].reverse() }), presetFingerprint(p));
  const changed = p.parameters.map((x) => (x.key === 'min-line' ? { ...x, value: 0.4 } : x));
  assert.notEqual(presetFingerprint({ ...p, parameters: changed }), presetFingerprint(p));
  const severity = p.parameters.map((x) => (x.key === 'min-raster-density' ? { ...x, severity: 'error' as const } : x));
  assert.notEqual(presetFingerprint({ ...p, parameters: severity }), presetFingerprint(p));
});

test('описание параметра: короткая строка для таблиц и чипов', () => {
  assert.equal(describeParameter({ key: 'min-line', value: 0.3 }), 'позитивы от 0,3 мм');
  assert.equal(describeParameter({ key: 'min-raster-dpi', value: 300 }), 'растр от 300 dpi');
  assert.equal(describeParameter({ key: 'max-spot-colors', value: 1 }), 'цветов не более 1');
  assert.equal(describeParameter({ key: 'max-ink-sum', value: 330 }), 'сумма красок ≤ 330%');
  assert.equal(describeParameter({ key: 'color-model', value: ['cmyk', 'cmyk-white'] }), 'CMYK / CMYK + White');
  assert.equal(describeParameter({ key: 'fonts-to-curves' }), 'шрифты в кривых');
  assert.equal(describeParameter({ key: 'manual-note', value: ' Пуфф — только 1 цвет. ' }), 'Пуфф — только 1 цвет.');
});

test('расхождение версий: добавлено, убрано, изменено — с прежним и новым значением', () => {
  const before: PresetParameter[] = [
    { key: 'min-line', value: 0.3 },
    { key: 'bleed', value: 2 },
    { key: 'min-guard-field', value: 3 },
    { key: 'manual-note', value: 'Первая' },
  ];
  const after: PresetParameter[] = [
    { key: 'min-line', value: 0.5, severity: 'warning' },
    { key: 'max-spot-colors', value: 2 },
    { key: 'min-guard-field', value: 3 },
    { key: 'manual-note', value: 'Первая (уточнено)' },
  ];
  assert.deepEqual(diffParameters(before, after), [
    {
      key: 'min-line',
      title: 'Мин. толщина линий (позитивы)',
      change: 'changed',
      before: 'позитивы от 0,3 мм — несоответствие',
      after: 'позитивы от 0,5 мм — предупреждение',
    },
    { key: 'max-spot-colors', title: 'Максимум плашечных цветов', change: 'added', after: 'цветов не более 2 — несоответствие' },
    { key: 'manual-note', title: 'Пункт для технолога', change: 'changed', before: 'Первая', after: 'Первая (уточнено)' },
    { key: 'bleed', title: 'Вылет за линию реза', change: 'removed', before: 'вылет от 2 мм' },
  ]);
  assert.deepEqual(diffParameters(after, after), []);
});

test('каждый предустановленный пресет валиден', () => {
  for (const p of seed.presets) assert.deepEqual(validatePreset(p), [], p.id);
  // отпечаток идентифицирует набор параметров: у наклеек SL и PS1 требования совпадают
  assert.equal(presetFingerprint(by('SL')!), presetFingerprint(by('PS1')!));
  assert.notEqual(presetFingerprint(by('SL')!), presetFingerprint(by('SH')!));
});
