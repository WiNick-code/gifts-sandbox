// Реестр контрольных параметров — спецификация того, что модуль умеет проверять:
// целостность реестра и поведение каждого параметра на crafted-фактах.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PARAMS, PARAMS_BY_KEY, PARAM_MODE_LABELS } from '../src/params.ts';
import { checkLayout } from '../src/check.ts';
import { baseParameters, validatePreset } from '../src/preset.ts';
import type { LayoutFacts, PresetParameter } from '../src/types.ts';
import { makeFacts } from './facts.ts';

const ids = (issues: Array<{ id: string }>): string[] => issues.map((i) => i.id);
const checkWith = (parameters: PresetParameter[], facts: LayoutFacts = makeFacts()) =>
  checkLayout(facts, { id: 'test', name: 'Тест', group: 'Тест', parameters });
const param = (key: string, patch: Partial<PresetParameter> = {}): PresetParameter => ({
  key,
  value: PARAMS_BY_KEY.get(key)?.defaultValue,
  ...patch,
});

test('реестр: ключи уникальны, описания заполнены, строгость по умолчанию допустима', () => {
  const keys = new Set<string>();
  const owners = new Map<string, Set<string>>();
  for (const def of PARAMS) {
    assert.ok(!keys.has(def.key), `дубль ключа ${def.key}`);
    keys.add(def.key);
    assert.equal(PARAMS_BY_KEY.get(def.key), def);
    assert.ok(def.title.length > 0 && def.short.length > 0 && def.hint.length > 0, `${def.key}: нужны title, short, hint`);
    assert.ok(PARAM_MODE_LABELS[def.mode], `${def.key}: неизвестный режим ${def.mode}`);
    assert.equal(new Set(def.severities).size, def.severities.length, `${def.key}: строгости повторяются`);
    assert.ok(def.severities.includes(def.defaultSeverity), `${def.key}: строгость по умолчанию должна быть допустима`);
    if (def.mode === 'manual') {
      assert.deepEqual(def.severities, ['manual'], `${def.key}: ручной пункт нельзя сделать автоматическим`);
    } else {
      assert.deepEqual([...def.severities].sort(), ['error', 'warning'], `${def.key}: автоматический параметр — error или warning`);
      assert.ok(def.check.length > 0, `${def.key}: у автоматического параметра должна быть проверка`);
    }
    if (def.kind === 'number') {
      assert.ok(def.min != null && def.max != null && def.min < def.max, `${def.key}: нужны границы min < max`);
      assert.ok(def.direction === 'min' || def.direction === 'max', `${def.key}: нужно направление`);
      assert.ok(typeof def.defaultValue === 'number', `${def.key}: нужно значение по умолчанию`);
    }
    if (def.kind === 'enum') assert.ok(def.options?.length, `${def.key}: нужны варианты`);
    for (const id of def.issueIds) {
      owners.set(id, (owners.get(id) ?? new Set()).add(def.key));
    }
  }
  // каждый id пункта принадлежит ровно одному параметру, кроме предела цветов:
  // он объявлен и у модели «каталог» (неявный предел 1), и у явленного параметра
  for (const [id, by] of owners) {
    if (id === 'too-many-spot-colors') continue;
    assert.equal(by.size, 1, `id ${id} объявлен несколькими параметрами: ${[...by].join(', ')}`);
  }
  // все виды параметров представлены
  for (const kind of ['flag', 'number', 'enum', 'text']) assert.ok(PARAMS.some((d) => d.kind === kind), kind);
  for (const mode of ['auto', 'estimate', 'manual']) assert.ok(PARAMS.some((d) => d.mode === mode), mode);
});

// Каждый автоматический параметр: нарушение даёт его пункт со строгостью по умолчанию,
// чистый факт — ни одного пункта. У флагов факта-числа нет — только требование.
const breaches: Array<[string, Partial<LayoutFacts>, string, boolean]> = [
  ['fonts-to-curves', { fonts: [{ name: 'Helvetica', subtype: 'Type1' }] }, 'fonts-not-curves', true],
  ['no-transparency', { hasTransparency: true }, 'transparency', false],
  ['no-gradients', { hasGradients: true }, 'gradients', false],
  ['no-hidden-layers', { hasHiddenLayers: true }, 'hidden-layers', false],
  ['min-raster-dpi', { images: [{ widthPx: 100, heightPx: 100, dpi: 72, colorSpace: 'DeviceRGB', hasSoftMask: false }] }, 'low-dpi', true],
  ['color-model', { colorSpaces: ['DeviceRGB'] }, 'rgb-not-allowed', true],
  ['max-spot-colors', { spotColorNames: ['Pantone 285 C', 'Pantone 485 C'] }, 'too-many-spot-colors', true],
  ['min-line', { minLineWidthMm: 0.1 }, 'thin-lines', true],
  ['min-letter-height', { minTextHeightMm: 2 }, 'small-text', true],
  ['min-raster-density', { minFillDensityPct: 5 }, 'low-density', true],
  ['max-ink-sum', { maxInkSumPct: 360 }, 'high-ink-sum', true],
  ['min-guard-field', { minMarginMm: 1 }, 'guard-field', true],
];

for (const [key, overrides, issueId, hasActual] of breaches) {
  test(`${key}: нарушение даёт «${issueId}», чистый факт — ничего`, () => {
    const def = PARAMS_BY_KEY.get(key);
    assert.ok(def, key);
    const bad = checkWith([param(key)], makeFacts(overrides));
    const issue = bad.issues.find((i) => i.id === issueId);
    assert.ok(issue, `нет пункта ${issueId}: ${ids(bad.issues).join(', ')}`);
    assert.equal(issue.severity, def.defaultSeverity);
    assert.equal(issue.parameter, key);
    assert.ok(issue.expected, 'у нарушения есть требование');
    assert.equal(issue.actual != null, hasActual, 'факт-число есть у измеримых параметров');
    assert.equal(bad.ok, def.defaultSeverity !== 'error');
    assert.deepEqual(checkWith([param(key)]).issues, []);
  });
}

test('строгость можно изменить только внутри допустимого: оценка становится блокирующей', () => {
  const facts = makeFacts({ minMarginMm: 5 });
  assert.equal(checkWith([param('min-guard-field', { value: 18 })], facts).ok, true, 'по умолчанию — предупреждение');
  const strict = checkWith([param('min-guard-field', { value: 18, severity: 'error' })], facts);
  assert.equal(strict.ok, false);
  assert.equal(strict.issues[0].severity, 'error');
  // и наоборот: несоответствие можно смягчить до предупреждения
  const soft = checkWith([param('fonts-to-curves', { severity: 'warning' })], makeFacts({ fonts: [{ name: 'F', subtype: 'Type1' }] }));
  assert.equal(soft.ok, true);
  assert.equal(soft.issues[0].severity, 'warning');
});

test('скрытые слои — несоответствие; просто слои — предупреждение технологу', () => {
  const hidden = checkWith([param('no-hidden-layers')], makeFacts({ hasHiddenLayers: true, hasOptionalContent: true }));
  assert.deepEqual(ids(hidden.issues), ['hidden-layers']);
  const layers = checkWith([param('no-hidden-layers')], makeFacts({ hasOptionalContent: true }));
  assert.deepEqual(ids(layers.issues), ['optional-content']);
  assert.equal(layers.issues[0].severity, 'warning');
});

test('растр: разрешение ниже порога — несоответствие; неизвестное — предупреждение', () => {
  const dpi = checkWith([param('min-raster-dpi', { value: 300 })], makeFacts({
    images: [
      { widthPx: 100, heightPx: 50, dpi: 150, colorSpace: 'DeviceRGB', hasSoftMask: false },
      { widthPx: 40, heightPx: 40, dpi: null, colorSpace: 'DeviceGray', hasSoftMask: false },
    ],
  }));
  assert.deepEqual(ids(dpi.issues), ['low-dpi', 'dpi-unknown']);
  assert.equal(dpi.issues[0].actual, '150 dpi (100×50 px)');
  assert.equal(dpi.issues[0].expected, 'не менее 300 dpi в масштабе 1:1');
});

test('цветовая модель: Pantone без плашек, CMYK в Pantone-пресете, каталог с неявным пределом 1', () => {
  // триадные краски без единого плашечного цвета — технология печатает по Pantone
  const noSpots = checkWith([param('color-model', { value: ['pantone-c'] })], makeFacts({ colorSpaces: ['DeviceCMYK'] }));
  assert.deepEqual(ids(noSpots.issues), ['cmyk-not-allowed', 'no-spot-colors']);
  // чисто чёрно-серый вектор цветом не считается — замечания нет
  assert.deepEqual(checkWith([param('color-model', { value: ['pantone-c'] })], makeFacts({ colorSpaces: ['DeviceGray'] })).issues, []);
  assert.deepEqual(checkWith([param('color-model', { value: ['pantone-c'] })]).issues, []);

  const cmyk = checkWith([param('color-model', { value: ['pantone-c'] })], makeFacts({ colorSpaces: ['DeviceCMYK'] }));
  assert.deepEqual(ids(cmyk.issues), ['cmyk-not-allowed', 'no-spot-colors'], 'триадный макет без плашек — два замечания');

  const catalog = checkWith([param('color-model', { value: ['catalog'] })], makeFacts({ spotColorNames: ['Red', 'Blue'] }));
  assert.deepEqual(ids(catalog.issues), ['too-many-spot-colors']);
  assert.equal(catalog.issues[0].parameter, 'color-model');
  assert.ok(catalog.issues[0].message.includes('1 цвет по каталогу'));

  const explicit = checkWith(
    [param('color-model', { value: ['catalog'] }), param('max-spot-colors', { value: 2 })],
    makeFacts({ spotColorNames: ['Red', 'Blue'] }),
  );
  assert.deepEqual(explicit.issues, [], 'явный предел 2 снимает неявный «1 цвет»');
});

test('цветовая модель «от материала»: цвет не проверяется; CMYK-пресет допускает White', () => {
  const laser = checkWith([param('color-model', { value: ['none'] })], makeFacts({ colorSpaces: ['DeviceRGB', 'DeviceCMYK'] }));
  assert.deepEqual(laser.issues, []);
  const white = checkWith([param('color-model', { value: ['cmyk-white'] })], makeFacts({ colorSpaces: ['DeviceCMYK'], spotColorNames: ['White'] }));
  assert.deepEqual(white.issues, []);
  const spot = checkWith([param('color-model', { value: ['cmyk'] })], makeFacts({ colorSpaces: ['DeviceCMYK'], spotColorNames: ['Pantone 285 C'] }));
  assert.deepEqual(ids(spot.issues), ['spot-in-cmyk']);
  assert.equal(spot.issues[0].severity, 'warning');
  assert.equal(spot.issues[0].expected, 'CMYK');
});

test('ручные параметры всегда дают пункт технолога со значением ТТ', () => {
  const manual = checkWith([
    param('min-knockout', { value: 0.3 }),
    param('min-element', { value: 2 }),
    param('bleed', { value: 2 }),
    param('manual-note', { value: ' Пуфф — только 1 цвет. ' }),
    param('manual-note', { value: 'Допуск подбора цвета — до 15%.' }),
  ]);
  assert.equal(manual.ok, true);
  assert.deepEqual(
    manual.issues.map((i) => [i.id, i.severity]),
    [['knockout', 'manual'], ['min-element', 'manual'], ['bleed', 'manual'], ['note-1', 'manual'], ['note-2', 'manual']],
  );
  assert.ok(manual.issues[0].message.includes('0,3 мм'));
  assert.equal(manual.issues[3].message, 'Пуфф — только 1 цвет.');
});

test('недопустимое значение не роняет проверку: пункт просто не выставляется', () => {
  assert.deepEqual(checkWith([{ key: 'min-line', value: 'много' }]).issues, []);
  assert.deepEqual(checkWith([{ key: 'color-model', value: 'pantone-c' }]).issues, []);
  assert.deepEqual(checkWith([{ key: 'min-knockout' }]).issues, []);
});

test('базовый набор нового пресета проходит валидацию и ловит «плохой» факт', () => {
  const parameters = baseParameters();
  assert.deepEqual(validatePreset({ id: 'new', name: 'Новый', group: 'Группа', parameters }), []);
  assert.ok(parameters.some((p) => p.key === 'fonts-to-curves'));
  assert.ok(parameters.some((p) => p.key === 'manual-note'));
  assert.ok(checkWith(parameters, makeFacts({ fonts: [{ name: 'F', subtype: 'Type1' }] })).ok === false);
});
