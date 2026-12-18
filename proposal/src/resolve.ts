// Сборка документа: снимок + правки + шаблон + настройки → разрешённый документ, не привязанный
// к формату. Единственная точка, где решается, что увидит читатель: html.ts, xlsx.ts и docx.ts
// только выводят то, что собрано здесь, — поэтому web, PDF, Excel и Word не расходятся.

import type { BlockDef, Overrides, ProposalSettings, ResolvedBlock, ResolvedDocument, ResolvedItem, RichDoc, Snapshot, Template } from './types.ts';
import { fromKop } from '../../engine/src/money.ts';
import { formatDateRu } from './date.ts';
import { isRichDoc, plainToRich, richToHtml, richToPlain } from './rich.ts';
import { clampMarkup } from './seller.ts';
import { pluralRu } from './text.ts';
import { templateById } from './templates.ts';
import { reprice } from './snapshot.ts';

const DEFAULT_TITLE = 'Коммерческое предложение';

const asRich = (value: unknown): RichDoc | null => (isRichDoc(value) ? value : null);
const asText = (value: unknown): string | null => (typeof value === 'string' && value.trim() ? value : null);
const sameRich = (a: RichDoc, b: RichDoc): boolean => JSON.stringify(a) === JSON.stringify(b);

const RESOLVE_ENTITIES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const escapePlain = (s: string): string => s.replace(/[&<>"']/g, (ch) => RESOLVE_ENTITIES[ch]).replace(/\n/g, '<br>');

export function defaultIntro(itemCount: number, productionDays: number): RichDoc {
  const lines = [`Подготовили для вас подборку из ${itemCount} ${pluralRu(itemCount, 'позиции', 'позиций', 'позиций')}. В ценах уже учтено нанесение логотипа.`];
  if (productionDays > 0) {
    lines.push(`Производство займёт до ${productionDays} ${pluralRu(productionDays, 'рабочего дня', 'рабочих дней', 'рабочих дней')} после согласования макетов.`);
  }
  return plainToRich(lines.join('\n'));
}

export function defaultTerms(productionDays: number): RichDoc {
  const items = [
    'Оплата — по счёту, условия и график согласуем отдельно.',
    'Доставка рассчитывается по адресу получателя и в сумме выше не учтена.',
    'Макеты проверяются на соответствие техтребованиям до запуска в работу.',
  ];
  if (productionDays > 0) {
    items.unshift(`Срок производства — до ${productionDays} ${pluralRu(productionDays, 'рабочего дня', 'рабочих дней', 'рабочих дней')} с момента согласования макетов.`);
  }
  const t = (text: string) => [{ type: 'text' as const, text }];
  return { type: 'doc', content: [{ type: 'h3', content: t('Условия') }, { type: 'ul', items: items.map(t) }] };
}

// Плашка о ценах: формулировка едина для web, PDF, Excel и Word.
export function disclaimerText(date: string, validUntil: string | null): string {
  const until = validUntil ? ` и до ${formatDateRu(validUntil)} включительно` : '';
  return `Цены действительны на дату формирования КП (${formatDateRu(date)})${until}. В ценах учтено нанесение; разовая приладка включена в итоговую сумму.`;
}

export function resolveDocument(
  snapshot: Snapshot,
  overrides: Overrides,
  template: Template | string,
  settings: Partial<ProposalSettings> = {},
): ResolvedDocument {
  const tpl = typeof template === 'string' ? templateById(template) : template;
  const markupPct = settings.markupPct == null ? snapshot.markupPct : clampMarkup(settings.markupPct, snapshot.markupPct);
  const snap = reprice(snapshot, markupPct);

  const items: ResolvedItem[] = snap.lines.map((line): ResolvedItem => {
    const name = asText(overrides[`item.${line.lineId}.name`]);
    const description = asRich(overrides[`item.${line.lineId}.description`]);
    const imageRef = asText(overrides[`item.${line.lineId}.image`]);
    const image = imageRef ? line.images.find((img) => img.ref === imageRef) : undefined;
    return {
      lineId: line.lineId,
      position: line.position,
      sku: line.sku,
      name: name ?? line.name,
      nameOverridden: Boolean(name),
      qty: line.qty,
      unit: line.unit,
      unitPrice: fromKop(line.unitKop),
      total: fromKop(line.totalKop),
      imprint: line.imprint
        ? { name: line.imprint.name, colors: line.imprint.colors, setupFee: fromKop(line.imprint.setupFeeKop), productionDays: line.imprint.productionDays }
        : null,
      image: image ?? line.image,
      imageOverridden: Boolean(image),
      descriptionHtml: description ? richToHtml(description) : escapePlain(line.description),
      descriptionText: description ? richToPlain(description) : line.description,
      descriptionOverridden: Boolean(description),
      sourceDescription: line.description,
    };
  });

  const productionDays = items.reduce((m, it) => Math.max(m, it.imprint?.productionDays ?? 0), 0);
  const sourceContacts = plainToRich(snap.seller.contacts);
  const brand = asText(overrides['seller.brand']) ?? snap.seller.brand;
  const contacts = asRich(overrides['seller.contacts']) ?? sourceContacts;
  const logoRef = asText(overrides['seller.logo']);
  const logo = logoRef ? (snap.assets.find((a) => a.ref === logoRef) ?? null) : snap.seller.logo;
  const intro = asRich(overrides['doc.intro']) ?? defaultIntro(items.length, productionDays);
  const terms = asRich(overrides['doc.terms']) ?? defaultTerms(productionDays);
  const title = (settings.title ?? '').trim() || DEFAULT_TITLE;
  const recipientCompany = (settings.recipientCompany ?? '').trim();
  const recipientPerson = (settings.recipientPerson ?? '').trim();

  // Блоки — в порядке шаблона; у каждого метка «изменён» и исходник, к которому вернёт «Сброс».
  const richOf = (def: BlockDef, value: RichDoc, source: RichDoc): ResolvedBlock => ({
    key: def.key,
    type: 'rich',
    label: def.label,
    editable: def.editable,
    value,
    html: richToHtml(value),
    overridden: !sameRich(value, source),
    source,
  });
  const textOf = (def: BlockDef, value: string, source: string, overridden: boolean): ResolvedBlock => ({
    key: def.key,
    type: 'text',
    label: def.label,
    editable: def.editable,
    value,
    html: '',
    overridden,
    source,
  });

  const blocks: ResolvedBlock[] = tpl.blocks.map((def): ResolvedBlock => {
    switch (def.key) {
      case 'seller.brand':
        return textOf(def, brand, snap.seller.brand, brand !== snap.seller.brand);
      case 'seller.logo':
        return {
          key: def.key,
          type: 'image',
          label: def.label,
          editable: def.editable,
          value: logo?.ref ?? null,
          html: '',
          overridden: Boolean(logoRef),
          source: snap.seller.logo?.ref ?? null,
        };
      case 'seller.contacts':
        return richOf(def, contacts, sourceContacts);
      case 'doc.title':
        return textOf(def, title, DEFAULT_TITLE, title !== DEFAULT_TITLE);
      case 'doc.recipient':
        return textOf(def, [recipientCompany, recipientPerson].filter(Boolean).join(', '), '', false);
      case 'doc.intro':
        return richOf(def, intro, defaultIntro(items.length, productionDays));
      case 'doc.terms':
        return richOf(def, terms, defaultTerms(productionDays));
      default:
        return { key: def.key, type: def.type, label: def.label, editable: def.editable, value: null, html: '', overridden: false, source: null };
    }
  });

  return {
    template: tpl,
    title,
    number: settings.number ?? '',
    date: snap.date,
    validUntil: snap.validUntil,
    recipient: { company: recipientCompany, person: recipientPerson },
    seller: {
      brand,
      brandOverridden: brand !== snap.seller.brand,
      contactsHtml: richToHtml(contacts),
      contactsOverridden: !sameRich(contacts, sourceContacts),
      logo,
      logoOverridden: Boolean(logoRef),
      accent: snap.seller.accent,
      onAccent: snap.seller.onAccent,
    },
    items,
    totals: {
      goods: fromKop(snap.totals.goodsKop),
      setupFee: fromKop(snap.totals.setupFeeKop),
      total: fromKop(snap.totals.totalKop),
    },
    blocks,
    disclaimer: disclaimerText(snap.date, snap.validUntil),
    markupPct,
    productionDays,
  };
}

// Значение блока по ключу — для панели редактора: что стоит сейчас и что является исходником.
export function blockByKey(doc: ResolvedDocument, key: string): ResolvedBlock | undefined {
  return doc.blocks.find((b) => b.key === key);
}

export function itemBlockByKey(doc: ResolvedDocument, key: string): { item: ResolvedItem; field: 'name' | 'description' | 'image' } | null {
  const m = key.match(/^item\.(.+)\.(name|description|image)$/);
  if (!m) return null;
  const item = doc.items.find((it) => it.lineId === m[1]);
  return item ? { item, field: m[2] as 'name' | 'description' | 'image' } : null;
}
