// Общие fixtures тестов ядра КП: каталог прототипа — через движок бэкенда (файловый источник,
// без PostgreSQL и зависимостей), правила нанесения — из единственной копии
// frontend/lib/imprint-rules.js (тем же способом, что engine/test/imprint-rules.test.ts).
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { imprintQuoteFromCalc, makeSnapshot } from '../src/index.ts';
import type { ImprintQuote, SnapshotInput, SnapshotRequestLine } from '../src/snapshot.ts';
import type { Snapshot } from '../src/types.ts';

const require = createRequire(import.meta.url);
export const root = path.resolve(fileURLToPath(new URL('../../', import.meta.url)));
process.chdir(root); // engine.js резолвит пути от корня репозитория

const { makeEngine } = require('../../backend/src/engine.js');
export const engine = makeEngine(null);
await engine.loadFromDb();

// ESM-синтаксис в .js без «type»: в Node модуль грузим из data:-URL — тем же кодом, что уходит в сборку.
export const twin: any = await import(
  'data:text/javascript;base64,' + Buffer.from(readFileSync(path.join(root, 'frontend/lib/imprint-rules.js'), 'utf8')).toString('base64')
);

export const DATE = '2026-12-17';

// Демо-корзина: четыре позиции с разными техниками нанесения и одна без нанесения.
export const DEMO_LINES: SnapshotRequestLine[] = [
  { lineId: '2_dtf_300_1', sku: 'P-002', qty: 300, imprint: { method: 'dtf', colors: 1 } },
  { lineId: '1_silk_150_1', sku: 'P-001', qty: 150, imprint: { method: 'silk', colors: 1 } },
  { lineId: '11_silk_200_2', sku: 'P-011', qty: 200, imprint: { method: 'silk', colors: 2 } },
  { lineId: '4_laser_500_1', sku: 'P-004', qty: 500, imprint: { method: 'laser', colors: 1 } },
  { lineId: '31_none_200', sku: 'P-031', qty: 200, imprint: null },
];

export const quoteOf = (line: SnapshotRequestLine): ImprintQuote | null =>
  line.imprint
    ? imprintQuoteFromCalc(twin.calculateImprintLocal({ productId: 1, method: line.imprint.method, quantity: line.qty, colors: line.imprint.colors }))
    : null;

// Вход снимка демо-корзины для клиента (по умолчанию — агентство C-102): цены считает движок,
// нанесение — правила калькулятора, картинки — заглушки.
export async function demoInput(customerId = 'C-102', patch: Partial<SnapshotInput> = {}): Promise<SnapshotInput> {
  const priced = await engine.priceCart(customerId, DEMO_LINES.map((l) => ({ sku: l.sku, qty: l.qty })), DATE);
  return {
    customer: engine.catalog.customers.get(customerId),
    date: DATE,
    priced,
    lines: DEMO_LINES,
    products: engine.catalog.products,
    imagesBySku: () => [],
    imprintQuote: quoteOf,
    terms: engine.catalog.terms,
    validityDays: 30,
    markupPct: null,
    ...patch,
  };
}

export async function demoSnapshot(customerId = 'C-102', patch: Partial<SnapshotInput> = {}): Promise<Snapshot> {
  return makeSnapshot(await demoInput(customerId, patch));
}

// Все ключи объекта на любую глубину — чтобы проверить, что внутренние поля никуда не утекли.
export function allKeys(value: unknown, acc = new Set<string>()): Set<string> {
  if (Array.isArray(value)) value.forEach((v) => allKeys(v, acc));
  else if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      acc.add(k);
      allKeys(v, acc);
    }
  }
  return acc;
}

export const INTERNAL_KEYS = [
  'internal', 'margin', 'candidates', 'baseUnitKop', 'markupPct', 'cost', 'listPriceKop', 'contractPriceKop', 'engineUnitKop',
  'termsApplied', 'customerId', 'customerName', 'baseSetupFeeKop', 'basePricePerUnitKop', 'baseTotalKop', 'segment', 'validTo',
];

// Минимальная проверка XML: вложенность тегов и отсутствие «голых» < и & в тексте. Полного
// парсера без зависимостей нет, а именно эти две ошибки делают XLSX и DOCX нечитаемыми.
export function xmlProblems(xml: string): string[] {
  const problems: string[] = [];
  const stack: string[] = [];
  const textParts: string[] = [];
  let rest = xml;
  for (const tag of xml.match(/<[^>]+>/g) ?? []) {
    const at = rest.indexOf(tag);
    textParts.push(rest.slice(0, at));
    rest = rest.slice(at + tag.length);
    const m = tag.match(/^<\??\/?([A-Za-z0-9_:.-]+)/);
    if (!m || tag.startsWith('<?') || tag.startsWith('<!')) continue;
    if (tag.startsWith('</')) {
      const open = stack.pop();
      if (open !== m[1]) problems.push(`закрывающий </${m[1]}> не парен открывающему <${open}>`);
    } else if (!tag.endsWith('/>')) stack.push(m[1]);
  }
  textParts.push(rest);
  if (stack.length) problems.push(`не закрыты теги: ${stack.join(', ')}`);
  for (const text of textParts) {
    if (/[<>]/.test(text)) problems.push(`«голый» уголок в тексте: ${text.slice(0, 60)}`);
    if (/&(?!(amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);)/.test(text)) problems.push(`«голый» амперсанд в тексте: ${text.slice(0, 60)}`);
  }
  return problems;
}
