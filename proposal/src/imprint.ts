// Мост к калькулятору нанесения: его ответ (snake_case, как в /api/calculate и в правилах
// frontend/lib/imprint-rules.js) → котировка снимка с проверкой типов. Всё, что не число
// или без названия метода, котировкой не становится — строка с таким нанесением не пройдёт.

import type { ImprintQuote } from './snapshot.ts';

export interface ImprintCalc {
  print_method_name?: unknown;
  price_per_unit?: unknown;
  setup_fee?: unknown;
  production_days?: unknown;
}

const nonNegative = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null);

export function imprintQuoteFromCalc(calc: ImprintCalc | null | undefined): ImprintQuote | null {
  if (!calc || typeof calc !== 'object') return null;
  const pricePerUnit = nonNegative(calc.price_per_unit);
  const setupFee = nonNegative(calc.setup_fee);
  const productionDays = nonNegative(calc.production_days);
  const name = typeof calc.print_method_name === 'string' && calc.print_method_name ? calc.print_method_name : null;
  if (pricePerUnit == null || setupFee == null || productionDays == null || !name) return null;
  return { name, pricePerUnit, setupFee, productionDays };
}
