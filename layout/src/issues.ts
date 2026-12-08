// Вспомогательные функции для пунктов проверки: конструктор пункта, формат чисел,
// названия цветовых моделей, стабильная сериализация и отпечаток. Общие для реестра
// параметров и пресетов, поэтому вынесены отдельно от check.ts.

import type { ColorModel, LayoutIssue, IssueSeverity } from './types.ts';

export const fmtNum = (n: number): string =>
  n.toLocaleString('ru-RU', { maximumFractionDigits: 2 });

export function layoutIssue(
  id: string,
  severity: IssueSeverity,
  message: string,
  expected?: string,
  actual?: string,
  parameter?: string,
): LayoutIssue {
  return {
    id,
    severity,
    message,
    ...(expected != null ? { expected } : {}),
    ...(actual != null ? { actual } : {}),
    ...(parameter != null ? { parameter } : {}),
  };
}

export const COLOR_MODEL_LABELS: Record<ColorModel, string> = {
  'pantone-c': 'Pantone C',
  cmyk: 'CMYK',
  'cmyk-white': 'CMYK + White',
  catalog: 'каталог исполнителя',
  none: 'цвет — от материала',
};

const COLOR_MODEL_PHRASES: Record<ColorModel, string> = {
  'pantone-c': 'плашечные цвета Pantone C',
  cmyk: 'полноцвет CMYK',
  'cmyk-white': 'CMYK + White',
  catalog: 'цвет по каталогу исполнителя',
  none: 'цвет не нормируется',
};

export function humanModels(models: ColorModel[]): string {
  return models.map((m) => COLOR_MODEL_PHRASES[m]).join(' или ');
}

// Ключи в стабильном порядке: отпечаток не должен зависеть от порядка полей в объекте.
export function stableStringify(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return '[' + v.map(stableStringify).join(',') + ']';
  const keys = Object.keys(v).sort();
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + stableStringify((v as Record<string, unknown>)[k])).join(',') + '}';
}

// djb2 — короткий стабильный отпечаток (8 hex-символов); не криптография.
export function hashString(s: string): string {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0;
  return h.toString(16).padStart(8, '0');
}
