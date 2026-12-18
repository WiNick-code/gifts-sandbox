// Шаблоны КП: манифесты блоков. Шаблон говорит, какие блоки есть, в каком порядке, какие
// редактируются и как блок ложится в каждый формат (html.ts, xlsx.ts, docx.ts).
//
// Ключи семантические, а не позиционные: правка «item.12_silk_100_1.description» остаётся
// при смене шаблона и при перестановке позиций, потому что привязана к строке, а не к номеру.
// Excel — «другой вид шаблонов»: таблица спецификации, без вёрстки документа.

import type { BlockDef, Template } from './types.ts';

export const ITEM_FIELDS: BlockDef[] = [
  { key: 'name', type: 'text', label: 'Наименование', editable: true },
  { key: 'description', type: 'rich', label: 'Описание', editable: true },
  { key: 'image', type: 'image', label: 'Фотография', editable: true },
];

export const SELLER_BLOCK: BlockDef = { key: 'seller.brand', type: 'text', label: 'Подпись продавца', editable: true };
export const SELLER_LOGO: BlockDef = { key: 'seller.logo', type: 'image', label: 'Логотип', editable: true };
export const SELLER_CONTACTS: BlockDef = { key: 'seller.contacts', type: 'rich', label: 'Контакты', editable: true };
export const TITLE: BlockDef = { key: 'doc.title', type: 'text', label: 'Заголовок', editable: true, setting: 'title' };
export const RECIPIENT: BlockDef = { key: 'doc.recipient', type: 'text', label: 'Получатель', editable: true, setting: 'recipient' };
export const INTRO: BlockDef = { key: 'doc.intro', type: 'rich', label: 'Вступительный текст', editable: true };
export const ITEMS: BlockDef = { key: 'items', type: 'items', label: 'Спецификация', editable: false };
export const TOTALS: BlockDef = { key: 'totals', type: 'totals', label: 'Итоги', editable: false };
export const TERMS: BlockDef = { key: 'doc.terms', type: 'rich', label: 'Условия', editable: true };
export const DISCLAIMER: BlockDef = { key: 'disclaimer', type: 'disclaimer', label: 'О ценах и дате', editable: false };

export const TEMPLATES: Template[] = [
  {
    id: 'document',
    name: 'Документ',
    description: 'Таблица спецификации с миниатюрами — для закупок и согласования бюджета',
    layout: 'document',
    withImages: true,
    blocks: [SELLER_BLOCK, TITLE, RECIPIENT, INTRO, ITEMS, TOTALS, TERMS, DISCLAIMER, SELLER_LOGO, SELLER_CONTACTS],
  },
  {
    id: 'catalog',
    name: 'Каталог',
    description: 'Крупные фотографии и описания — когда клиент выбирает подарки',
    layout: 'catalog',
    withImages: true,
    blocks: [SELLER_BLOCK, SELLER_LOGO, TITLE, RECIPIENT, INTRO, ITEMS, TOTALS, TERMS, DISCLAIMER, SELLER_CONTACTS],
  },
  {
    id: 'brief',
    name: 'Краткий',
    description: 'Одна страница без фотографий: цены, количества и сроки',
    layout: 'brief',
    withImages: false,
    blocks: [SELLER_BLOCK, TITLE, RECIPIENT, ITEMS, TOTALS, DISCLAIMER, SELLER_CONTACTS],
  },
];

// Все статические блоки (объединение по шаблонам): по ним проверяются ключи правок —
// правка остаётся законной, даже если в текущем шаблоне блока нет.
export const STATIC_BLOCKS: BlockDef[] = TEMPLATES.flatMap((t) => t.blocks).filter(
  (b, i, all) => all.findIndex((x) => x.key === b.key) === i,
);

export const ITEM_BLOCKS: BlockDef[] = ITEM_FIELDS.map((f) => ({
  key: `item.*.${f.key}`,
  type: f.type,
  label: f.label,
  editable: f.editable,
}));

export function templateById(id: unknown): Template {
  return TEMPLATES.find((t) => t.id === id) ?? TEMPLATES[0];
}

// Есть ли в шаблоне место для поля позиции (в «Кратком» фотографий нет).
export function templateHasField(template: Template, field: string): boolean {
  return template.blocks.some((b) => b.key === 'items') && (template.withImages || field !== 'image');
}
