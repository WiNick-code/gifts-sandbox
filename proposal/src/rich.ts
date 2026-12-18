// Ограниченный rich-text. Схема закрыта намеренно: абзацы, заголовки, списки, жирный,
// курсив, подчёркивание, выравнивание, ссылка. Таблиц, цветов и шрифтов нет — именно они
// расходятся между web, PDF и Word.
//
// HTML собирается только из известных узлов, текст экранируется: richToHtml безопасен по
// построению. normalizeRich — граница доверия: всё, что пришло от редактора или запросом,
// проходит через неё, неизвестное отбрасывается.

import type { RichBlock, RichDoc, RichMark, RichPara, RichText } from './types.ts';

export const RICH_MAX_CHARS = 20000;
export const RICH_MAX_BLOCKS = 200;

const MARKS: RichMark[] = ['b', 'i', 'u'];
const RICH_ENTITIES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

const escapeHtml = (s: string): string => s.replace(/[&<>"']/g, (ch) => RICH_ENTITIES[ch]);

// Ссылка допустима только с понятной схемой: javascript: и data: в документ не проходят.
export function safeHref(href: unknown): string | undefined {
  if (typeof href !== 'string') return undefined;
  const trimmed = href.trim();
  if (/^https?:\/\//i.test(trimmed) || /^mailto:/i.test(trimmed)) return trimmed.slice(0, 500);
  return undefined;
}

// ---- нормализация: неизвестный JSON → RichDoc или null ----

const normalizeText = (node: unknown): RichText[] => {
  if (typeof node === 'string') return node ? [{ type: 'text', text: node }] : [];
  if (!node || typeof node !== 'object') return [];
  const n = node as Record<string, unknown>;
  if (n.type === 'hardBreak') return [{ type: 'text', text: '\n' }];
  if (n.type !== 'text' || typeof n.text !== 'string' || !n.text) return [];
  const text: RichText = { type: 'text', text: n.text };
  // Выделения приходят двумя формами: массивом marks (ProseMirror) и плоскими флагами
  // {bold, italic, underline} — так их отдаёт редактор. Берём обе.
  const marks = new Set<RichMark>();
  if (Array.isArray(n.marks)) for (const m of n.marks) if (MARKS.includes(m as RichMark)) marks.add(m as RichMark);
  const flat: Array<[string, RichMark]> = [['b', 'b'], ['bold', 'b'], ['i', 'i'], ['italic', 'i'], ['u', 'u'], ['underline', 'u']];
  for (const [flag, mark] of flat) if (n[flag] === true) marks.add(mark);
  if (marks.size) text.marks = MARKS.filter((m) => marks.has(m));
  const href = safeHref(n.href ?? n.link);
  if (href) text.href = href;
  return [text];
};

const normalizeInline = (nodes: unknown): RichText[] => {
  const list = Array.isArray(nodes) ? nodes : typeof nodes === 'string' ? [nodes] : [];
  return list.flatMap(normalizeText);
};

const normalizeBlock = (node: unknown): RichBlock | null => {
  if (typeof node === 'string') return node.trim() ? { type: 'p', content: normalizeInline(node) } : null;
  if (!node || typeof node !== 'object') return null;
  const n = node as Record<string, unknown>;
  const content = normalizeInline(n.content ?? n.text ?? n.items);
  if ((n.type === 'h2' || n.type === 'h3') && content.length) return { type: n.type, content };
  if ((n.type === 'ul' || n.type === 'ol') && Array.isArray(n.items)) {
    const items = n.items.map(normalizeInline).filter((c) => c.length);
    return items.length ? { type: n.type, items } : null;
  }
  if (n.type === 'p' || n.type === 'paragraph' || n.type == null) {
    if (!content.length) return null;
    const p: RichPara = { type: 'p', content };
    // Выравнивание приходит полем align, textAlign или в attrs.textAlign (ProseMirror).
    const attrs = n.attrs && typeof n.attrs === 'object' ? (n.attrs as Record<string, unknown>) : {};
    const align = n.align ?? n.textAlign ?? attrs.textAlign;
    if (align === 'left' || align === 'center' || align === 'right') p.align = align;
    return p;
  }
  return null;
};

export function normalizeRich(input: unknown): RichDoc | null {
  if (input == null) return null;
  const raw = Array.isArray(input)
    ? input
    : typeof input === 'object' && Array.isArray((input as RichDoc).content)
      ? (input as RichDoc).content
      : typeof input === 'string'
        ? [input]
        : null;
  if (!raw) return null;
  const blocks: RichBlock[] = [];
  for (const node of raw.slice(0, RICH_MAX_BLOCKS)) {
    const block = normalizeBlock(node);
    if (block) blocks.push(block);
  }
  if (!blocks.length) return null;
  const doc: RichDoc = { type: 'doc', content: blocks };
  if (richToPlain(doc).length > RICH_MAX_CHARS) return null;
  return doc;
}

export function isRichDoc(value: unknown): value is RichDoc {
  if (!value || typeof value !== 'object') return false;
  const v = value as RichDoc;
  return v.type === 'doc' && Array.isArray(v.content);
}

// ---- преобразования ----

export function plainToRich(text: string): RichDoc {
  const content = String(text ?? '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .map((line): RichPara => ({ type: 'p', content: [{ type: 'text', text: line }] }));
  return { type: 'doc', content: content.length ? content : [{ type: 'p', content: [{ type: 'text', text: '' }] }] };
}

export function richToPlain(doc: RichDoc | null | undefined): string {
  if (!doc) return '';
  return doc.content
    .map((b) => {
      const inline = (nodes: RichText[]): string => nodes.map((n) => n.text).join('');
      if ('items' in b) return b.items.map(inline).join('\n');
      return inline(b.content);
    })
    .join('\n')
    .trim();
}

const renderInline = (nodes: RichText[]): string =>
  nodes
    .map((n) => {
      let html = escapeHtml(n.text).replace(/\n/g, '<br>');
      if (n.marks?.includes('u')) html = `<u>${html}</u>`;
      if (n.marks?.includes('i')) html = `<em>${html}</em>`;
      if (n.marks?.includes('b')) html = `<strong>${html}</strong>`;
      const href = safeHref(n.href);
      return href
        ? `<a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer">${html}</a>`
        : html;
    })
    .join('');

export function richToHtml(doc: RichDoc | null | undefined): string {
  if (!doc) return '';
  return doc.content
    .map((b) => {
      if ('items' in b) {
        const tag = b.type;
        return `<${tag}>${b.items.map((it) => `<li>${renderInline(it)}</li>`).join('')}</${tag}>`;
      }
      if (b.type === 'p') {
        const cls = b.align && b.align !== 'left' ? ` class="kp-a-${b.align}"` : '';
        return `<p${cls}>${renderInline(b.content)}</p>`;
      }
      return `<${b.type}>${renderInline(b.content)}</${b.type}>`;
    })
    .join('');
}
