// Снимок КП: всё, что нужно документу, на дату формирования. Цена, название и картинка
// фиксируются здесь — дальше КП не зависит от того, что случилось с товаром и условиями.
//
// Часть для конечного клиента и внутренняя часть (цены движка для покупателя, себестоимость,
// условия договора) разделены: наружу уходит только publicView — явная проекция по белому
// списку. Картинка фиксируется содержимым (data:-URI), а не адресом: файл по адресу могут заменить.

import type { PricedCart, Product, Term } from '../../engine/src/types.ts';
import type { ISODate, PublicView, Snapshot, SnapshotImage, SnapshotImprint, SnapshotLine } from './types.ts';
import { toKop, fromKop } from '../../engine/src/money.ts';
import { addDays } from './date.ts';
import { placeholderImage } from './image.ts';
import { applyMarkup, sellerFor } from './seller.ts';

export interface ImprintQuote {
  name: string;
  pricePerUnit: number; // рубли за штуку
  setupFee: number; // рубли, разово
  productionDays: number;
}

// Строка спецификации, как её присылает корзина: идентификатор строки, товар, количество
// и параметры нанесения. Цены — не оттуда: их считает движок и правила нанесения (см. SnapshotInput).
export interface SnapshotRequestLine {
  lineId: string;
  sku: string;
  qty: number;
  imprint: { method: string; colors: number } | null;
}

export interface SnapshotInput {
  customer: { id: string; name: string; segment: string };
  date: ISODate;
  priced: PricedCart; // движок: строки в том же порядке, что и lines
  lines: SnapshotRequestLine[];
  products: Map<string, Product> | Product[];
  imagesBySku: (sku: string) => SnapshotImage[]; // картинки из карточки товара
  imprintQuote: (line: SnapshotRequestLine) => ImprintQuote | null; // правила калькулятора нанесения
  terms: Term[]; // условия движка: по ним ищется срок применённой акции
  validityDays: number;
  markupPct: number | null; // null — наценка профиля продавца
}

export const DEFAULT_VALIDITY_DAYS = 30;
const LINE_ID = /^[A-Za-z0-9_.-]{1,80}$/;

export function makeSnapshot(input: SnapshotInput): Snapshot {
  const { lines, priced } = input;
  if (!lines.length) throw new Error('Спецификация пуста: КП не из чего составить');
  if (priced.lines.length !== lines.length) throw new Error('Расценка и состав строк не совпадают');

  const products = input.products instanceof Map ? input.products : new Map(input.products.map((p) => [p.sku, p]));
  const seller = sellerFor(input.customer);
  const markupPct = input.markupPct ?? seller.defaultMarkupPct;
  const termsById = new Map(input.terms.map((t) => [t.id, t]));
  const seen = new Set<string>();

  const snapshotLines: SnapshotLine[] = lines.map((line, i): SnapshotLine => {
    const p = priced.lines[i];
    const product = products.get(line.sku);
    if (!LINE_ID.test(line.lineId ?? '')) throw new Error(`Строка ${i + 1}: некорректный идентификатор строки`);
    if (seen.has(line.lineId)) throw new Error(`Повторяющийся идентификатор строки ${line.lineId}`);
    seen.add(line.lineId);
    if (!p || p.sku !== line.sku) throw new Error(`Строка ${line.lineId}: расценка не совпадает с составом`);
    if (!product) throw new Error(`Товар ${line.sku} не найден в каталоге`);

    const qty = Math.max(1, Math.round(Number(line.qty) || 0));
    let quote: ImprintQuote | null = null;
    if (line.imprint) {
      try {
        quote = input.imprintQuote(line);
      } catch {
        quote = null; // правило нанесения само сообщит об ошибке ниже — единой формулировкой
      }
    }
    if (line.imprint && !quote) throw new Error(`Строка ${line.lineId}: неизвестный метод нанесения «${line.imprint.method}»`);
    const imprintBaseUnitKop = quote ? toKop(quote.pricePerUnit) : 0;
    const imprintBaseSetupKop = quote ? toKop(quote.setupFee) : 0;
    const baseUnitKop = toKop(p.unitPrice) + imprintBaseUnitKop;
    const unitKop = applyMarkup(baseUnitKop, markupPct);
    const imprint: SnapshotImprint | null =
      quote && line.imprint
        ? {
            method: line.imprint.method,
            name: quote.name,
            colors: Math.max(1, Math.round(Number(line.imprint.colors) || 1)),
            basePricePerUnitKop: imprintBaseUnitKop,
            baseSetupFeeKop: imprintBaseSetupKop,
            pricePerUnitKop: applyMarkup(imprintBaseUnitKop, markupPct),
            setupFeeKop: applyMarkup(imprintBaseSetupKop, markupPct),
            productionDays: quote.productionDays,
          }
        : null;
    const images = input.imagesBySku(line.sku);
    const term = p.applied.termId ? termsById.get(p.applied.termId) : undefined;

    return {
      lineId: line.lineId,
      position: i + 1,
      sku: line.sku,
      productId: (product as { productId?: number }).productId ?? null,
      name: product.name,
      qty,
      unit: product.unit || 'шт.',
      category: product.category,
      description: product.description ?? '',
      baseUnitKop,
      unitKop,
      totalKop: unitKop * qty + (imprint?.setupFeeKop ?? 0),
      imprint,
      images,
      image: images[0] ?? placeholderImage(product.name),
      internal: {
        listPriceKop: toKop(p.listPrice),
        contractPriceKop: toKop(p.contractPrice),
        engineUnitKop: toKop(p.unitPrice),
        termId: p.applied.termId,
        termTitle: p.applied.title,
        source: p.applied.source,
        validTo: term?.validTo,
        candidates: p.candidates,
        margin: p.margin,
      },
    };
  });

  const totals = totalsOf(snapshotLines);
  const termsApplied = snapshotLines
    .filter((l) => l.internal.termId)
    .map((l) => ({ termId: l.internal.termId as string, title: l.internal.termTitle, source: l.internal.source, validTo: l.internal.validTo }));
  const byTerm = new Map(termsApplied.map((t) => [t.termId, t]));

  return {
    version: 1,
    date: input.date,
    customerId: input.customer.id,
    customerName: input.customer.name,
    segment: input.customer.segment,
    seller,
    markupPct,
    lines: snapshotLines,
    assets: [],
    totals,
    validUntil: validityHorizon({ date: input.date, termsApplied: [...byTerm.values()] }, input.validityDays),
    termsApplied: [...byTerm.values()],
  };
}

export const MAX_VALIDITY_DAYS = 365;

// Срок цен — раньше из двух дат: конец применённой акции и N дней от формирования.
export function validityHorizon(snapshot: Pick<Snapshot, 'date' | 'termsApplied'>, validityDays: number): ISODate {
  const promoEnd = snapshot.termsApplied
    .filter((t) => t.source === 'promo' && t.validTo)
    .map((t) => t.validTo as string)
    .sort()[0];
  const days = Math.max(1, Math.min(MAX_VALIDITY_DAYS, Math.round(validityDays) || DEFAULT_VALIDITY_DAYS));
  const horizon = addDays(snapshot.date, days);
  return promoEnd && promoEnd < horizon ? promoEnd : horizon;
}

function totalsOf(lines: SnapshotLine[]): Snapshot['totals'] {
  const sum = (f: (l: SnapshotLine) => number): number => lines.reduce((acc, l) => acc + f(l), 0);
  const goodsKop = sum((l) => l.unitKop * l.qty);
  const setupFeeKop = sum((l) => l.imprint?.setupFeeKop ?? 0);
  return {
    goodsKop,
    setupFeeKop,
    totalKop: goodsKop + setupFeeKop,
    baseTotalKop: sum((l) => l.baseUnitKop * l.qty + (l.imprint?.baseSetupFeeKop ?? 0)),
  };
}

// Пересчитать цены продавца при смене наценки: базовые цены (для покупателя) не меняются.
export function reprice(snapshot: Snapshot, markupPct: number): Snapshot {
  if (markupPct === snapshot.markupPct) return snapshot;
  const lines = snapshot.lines.map((l) => {
    const unitKop = applyMarkup(l.baseUnitKop, markupPct);
    const imprint = l.imprint
      ? {
          ...l.imprint,
          pricePerUnitKop: applyMarkup(l.imprint.basePricePerUnitKop, markupPct),
          setupFeeKop: applyMarkup(l.imprint.baseSetupFeeKop, markupPct),
        }
      : null;
    return { ...l, unitKop, imprint, totalKop: unitKop * l.qty + (imprint?.setupFeeKop ?? 0) };
  });
  return { ...snapshot, markupPct, lines, totals: totalsOf(lines) };
}

// Проекция для конечного клиента: только публичные поля. Внутренние цены, себестоимость,
// объяснения движка и наценка сюда не входят никогда.
export function publicView(snapshot: Snapshot): PublicView {
  return {
    date: snapshot.date,
    validUntil: snapshot.validUntil,
    seller: { brand: snapshot.seller.brand, contacts: snapshot.seller.contacts, logo: snapshot.seller.logo },
    lines: snapshot.lines.map((l) => ({
      position: l.position,
      sku: l.sku,
      name: l.name,
      qty: l.qty,
      unit: l.unit,
      unitPrice: fromKop(l.unitKop),
      total: fromKop(l.totalKop),
      imprint: l.imprint ? { name: l.imprint.name, colors: l.imprint.colors, setupFee: fromKop(l.imprint.setupFeeKop) } : null,
      image: l.image,
      description: l.description,
    })),
    totals: {
      goods: fromKop(snapshot.totals.goodsKop),
      setupFee: fromKop(snapshot.totals.setupFeeKop),
      total: fromKop(snapshot.totals.totalKop),
    },
  };
}
