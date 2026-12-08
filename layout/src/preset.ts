// Пресет техтребований как данные: валидация, отпечаток, базовый набор нового пресета,
// человекочитаемые описания и расхождение версий. Чистые функции — работают и в бэкенде,
// и в браузерной админке (демо-режим без сервиса), и в тестах.

import type { IssueSeverity, LayoutPreset, ParamValue, PresetParameter } from './types.ts';
import { COLOR_MODEL_LABELS, fmtNum, hashString, stableStringify } from './issues.ts';
import { PARAMS_BY_KEY, isColorModel } from './params.ts';

// Коды gifts.ru бывают однобуквенными (B, D, I, A, H, M) — поэтому от одного символа.
export const PRESET_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;
// Методы калькулятора прототипа: каждому должен соответствовать ровно один активный пресет.
export const PROTOTYPE_METHODS: string[] = ['silk', 'laser', 'dtf', 'embroidery'];
export const MAX_PARAMETERS = 60;
const NOTE_MAX = 600;

export interface PresetValidationError {
  field: string; // путь к полю: 'name', 'parameters[2].value'
  message: string;
}

export const SEVERITY_LABELS: Record<IssueSeverity, string> = {
  error: 'несоответствие',
  warning: 'предупреждение',
  manual: 'проверит технолог',
};

const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

// Валидация одного контрольного параметра: ключ известен реестру, значение подходит
// по типу и границам, строгость допустима. Сообщения — для формы редактора пресета.
function validateParameter(p: PresetParameter, at: string): PresetValidationError[] {
  const def = PARAMS_BY_KEY.get(p.key);
  if (!def) return [{ field: `${at}.key`, message: `Неизвестный контрольный параметр: ${p.key}` }];
  const errors: PresetValidationError[] = [];
  const { key, value, severity } = p;

  if (severity != null && !def.severities.includes(severity)) {
    errors.push({
      field: `${at}.severity`,
      message: `Для «${def.title}» нельзя задать строгость «${SEVERITY_LABELS[severity] ?? severity}»`,
    });
  }

  switch (def.kind) {
    case 'flag':
      break; // присутствие параметра и есть требование
    case 'number': {
      const unit = def.unit ? ` ${def.unit}` : '';
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        errors.push({ field: `${at}.value`, message: `«${def.title}»: укажите число` });
      } else if (value < (def.min ?? -Infinity) || value > (def.max ?? Infinity)) {
        errors.push({
          field: `${at}.value`,
          message: `«${def.title}»: значение от ${fmtNum(def.min ?? 0)} до ${fmtNum(def.max ?? 0)}${unit}`,
        });
      }
      break;
    }
    case 'enum': {
      if (!Array.isArray(value) || !value.length) {
        errors.push({ field: `${at}.value`, message: `«${def.title}»: выберите хотя бы одно значение` });
        break;
      }
      const known = (def.options ?? []).map((o) => o.value);
      const bad = value.filter((v) => !known.includes(String(v)));
      if (bad.length) {
        errors.push({ field: `${at}.value`, message: `«${def.title}»: недопустимые значения — ${bad.join(', ')}` });
      }
      if (new Set(value.map(String)).size !== value.length) {
        errors.push({ field: `${at}.value`, message: `«${def.title}»: значения повторяются` });
      }
      if (key === 'color-model' && value.includes('none') && value.length > 1) {
        errors.push({
          field: `${at}.value`,
          message: `«${def.title}»: «${COLOR_MODEL_LABELS.none}» не комбинируется с другими моделями`,
        });
      }
      break;
    }
    case 'text': {
      const note = text(value);
      if (!note) errors.push({ field: `${at}.value`, message: `«${def.title}»: введите формулировку пункта` });
      else if (note.length > NOTE_MAX) {
        errors.push({ field: `${at}.value`, message: `«${def.title}»: не длиннее ${NOTE_MAX} символов (сейчас ${note.length})` });
      }
      break;
    }
  }
  return errors;
}

export function validatePreset(input: unknown): PresetValidationError[] {
  const p = (input ?? {}) as Partial<LayoutPreset>;
  const errors: PresetValidationError[] = [];

  if (typeof p.id !== 'string' || !PRESET_ID_RE.test(p.id)) {
    errors.push({ field: 'id', message: 'Код пресета: 1–64 символа, латиница, цифры, «-», «_», «.»' });
  }
  if (!text(p.name)) errors.push({ field: 'name', message: 'Укажите название пресета' });
  else if (text(p.name).length > 120) errors.push({ field: 'name', message: 'Название — не длиннее 120 символов' });

  if (!text(p.group)) errors.push({ field: 'group', message: 'Укажите группу (для селектора в корзине)' });
  else if (text(p.group).length > 80) errors.push({ field: 'group', message: 'Группа — не длиннее 80 символов' });

  if (p.codes != null && text(p.codes).length > 120) {
    errors.push({ field: 'codes', message: 'Коды — не длиннее 120 символов' });
  }
  if (p.description != null && text(p.description).length > 2000) {
    errors.push({ field: 'description', message: 'Описание — не длиннее 2000 символов' });
  }
  if (p.prototypeMethod != null && p.prototypeMethod !== '' && !PROTOTYPE_METHODS.includes(p.prototypeMethod)) {
    errors.push({
      field: 'prototypeMethod',
      message: `Метод калькулятора: ${PROTOTYPE_METHODS.join(', ')} или оставьте пустым`,
    });
  }

  const params = p.parameters;
  if (!Array.isArray(params)) {
    errors.push({ field: 'parameters', message: 'Параметры должны быть списком' });
    return errors;
  }
  if (!params.length) {
    errors.push({ field: 'parameters', message: 'Добавьте хотя бы один контрольный параметр' });
  }
  if (params.length > MAX_PARAMETERS) {
    errors.push({ field: 'parameters', message: `Слишком много параметров (не более ${MAX_PARAMETERS})` });
  }
  const seen = new Set<string>();
  params.forEach((param, i) => {
    if (param == null || typeof param !== 'object' || typeof param.key !== 'string') {
      errors.push({ field: `parameters[${i}]`, message: 'Параметр должен быть объектом с полем key' });
      return;
    }
    errors.push(...validateParameter(param, `parameters[${i}]`));
    // «Пункт для технолога» можно добавить сколько угодно раз; остальные — по одному.
    if (param.key !== 'manual-note') {
      if (seen.has(param.key)) {
        const def = PARAMS_BY_KEY.get(param.key);
        errors.push({
          field: `parameters[${i}]`,
          message: `«${def ? def.title : param.key}» уже добавлен в пресет`,
        });
      }
      seen.add(param.key);
    }
  });
  return errors;
}

// ---- отпечаток ----
// Отчёты кешируются по паре (содержимое макета, версия пресета). Отпечаток считает
// только контрольные параметры: переименование пресета не меняет проверку, а любое
// изменение состава или значений параметров даёт новый отпечаток.

function canonicalParameters(params: PresetParameter[]): unknown[] {
  const byText = (a: { value: string }, b: { value: string }) => (a.value < b.value ? -1 : a.value > b.value ? 1 : 0);
  const notes = params
    .filter((p) => p.key === 'manual-note')
    .map((p) => ({ key: p.key, value: text(p.value) }))
    .sort(byText);
  const rest = params
    .filter((p) => p.key !== 'manual-note')
    .map((p) => ({ key: p.key, value: p.value ?? null, severity: p.severity ?? null }))
    .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  return [...rest, ...notes];
}

// Отпечаток идентифицирует набор параметров, а не пресет: у разных пресетов с одними
// требованиями он совпадает. Кеш проверок при этом ключуется по (макет, пресет, версия).
export function presetFingerprint(preset: LayoutPreset): string {
  return hashString(stableStringify(canonicalParameters(Array.isArray(preset.parameters) ? preset.parameters : [])));
}

// ---- базовый набор нового пресета ----
// Общие требования gifts.ru ко всем макетам: новый пресет начинается с них,
// администратор добавляет к ним параметры конкретной технологии.
const BASE_MANUAL_NOTES: string[] = [
  'Растровые изображения — в масштабе 1:1 (требование к масштабу проверяет технолог).',
  'Печать «в край» требует вылета за линию реза/край изделия; параметры — по виду нанесения.',
];

export function baseParameters(): PresetParameter[] {
  const base: PresetParameter[] = [];
  for (const def of PARAMS_BY_KEY.values()) {
    if (!def.common) continue;
    const value: ParamValue | undefined = Array.isArray(def.defaultValue)
      ? [...def.defaultValue]
      : def.defaultValue;
    base.push(def.kind === 'flag' ? { key: def.key } : { key: def.key, value });
  }
  for (const note of BASE_MANUAL_NOTES) base.push({ key: 'manual-note', value: note });
  return base;
}

// ---- описания ----

// Короткая строка параметра для таблиц и чипов: «позитивы от 0,3 мм», «сумма красок ≤ 330%».
export function describeParameter(p: PresetParameter): string {
  const def = PARAMS_BY_KEY.get(p.key);
  if (!def) return p.key;
  if (def.kind === 'flag') return def.short;
  if (def.kind === 'text') return text(p.value);
  if (def.kind === 'enum') {
    return (Array.isArray(p.value) ? p.value : [])
      .map((m) => (isColorModel(m) ? COLOR_MODEL_LABELS[m] : String(m)))
      .join(' / ');
  }
  const v = typeof p.value === 'number' ? fmtNum(p.value) : '—';
  if (def.unit === 'шт.') return `${def.short} ${def.direction === 'max' ? 'не более' : 'от'} ${v}`;
  const unit = def.unit ?? '';
  return `${def.short} ${def.direction === 'max' ? '≤' : 'от'} ${v}${unit === '%' ? '%' : unit ? ' ' + unit : ''}`;
}

// ---- расхождение версий ----
// «Пункт для технолога» может повторяться, поэтому его идентичность — порядковый номер.

export interface ParameterDiff {
  key: string;
  title: string;
  change: 'added' | 'removed' | 'changed';
  before?: string;
  after?: string;
}

const identityOf = (p: PresetParameter, noteIndex: number): string =>
  p.key === 'manual-note' ? `manual-note#${noteIndex}` : p.key;

function indexParameters(params: PresetParameter[]): Map<string, PresetParameter> {
  const map = new Map<string, PresetParameter>();
  let notes = 0;
  for (const p of params) {
    map.set(identityOf(p, notes), p);
    if (p.key === 'manual-note') notes += 1;
  }
  return map;
}

const describeWithSeverity = (p: PresetParameter): string => {
  const def = PARAMS_BY_KEY.get(p.key);
  const severity = p.severity ?? def?.defaultSeverity;
  const base = describeParameter(p);
  return severity && severity !== 'manual' ? `${base} — ${SEVERITY_LABELS[severity]}` : base;
};

export function diffParameters(before: PresetParameter[], after: PresetParameter[]): ParameterDiff[] {
  const a = indexParameters(before);
  const b = indexParameters(after);
  const diffs: ParameterDiff[] = [];
  for (const [id, p] of b) {
    const def = PARAMS_BY_KEY.get(p.key);
    const title = def ? def.title : p.key;
    const prev = a.get(id);
    if (!prev) {
      diffs.push({ key: p.key, title, change: 'added', after: describeWithSeverity(p) });
    } else if (describeWithSeverity(prev) !== describeWithSeverity(p)) {
      diffs.push({
        key: p.key,
        title,
        change: 'changed',
        before: describeWithSeverity(prev),
        after: describeWithSeverity(p),
      });
    }
  }
  for (const [id, p] of a) {
    if (!b.has(id)) {
      const def = PARAMS_BY_KEY.get(p.key);
      diffs.push({ key: p.key, title: def ? def.title : p.key, change: 'removed', before: describeWithSeverity(p) });
    }
  }
  return diffs;
}
