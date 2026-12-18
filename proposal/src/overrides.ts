// Правки покупателя: разреженная карта «ключ блока → значение». Нет ключа — берётся снимок.
// «Сброс» — удалить ключ. Так при смене шаблона переносятся только изменённые блоки,
// а остальные берутся из источника заново.
//
// validateOverrides — граница доверия: всё, что пришло запросом или от редактора, проходит
// нормализацию по типу блока; неизвестные ключи и недопустимые значения отбрасываются с ошибкой.

import type { BlockDef, Overrides, OverrideValue, Snapshot } from './types.ts';
import { isRichDoc, normalizeRich } from './rich.ts';
import { ITEM_FIELDS, STATIC_BLOCKS } from './templates.ts';

export const TEXT_MAX = 500;

const ITEM_KEY = /^item\.(.+)\.(name|description|image)$/;

export function blockDefForKey(key: string, snapshot: Snapshot): BlockDef | null {
  const m = key.match(ITEM_KEY);
  if (m) {
    if (!snapshot.lines.some((l) => l.lineId === m[1])) return null;
    return ITEM_FIELDS.find((f) => f.key === m[2]) ?? null;
  }
  return STATIC_BLOCKS.find((b) => b.key === key) ?? null;
}

// Какие картинки допустимы для блока-изображения: для позиции — её карточка и загрузки по артикулу,
// для логотипа — загрузки покупателя, не привязанные к артикулу.
export function imagesForKey(key: string, snapshot: Snapshot): Snapshot['assets'] {
  const m = key.match(ITEM_KEY);
  if (m) return snapshot.lines.find((l) => l.lineId === m[1])?.images ?? [];
  return snapshot.assets.filter((a) => a.sku == null);
}

// undefined — значение недопустимо (ошибка), null — сброс.
function normalizeValue(def: BlockDef, raw: unknown, snapshot: Snapshot, key: string): OverrideValue | null | undefined {
  if (raw === null || raw === undefined) return null;
  if (def.type === 'rich') {
    const doc = normalizeRich(raw);
    if (doc) return doc;
    const isEmpty = raw === '' || (Array.isArray(raw) && raw.length === 0) || (isRichDoc(raw) && raw.content.length === 0);
    return isEmpty ? null : undefined;
  }
  if (def.type === 'text') {
    if (typeof raw !== 'string') return undefined;
    const text = raw.replace(/\s+/g, ' ').trim();
    if (!text) return null;
    return text.length <= TEXT_MAX ? text : undefined;
  }
  if (def.type === 'image') {
    if (typeof raw !== 'string') return undefined;
    if (!raw) return null;
    return imagesForKey(key, snapshot).some((img) => img.ref === raw) ? raw : undefined;
  }
  return undefined;
}

export function validateOverrides(input: unknown, snapshot: Snapshot): { value: Overrides; errors: string[] } {
  const value: Overrides = {};
  const errors: string[] = [];
  if (input == null || typeof input !== 'object' || Array.isArray(input)) {
    return { value, errors: ['правки должны быть объектом «ключ блока → значение»'] };
  }
  for (const [key, raw] of Object.entries(input as Record<string, unknown>)) {
    const def = blockDefForKey(key, snapshot);
    if (!def || !def.editable || def.setting) {
      errors.push(`блок «${key}» править нельзя`);
      continue;
    }
    const v = normalizeValue(def, raw, snapshot, key);
    if (v === undefined) errors.push(`недопустимое значение для блока «${key}»`);
    else if (v !== null) value[key] = v;
  }
  return { value, errors };
}

// Применить патч к текущим правкам: null или пустое значение снимает правку (ключ удаляется),
// ошибочные ключи не трогают текущее состояние.
export function applyOverrides(current: Overrides, patch: unknown, snapshot: Snapshot): { value: Overrides; errors: string[] } {
  const next: Overrides = { ...current };
  if (patch == null || typeof patch !== 'object' || Array.isArray(patch)) {
    return { value: next, errors: ['правки должны быть объектом «ключ блока → значение»'] };
  }
  const errors: string[] = [];
  for (const [key, raw] of Object.entries(patch as Record<string, unknown>)) {
    const def = blockDefForKey(key, snapshot);
    if (!def || !def.editable || def.setting) {
      errors.push(`блок «${key}» править нельзя`);
      continue;
    }
    const v = normalizeValue(def, raw, snapshot, key);
    if (v === undefined) errors.push(`недопустимое значение для блока «${key}»`);
    else if (v === null) delete next[key];
    else next[key] = v;
  }
  return { value: next, errors };
}

// Какие ключи изменились между двумя наборами правок (для истории версий).
export function diffOverrideKeys(a: Overrides, b: Overrides): string[] {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  return [...keys].filter((k) => JSON.stringify(a[k]) !== JSON.stringify(b[k]));
}
