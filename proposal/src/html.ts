// HTML документа КП: то, что видит читатель — в предпросмотре конструктора, на публичной странице
// и в печати (PDF). Один и тот же HTML для всех трёх: режим задаёт только служебные атрибуты:
// «edit» — блоки помечены для редактора, «view» — позиции помечены для аналитики.

import type { RenderMode, ResolvedDocument, ResolvedItem, SnapshotImage } from './types.ts';
import { formatInt } from './text.ts';
import { formatDateRu } from './date.ts';
import { KP_CSS } from './kp-css.ts';

const KP_ENTITIES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const esc = (s: unknown): string => String(s ?? '').replace(/[&<>"']/g, (ch) => KP_ENTITIES[ch]);

const kpMoneyFmt = (rub: number): string => `${formatInt(rub)} ₽`;

// Служебные атрибуты блока: в режиме правки редактор находит блоки по data-kp-block.
function kpBlock(key: string, type: string, mode: RenderMode, overridden: boolean): string {
  if (mode !== 'edit') return '';
  return ` data-kp-block="${esc(key)}" data-kp-type="${type}"${overridden ? ' data-kp-overridden="1"' : ''}`;
}

function kpImage(img: SnapshotImage, alt: string, block: string | null, mode: RenderMode, overridden = false): string {
  const attrs = block && mode === 'edit' ? kpBlock(block, 'image', mode, overridden) : '';
  return `<img src="${esc(img.dataUrl)}" alt="${esc(alt)}" loading="lazy"${attrs}>`;
}

const itemAttrs = (it: ResolvedItem, mode: RenderMode): string => (mode === 'view' ? ` data-kp-item="${it.position}" id="kp-item-${it.position}"` : '');
const itemKey = (it: ResolvedItem, field: string): string => `item.${it.lineId}.${field}`;

const imprintCell = (it: ResolvedItem): string =>
  it.imprint
    ? `${esc(it.imprint.name)}${it.imprint.setupFee > 0 ? `<span class="kp-sub">приладка ${kpMoneyFmt(it.imprint.setupFee)}</span>` : ''}`
    : '<span class="kp-sub">без нанесения</span>';

function kpItemsTable(doc: ResolvedDocument, mode: RenderMode, withImages: boolean): string {
  const head = withImages ? '<th class="kp-n">№</th><th class="kp-thumb" aria-label="Фото"></th>' : '<th class="kp-n">№</th>';
  const rows = doc.items
    .map((it) => {
      const thumb = withImages
        ? `<td class="kp-thumb">${kpImage(it.image, it.name, itemKey(it, 'image'), mode, it.imageOverridden)}</td>`
        : '';
      return (
        `<tr class="kp-item"${itemAttrs(it, mode)}><td class="kp-n" data-label="№">${it.position}</td>${thumb}` +
        `<td class="kp-name" data-label="Наименование"><span${kpBlock(itemKey(it, 'name'), 'text', mode, it.nameOverridden)}>${esc(it.name)}</span>` +
        (it.descriptionText ? `<span class="kp-desc"${kpBlock(itemKey(it, 'description'), 'rich', mode, it.descriptionOverridden)}>${it.descriptionHtml}</span>` : '') +
        `</td><td data-label="Нанесение">${imprintCell(it)}</td>` +
        `<td class="kp-num" data-label="Кол-во">${formatInt(it.qty)}</td>` +
        `<td class="kp-num" data-label="Цена за шт.">${kpMoneyFmt(it.unitPrice)}</td>` +
        `<td class="kp-num kp-sum" data-label="Сумма">${kpMoneyFmt(it.total)}</td></tr>`
      );
    })
    .join('');
  return (
    `<table class="kp-table"><thead><tr>${head}<th>Наименование</th><th>Нанесение</th><th class="kp-num">Кол-во</th>` +
    `<th class="kp-num">Цена за шт.</th><th class="kp-num">Сумма</th></tr></thead><tbody>${rows}</tbody></table>`
  );
}

function kpCards(doc: ResolvedDocument, mode: RenderMode): string {
  return `<ol class="kp-cards">${doc.items
    .map(
      (it) =>
        `<li class="kp-item kp-card"${itemAttrs(it, mode)}>` +
        `<figure class="kp-photo">${kpImage(it.image, it.name, itemKey(it, 'image'), mode, it.imageOverridden)}</figure>` +
        `<div><p class="kp-pos">${String(it.position).padStart(2, '0')}</p>` +
        `<h2 class="kp-name"${kpBlock(itemKey(it, 'name'), 'text', mode, it.nameOverridden)}>${esc(it.name)}</h2>` +
        (it.descriptionText ? `<div class="kp-desc"${kpBlock(itemKey(it, 'description'), 'rich', mode, it.descriptionOverridden)}>${it.descriptionHtml}</div>` : '') +
        `<p class="kp-meta-line">${esc(imprintText(it))}</p>` +
        `<p class="kp-price"><span>${formatInt(it.qty)} ${esc(it.unit)}</span><span>× ${kpMoneyFmt(it.unitPrice)}</span>` +
        `<strong class="kp-sum">${kpMoneyFmt(it.total)}</strong></p></div></li>`,
    )
    .join('')}</ol>`;
}

function imprintText(it: ResolvedItem): string {
  if (!it.imprint) return 'Без нанесения';
  return [it.imprint.name, it.imprint.setupFee > 0 ? `приладка ${kpMoneyFmt(it.imprint.setupFee)}` : '', `${it.imprint.productionDays} раб. дн.`].filter(Boolean).join(' · ');
}

function kpTotals(doc: ResolvedDocument): string {
  return (
    `<div class="kp-totals"><dl>` +
    `<div><dt>Товары с нанесением</dt><dd>${kpMoneyFmt(doc.totals.goods)}</dd></div>` +
    (doc.totals.setupFee > 0 ? `<div><dt>Приладка, разово</dt><dd>${kpMoneyFmt(doc.totals.setupFee)}</dd></div>` : '') +
    `<div class="kp-grand"><dt>Итого</dt><dd>${kpMoneyFmt(doc.totals.total)}</dd></div></dl></div>`
  );
}

export function renderHtml(doc: ResolvedDocument, mode: RenderMode = 'view'): string {
  const has = (key: string): boolean => doc.blocks.some((b) => b.key === key);
  const block = (key: string) => doc.blocks.find((b) => b.key === key);
  const intro = block('doc.intro');
  const terms = block('doc.terms');
  const contacts = block('seller.contacts');
  const title = block('doc.title');
  const brand = block('seller.brand');
  const recipient = block('doc.recipient');
  const meta = [doc.number ? `№ ${doc.number}` : '', `от ${formatDateRu(doc.date)}`].filter(Boolean).join(' · ');
  const style = `--kp-accent:${esc(doc.seller.accent)};--kp-on-accent:${esc(doc.seller.onAccent)}`;
  const logo = doc.seller.logo;

  return (
    `<section class="kp kp-${doc.template.layout}${mode === 'edit' ? ' kp-edit' : ''}" data-kp-layout="${doc.template.layout}" style="${style}">` +
    `<header class="kp-head"><div>` +
    `<p class="kp-brand"${kpBlock('seller.brand', 'text', mode, Boolean(brand?.overridden))}>${esc(doc.seller.brand)}</p>` +
    (contacts ? `<div class="kp-contacts"${kpBlock('seller.contacts', 'rich', mode, contacts.overridden)}>${contacts.html}</div>` : '') +
    `</div><div>` +
    `<h1 class="kp-title"${kpBlock('doc.title', 'text', mode, Boolean(title?.overridden))}>${esc(doc.title)}</h1>` +
    `<p class="kp-meta">${esc(meta)}</p>` +
    (recipient ? `<p class="kp-to"${kpBlock('doc.recipient', 'text', mode, false)}>${recipient.value ? `Кому: ${esc(recipient.value)}` : ''}</p>` : '') +
    `</div></header>` +
    `<hr class="kp-rule">` +
    (intro ? `<div class="kp-intro"${kpBlock('doc.intro', 'rich', mode, intro.overridden)}>${intro.html}</div>` : '') +
    (doc.template.layout === 'catalog' ? kpCards(doc, mode) : kpItemsTable(doc, mode, doc.template.withImages)) +
    kpTotals(doc) +
    // условия и оговорка — один хвост: на печати не разрываются между страницами
    `<div class="kp-tail">` +
    (terms ? `<div class="kp-terms"${kpBlock('doc.terms', 'rich', mode, terms.overridden)}>${terms.html}</div>` : '') +
    `<p class="kp-disclaimer">${esc(doc.disclaimer)}</p>` +
    (has('seller.logo') && logo ? `<footer class="kp-foot">${kpImage(logo, doc.seller.brand, 'seller.logo', mode, doc.seller.logoOverridden)}</footer>` : '') +
    `</div>` +
    `</section>`
  );
}

export function kpStyles(): string {
  return `<style>${KP_CSS}</style>`;
}

// Страница для печати и для PDF: тот же HTML документа в минимальной обёртке. На сервере её
// печатает Chromium (proposal-pdf.js), статическая страница открывает в новом окне — и браузер
// сохраняет как PDF через «Печать». Картинки — data:-URI, внешних запросов нет.
export function printHtml(doc: ResolvedDocument): string {
  return `<!DOCTYPE html><html lang="ru"><head><meta charset="utf-8"><title>${esc(doc.title)}</title>${kpStyles()}</head><body>${renderHtml(doc, 'view')}</body></html>`;
}
