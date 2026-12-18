// Excel: спецификация КП как .xlsx без внешних библиотек. Один лист «Спецификация»: шапка
// документа, таблица позиций с формулами «количество × цена + приладка», итог с SUM и плашка о ценах.
// Excel — «другой вид шаблонов»: таблица без вёрстки документа, одна на все три шаблона КП.

import type { ResolvedDocument } from './types.ts';
import { isRichDoc, richToPlain } from './rich.ts';
import { formatDateRu } from './date.ts';
import { xmlEscape } from './xml.ts';
import { zipStore } from './zip.ts';

// Стили ячеек (styles.xml): 0 обычная, 1 шапка таблицы, 2 текст в рамке, 3 деньги, 4 целое по центру,
// 5 заголовок, 6 жирный, 7 итог, 8 текст с переносом без рамки.
const STYLES_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<numFmts count="1"><numFmt numFmtId="164" formatCode="#,##0.00"/></numFmts>
<fonts count="3"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="14"/><name val="Calibri"/></font></fonts>
<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFEFEFEF"/><bgColor indexed="64"/></patternFill></fill></fills>
<borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border><border><left style="thin"><color rgb="FFB9C0CB"/></left><right style="thin"><color rgb="FFB9C0CB"/></right><top style="thin"><color rgb="FFB9C0CB"/></top><bottom style="thin"><color rgb="FFB9C0CB"/></bottom><diagonal/></border></borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="9">
<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
<xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>
<xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf>
<xf numFmtId="164" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1"><alignment vertical="top"/></xf>
<xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="top"/></xf>
<xf numFmtId="0" fontId="2" fillId="0" borderId="0" xfId="0" applyFont="1"/>
<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>
<xf numFmtId="164" fontId="1" fillId="2" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1"/>
<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf>
</cellXfs>
<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`;

const enc = (s: string): Uint8Array => new TextEncoder().encode(s);
const col = (n: number): string => {
  let s = '';
  for (let m = n; m > 0; m = Math.floor((m - 1) / 26)) s = String.fromCharCode(65 + ((m - 1) % 26)) + s;
  return s;
};
const round2 = (n: number): number => Math.round(n * 100) / 100;

const textCell = (ref: string, s: string, style = 0): string =>
  `<c r="${ref}" s="${style}" t="inlineStr"><is><t xml:space="preserve">${xmlEscape(s)}</t></is></c>`;
const numCell = (ref: string, n: number, style = 0): string => `<c r="${ref}" s="${style}"><v>${n}</v></c>`;
const formulaCell = (ref: string, f: string, cached: number, style = 3): string =>
  `<c r="${ref}" s="${style}"><f>${xmlEscape(f)}</f><v>${cached}</v></c>`;
const row = (r: number, cells: string[]): string => `<row r="${r}">${cells.join('')}</row>`;

const richOf = (doc: ResolvedDocument, key: string): string => {
  const block = doc.blocks.find((b) => b.key === key);
  return block && isRichDoc(block.value) ? richToPlain(block.value) : '';
};

export function buildXlsx(doc: ResolvedDocument): Uint8Array {
  const rows: string[] = [];
  const merges: string[] = [];
  let r = 1;
  rows.push(row(r++, [textCell(`A1`, doc.seller.brand, 5)]));
  rows.push(row(r++, [textCell(`A2`, [doc.title, doc.number ? `№ ${doc.number}` : ''].filter(Boolean).join(' '), 6)]));
  const recipient = [doc.recipient.company, doc.recipient.person].filter(Boolean).join(', ');
  if (recipient) rows.push(row(r++, [textCell(`A${r - 1}`, `Кому: ${recipient}`)]));
  rows.push(row(r++, [textCell(`A${r - 1}`, `От: ${formatDateRu(doc.date)}`)]));
  // Длинные тексты занимают всю ширину листа: объединённая ячейка A:H и высота по числу строк —
  // Excel не подбирает высоту для объединённых ячеек сам.
  const wideText = (s: string): void => {
    const lines = s.split('\n').reduce((n, para) => n + Math.max(1, Math.ceil(para.length / 120)), 0);
    merges.push(`A${r}:H${r}`);
    rows.push(`<row r="${r}" ht="${lines * 15 + 4}" customHeight="1">${textCell(`A${r}`, s, 8)}</row>`);
    r += 1;
  };
  const intro = richOf(doc, 'doc.intro');
  if (intro) wideText(intro);
  r += 1;

  const headerRow = r;
  rows.push(row(r++, ['№', 'Артикул', 'Наименование', 'Нанесение', 'Кол-во', 'Цена за шт., ₽', 'Приладка, ₽', 'Сумма, ₽'].map((h, i) => textCell(`${col(i + 1)}${headerRow}`, h, 1))));
  const first = r;
  for (const it of doc.items) {
    const imprint = it.imprint ? [it.imprint.name, it.imprint.setupFee > 0 ? `приладка ${it.imprint.setupFee.toLocaleString('ru-RU')} ₽` : ''].filter(Boolean).join(', ') : 'без нанесения';
    const setupFee = it.imprint?.setupFee ?? 0;
    rows.push(
      row(r, [
        numCell(`A${r}`, it.position, 4),
        textCell(`B${r}`, it.sku, 2),
        textCell(`C${r}`, it.descriptionText && it.descriptionText !== it.name ? `${it.name}\n${it.descriptionText}` : it.name, 2),
        textCell(`D${r}`, imprint, 2),
        numCell(`E${r}`, it.qty, 4),
        numCell(`F${r}`, round2(it.unitPrice)),
        numCell(`G${r}`, round2(setupFee)),
        formulaCell(`H${r}`, `E${r}*F${r}+G${r}`, round2(it.total)),
      ]),
    );
    r += 1;
  }
  const last = r - 1;
  rows.push(row(r++, [textCell(`C${r - 1}`, 'Итого', 6), formulaCell(`H${r - 1}`, `SUM(H${first}:H${last})`, round2(doc.totals.total), 7)]));
  r += 1;
  wideText(doc.disclaimer);
  const terms = richOf(doc, 'doc.terms');
  if (terms) wideText(terms);
  if (doc.seller.contactsHtml) wideText(stripHtml(doc.seller.contactsHtml));

  const widths = [5, 11, 46, 30, 9, 15, 13, 16];
  const sheet = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><cols>${widths
  .map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`)
  .join('')}</cols><sheetData>${rows.join('')}</sheetData>${
    merges.length ? `<mergeCells count="${merges.length}">${merges.map((m) => `<mergeCell ref="${m}"/>`).join('')}</mergeCells>` : ''
  }</worksheet>`;

  const ns = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
  const relNs = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  return zipStore([
    {
      name: '[Content_Types].xml',
      data: enc(
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
          '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>' +
          `<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>` +
          '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
          '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>',
      ),
    },
    {
      name: '_rels/.rels',
      data: enc(
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
          `<Relationship Id="rId1" Type="${relNs}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
      ),
    },
    {
      name: 'xl/workbook.xml',
      data: enc(
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="${ns}" xmlns:r="${relNs}"><sheets>` +
          `<sheet name="Спецификация" sheetId="1" r:id="rId1"/></sheets></workbook>`,
      ),
    },
    {
      name: 'xl/_rels/workbook.xml.rels',
      data: enc(
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
          `<Relationship Id="rId1" Type="${relNs}/worksheet" Target="worksheets/sheet1.xml"/>` +
          `<Relationship Id="rId2" Type="${relNs}/styles" Target="styles.xml"/></Relationships>`,
      ),
    },
    { name: 'xl/worksheets/sheet1.xml', data: enc(sheet) },
    { name: 'xl/styles.xml', data: enc(STYLES_XML) },
  ]);
}

const stripHtml = (html: string): string =>
  html
    .replace(/<\/(p|h2|h3|li)>/g, '\n')
    .replace(/<br\s*\/?>/g, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .trim();
