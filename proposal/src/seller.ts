// Профиль продавца: от чьего имени оформлено КП и с какой наценкой.
//
// КП идёт от покупателя gifts.ru его конечному клиенту. Агентство и реселлер перепродают
// товар: в их КП стоят их цены с наценкой, их подпись и контакты — gifts.ru в документе нет.
// Корпоративный клиент покупает для себя: продавец — gifts.ru, цены без наценки.
// Значения наценок — вымышленные данные прототипа; в рабочей системе они приходят из ЛК.

import type { SellerProfile } from './types.ts';

export const SELLER_MARKUP: Record<string, number> = { agency: 30, reseller: 20, corporate: 0 };

// [акцент, текст на акценте]: тёмные оттенки, на которых белый текст даёт контраст от 4,5:1.
const BUYER_ACCENT: Record<string, [string, string]> = {
  agency: ['#0f6b66', '#ffffff'],
  reseller: ['#1d4e89', '#ffffff'],
};

export const GIFTS_ACCENT = '#e0115f'; // акцент основной палитры проекта (web/theme.css)

export function sellerFor(customer: { id: string; name: string; segment: string }): SellerProfile {
  if (customer.segment === 'agency' || customer.segment === 'reseller') {
    const [accent, onAccent] = BUYER_ACCENT[customer.segment];
    return {
      kind: 'buyer',
      name: customer.name,
      brand: customer.name,
      contacts: 'Отдел корпоративных подарков\n+7 (495) 000-00-00 · zakaz@example.invalid',
      accent,
      onAccent,
      defaultMarkupPct: SELLER_MARKUP[customer.segment],
      logo: null,
    };
  }
  return {
    kind: 'gifts',
    name: 'gifts.ru',
    brand: 'gifts.ru',
    contacts: 'Отдел корпоративных подарков gifts.ru\nПо предложению ответит ваш персональный менеджер.',
    accent: GIFTS_ACCENT,
    onAccent: '#ffffff',
    defaultMarkupPct: 0,
    logo: null,
  };
}

// Цена продавца = база × (1 + наценка), в целых копейках.
export function applyMarkup(baseKop: number, markupPct: number): number {
  const pct = Number.isFinite(markupPct) ? Math.max(0, Math.min(1000, markupPct)) : 0;
  return Math.round(baseKop * (1 + pct / 100));
}

export function clampMarkup(value: unknown, fallback: number): number {
  const n = typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : NaN;
  if (!Number.isFinite(n)) return fallback;
  return Math.max(0, Math.min(1000, Math.round(n * 10) / 10));
}
