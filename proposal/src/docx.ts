// Word: КП как .docx без внешних библиотек. Разметка WordprocessingML собирается из того же
// разрешённого документа, что и HTML: заголовки, текст с тремя выделениями и ссылками, списки,
// таблица спецификации («Документ» и «Краткий») или карточки с фотографиями («Каталог»).
//
// Картинки передаются снаружи байтами PNG/JPEG (images[ref]) — SVG Word не встраивает, поэтому
// сервер читает готовые PNG из seed/product-png, а страница растеризует SVG на canvas.

import type { ResolvedDocument, ResolvedItem, RichDoc, RichText } from './types.ts';
import { formatMoney } from './text.ts';
import { formatDateRu } from './date.ts';
import { imageSize } from './image.ts';
import { isRichDoc } from './rich.ts';
import { xmlEscape } from './xml.ts';
import { zipStore } from './zip.ts';

export interface DocxImage {
  bytes: Uint8Array;
  mime: 'image/png' | 'image/jpeg';
}

interface DocxPackage {
  rels: Array<{ id: string; type: string; target: string; external: boolean }>;
  media: Array<{ name: string; mime: string; bytes: Uint8Array }>;
}

const W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const REL_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const REL_HYPERLINK = `${REL_NS}/hyperlink`;
const REL_IMAGE = `${REL_NS}/image`;
const PAGE_WIDTH = 11906; // A4 в twips
const PAGE_MARGIN = 1134;
const TEXT_WIDTH = PAGE_WIDTH - PAGE_MARGIN * 2;
const LOGO_CX = 1100000; // ширина логотипа в EMU — около 3 см

const dxEnc = (s: string): Uint8Array => new Uint8Array(new TextEncoder().encode(s));

function dxAddRel(pkg: DocxPackage, type: string, target: string, external = false): string {
  const id = `rId${pkg.rels.length + 3}`; // rId1 и rId2 — styles и numbering
  pkg.rels.push({ id, type, target, external });
  return id;
}

interface RunStyle {
  b?: boolean;
  i?: boolean;
  u?: boolean;
  link?: boolean;
  color?: string;
  size?: number; // полупункты
}

function dxRun(text: string, o: RunStyle = {}): string {
  const pr: string[] = [];
  if (o.link) pr.push('<w:rStyle w:val="Hyperlink"/>');
  if (o.b) pr.push('<w:b/>');
  if (o.i) pr.push('<w:i/>');
  if (o.u) pr.push('<w:u w:val="single"/>');
  if (o.color) pr.push(`<w:color w:val="${o.color}"/>`);
  if (o.size) pr.push(`<w:sz w:val="${o.size}"/>`);
  const rpr = pr.length ? `<w:rPr>${pr.join('')}</w:rPr>` : '';
  const pieces = text.split('\n').map((part) => `<w:t xml:space="preserve">${xmlEscape(part)}</w:t>`).join('<w:br/>');
  return `<w:r>${rpr}${pieces}</w:r>`;
}

function dxInline(nodes: RichText[], pkg: DocxPackage): string {
  return nodes
    .map((n) => {
      const style: RunStyle = {
        b: n.marks?.includes('b'),
        i: n.marks?.includes('i'),
        u: n.marks?.includes('u') || Boolean(n.href),
        link: Boolean(n.href),
      };
      if (!n.href) return dxRun(n.text, style);
      const id = dxAddRel(pkg, REL_HYPERLINK, n.href, true);
      return `<w:hyperlink r:id="${id}">${dxRun(n.text, style)}</w:hyperlink>`;
    })
    .join('');
}

interface ParaStyle {
  style?: string;
  align?: string;
  list?: 'ul' | 'ol';
  before?: number;
  after?: number;
  keepNext?: boolean;
}

// Порядок детей w:pPr — по схеме WordprocessingML: pStyle, keepNext, numPr, spacing, jc.
function dxPara(inner: string, o: ParaStyle = {}): string {
  const pr: string[] = [];
  if (o.style) pr.push(`<w:pStyle w:val="${o.style}"/>`);
  if (o.keepNext) pr.push('<w:keepNext/>');
  if (o.list) pr.push(`<w:numPr><w:ilvl w:val="0"/><w:numId w:val="${o.list === 'ul' ? 1 : 2}"/></w:numPr>`);
  if (o.before != null || o.after != null) {
    pr.push(`<w:spacing${o.before != null ? ` w:before="${o.before}"` : ''}${o.after != null ? ` w:after="${o.after}"` : ''}/>`);
  }
  if (o.align) pr.push(`<w:jc w:val="${o.align}"/>`);
  return `<w:p>${pr.length ? `<w:pPr>${pr.join('')}</w:pPr>` : ''}${inner}</w:p>`;
}

// Перенос строки внутри абзаца — отдельный прогон: вне w:r элемент w:br недействителен.
const dxBr = '<w:r><w:br/></w:r>';

function dxRich(doc: RichDoc, pkg: DocxPackage): string {
  return doc.content
    .map((b) => {
      if ('items' in b) return b.items.map((it) => dxPara(dxInline(it, pkg), { list: b.type, after: 60 })).join('');
      if (b.type === 'p') return dxPara(dxInline(b.content, pkg), { align: b.align === 'center' ? 'center' : b.align === 'right' ? 'right' : undefined });
      return dxPara(dxInline(b.content, pkg), { style: b.type === 'h2' ? 'Heading1' : 'Heading2', keepNext: true });
    })
    .join('');
}

function dxImage(pkg: DocxPackage, bytes: Uint8Array, mime: string, maxCx: number, id: number): string {
  const kind = mime === 'image/png' ? 'png' : 'jpeg';
  const size = imageSize(bytes, kind) ?? { width: 1, height: 1 };
  const cx = maxCx;
  const cy = Math.round((maxCx * size.height) / size.width);
  const name = `image${pkg.media.length + 1}.${kind}`;
  pkg.media.push({ name, mime, bytes });
  const rid = dxAddRel(pkg, REL_IMAGE, `media/${name}`);
  return (
    `<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${cx}" cy="${cy}"/>` +
    `<wp:effectExtent l="0" t="0" r="0" b="0"/><wp:docPr id="${id}" name="${name}"/>` +
    `<wp:cNvGraphicFramePr><a:graphicFrameLocks noChangeAspect="1"/></wp:cNvGraphicFramePr>` +
    `<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">` +
    `<pic:pic><pic:nvPicPr><pic:cNvPr id="${id}" name="${name}"/><pic:cNvPicPr/></pic:nvPicPr>` +
    `<pic:blipFill><a:blip r:embed="${rid}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>` +
    `<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>` +
    `</pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`
  );
}

const imprintLine = (it: ResolvedItem): string =>
  it.imprint
    ? [it.imprint.name, it.imprint.setupFee > 0 ? `приладка ${formatMoney(it.imprint.setupFee)}` : ''].filter(Boolean).join(', ')
    : 'без нанесения';

// Ячейка таблицы: paragraphs — готовые элементы <w:p> (для карточек их несколько);
// span — сколько колонок сетки ячейка занимает (для строки «Итого»).
function dxCell(width: number, paragraphs: string, o: { shade?: boolean; span?: number } = {}): string {
  const pr =
    `<w:tcW w:w="${width}" w:type="dxa"/>${o.span ? `<w:gridSpan w:val="${o.span}"/>` : ''}` +
    `${o.shade ? '<w:shd w:val="clear" w:color="auto" w:fill="EFEFEF"/>' : ''}<w:vAlign w:val="center"/>`;
  return `<w:tc><w:tcPr>${pr}</w:tcPr>${paragraphs}</w:tc>`;
}

// Фиксированная раскладка: Word и средства просмотра держат ширины колонок, а не подгоняют их под текст.
const DX_TABLE_PR = `<w:tblLayout w:type="fixed"/>`;

const cellText = (text: string, style: RunStyle, align?: string): string => dxPara(dxRun(text, style), { align, after: 0 });

function dxTable(doc: ResolvedDocument): string {
  const widths = [620, 3262, 2100, 900, 1350, TEXT_WIDTH - 620 - 3262 - 2100 - 900 - 1350];
  const grid = `<w:tblGrid>${widths.map((w) => `<w:gridCol w:w="${w}"/>`).join('')}</w:tblGrid>`;
  const head = ['№', 'Наименование', 'Нанесение', 'Кол-во', 'Цена за шт.', 'Сумма'];
  const headAlign = (i: number): string | undefined => (i > 2 ? 'right' : i === 0 ? 'center' : undefined);
  const rows = [
    `<w:tr><w:trPr><w:tblHeader/><w:cantSplit/></w:trPr>${head.map((h, i) => dxCell(widths[i], cellText(h, { b: true }, headAlign(i)), { shade: true })).join('')}</w:tr>`,
  ];
  for (const it of doc.items) {
    const nameRuns =
      dxRun(it.name, { b: true }) +
      (it.descriptionText && it.descriptionText !== it.name ? dxBr + dxRun(it.descriptionText, { color: '5C6470', size: 20 }) : '');
    rows.push(
      `<w:tr><w:trPr><w:cantSplit/></w:trPr>${[
        dxCell(widths[0], cellText(String(it.position), {}, 'center')),
        dxCell(widths[1], dxPara(nameRuns, { after: 0 })),
        dxCell(widths[2], cellText(imprintLine(it), {})),
        dxCell(widths[3], cellText(String(it.qty), {}, 'right')),
        dxCell(widths[4], cellText(formatMoney(it.unitPrice), {}, 'right')),
        dxCell(widths[5], cellText(formatMoney(it.total), { b: true }, 'right')),
      ].join('')}</w:tr>`,
    );
  }
  const sumLabel = widths.slice(0, 4).reduce((s, w) => s + w, 0);
  const total =
    `<w:tr><w:trPr><w:cantSplit/></w:trPr>${dxCell(sumLabel, cellText('Итого', { b: true }, 'right'), { shade: true, span: 4 })}` +
    `${dxCell(widths[4], cellText(doc.totals.setupFee > 0 ? formatMoney(doc.totals.goods) : '', {}), { shade: true })}` +
    `${dxCell(widths[5], cellText(formatMoney(doc.totals.total), { b: true }, 'right'), { shade: true })}</w:tr>`;
  return (
    `<w:tbl><w:tblPr><w:tblStyle w:val="TableGrid"/><w:tblW w:w="${TEXT_WIDTH}" w:type="dxa"/>${DX_TABLE_PR}` +
    `<w:tblLook w:val="04A0" w:firstRow="1" w:lastRow="0" w:firstColumn="0" w:lastColumn="0" w:noHBand="0" w:noVBand="1"/></w:tblPr>` +
    `${grid}${rows.join('')}${total}</w:tbl>`
  );
}

// «Каталог»: по карточке на позицию — фотография слева, название, описание, цена справа.
function dxCards(doc: ResolvedDocument, images: Record<string, DocxImage>, pkg: DocxPackage): string {
  const photo = 2400;
  const widths = [photo, TEXT_WIDTH - photo];
  const grid = `<w:tblGrid>${widths.map((w) => `<w:gridCol w:w="${w}"/>`).join('')}</w:tblGrid>`;
  return doc.items
    .map((it, n) => {
      const img = images[it.image.ref];
      const photoPara = img ? dxPara(dxImage(pkg, img.bytes, img.mime, photo * 635, n + 1), { align: 'center', after: 0 }) : dxPara(dxRun(''), { after: 0 });
      const text = [
        dxPara(dxRun(`${it.position}. ${it.name}`, { b: true, size: 26 }), { after: 80 }),
        ...it.descriptionText.split(/\n/).filter((p) => p.trim() && p.trim() !== it.name).map((p) => dxPara(dxRun(p, { color: '333A45' }), { after: 80 })),
        dxPara(dxRun(imprintLine(it), { color: '5C6470', size: 20 }), { after: 40 }),
        dxPara(dxRun(`${it.qty} ${it.unit} × ${formatMoney(it.unitPrice)}`, { size: 20 }), { after: 40 }),
        dxPara(dxRun(formatMoney(it.total), { b: true, size: 26 }), { after: 0 }),
      ].join('');
      return (
        `<w:tbl><w:tblPr><w:tblW w:w="${TEXT_WIDTH}" w:type="dxa"/>${DX_TABLE_PR}<w:tblCellMar><w:left w:w="0" w:type="dxa"/><w:right w:w="160" w:type="dxa"/></w:tblCellMar>` +
        `<w:tblLook w:val="0000" w:firstRow="0" w:lastRow="0" w:firstColumn="0" w:lastColumn="0" w:noHBand="0" w:noVBand="1"/></w:tblPr>${grid}` +
        `<w:tr><w:trPr><w:cantSplit/></w:trPr>${dxCell(widths[0], photoPara)}${dxCell(widths[1], text)}</w:tr></w:tbl>` +
        dxPara(dxRun(''), { after: 160 })
      );
    })
    .join('');
}

const DX_STYLES_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="${W_NS}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:eastAsia="Calibri" w:cs="Calibri"/><w:sz w:val="22"/><w:szCs w:val="22"/><w:lang w:val="ru-RU"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="120"/></w:pPr></w:pPrDefault></w:docDefaults>
<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>
<w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:basedOn w:val="Normal"/><w:qFormat/><w:pPr><w:spacing w:after="120"/></w:pPr><w:rPr><w:b/><w:sz w:val="40"/><w:szCs w:val="40"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:qFormat/><w:pPr><w:keepNext/><w:spacing w:before="280" w:after="120"/><w:outlineLvl w:val="0"/></w:pPr><w:rPr><w:b/><w:sz w:val="28"/><w:szCs w:val="28"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/><w:basedOn w:val="Normal"/><w:qFormat/><w:pPr><w:keepNext/><w:spacing w:before="200" w:after="80"/><w:outlineLvl w:val="1"/></w:pPr><w:rPr><w:b/><w:sz w:val="24"/><w:szCs w:val="24"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Caption"><w:name w:val="caption"/><w:basedOn w:val="Normal"/><w:rPr><w:color w:val="5C6470"/><w:sz w:val="19"/><w:szCs w:val="19"/></w:rPr></w:style>
<w:style w:type="table" w:styleId="TableGrid"><w:name w:val="Table Grid"/><w:tblPr><w:tblBorders><w:top w:val="single" w:sz="4" w:space="0" w:color="D9DDE3"/><w:left w:val="single" w:sz="4" w:space="0" w:color="D9DDE3"/><w:bottom w:val="single" w:sz="4" w:space="0" w:color="D9DDE3"/><w:right w:val="single" w:sz="4" w:space="0" w:color="D9DDE3"/><w:insideH w:val="single" w:sz="4" w:space="0" w:color="D9DDE3"/><w:insideV w:val="single" w:sz="4" w:space="0" w:color="D9DDE3"/></w:tblBorders></w:tblPr></w:style>
<w:style w:type="character" w:styleId="Hyperlink"><w:name w:val="Hyperlink"/><w:rPr><w:color w:val="1D4E89"/><w:u w:val="single"/></w:rPr></w:style>
</w:styles>`;

const DX_NUMBERING_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:numbering xmlns:w="${W_NS}">
<w:abstractNum w:abstractNumId="0"><w:multiLevelType w:val="hybridMultilevel"/><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="•"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="567" w:hanging="284"/></w:pPr><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:hint="default"/></w:rPr></w:lvl></w:abstractNum>
<w:abstractNum w:abstractNumId="1"><w:multiLevelType w:val="hybridMultilevel"/><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="567" w:hanging="284"/></w:pPr></w:lvl></w:abstractNum>
<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num><w:num w:numId="2"><w:abstractNumId w:val="1"/></w:num>
</w:numbering>`;

const richBlock = (doc: ResolvedDocument, key: string): RichDoc | null => {
  const block = doc.blocks.find((b) => b.key === key);
  return block && isRichDoc(block.value) ? block.value : null;
};

export function buildDocx(doc: ResolvedDocument, images: Record<string, DocxImage> = {}): Uint8Array {
  const pkg: DocxPackage = { rels: [], media: [] };
  const body: string[] = [];
  const meta = { color: '5C6470', size: 20 };

  body.push(dxPara(dxRun(doc.seller.brand, meta), { after: 40 }));
  body.push(dxPara(dxRun(doc.title, { b: true, size: 40 }), { style: 'Title' }));
  const recipient = [doc.recipient.company, doc.recipient.person].filter(Boolean).join(', ');
  body.push(dxPara(dxRun([doc.number ? `№ ${doc.number}` : '', `от ${formatDateRu(doc.date)}`, recipient ? `Кому: ${recipient}` : ''].filter(Boolean).join(' · '), meta), { after: 200 }));

  const intro = richBlock(doc, 'doc.intro');
  if (intro) body.push(dxRich(intro, pkg));

  body.push(dxPara(dxRun('Спецификация', { b: true }), { style: 'Heading1' }));
  body.push(doc.template.layout === 'catalog' ? dxCards(doc, images, pkg) : dxTable(doc));
  body.push(dxPara(dxRun(''), { after: 0 }));

  body.push(dxPara(dxRun(`Позиций: ${doc.items.length}, ${doc.items.reduce((s, it) => s + it.qty, 0)} шт.`, meta), { align: 'right', after: 20 }));
  body.push(dxPara(dxRun(`Товары с нанесением: ${formatMoney(doc.totals.goods)}`, meta), { align: 'right', after: 20 }));
  if (doc.totals.setupFee > 0) body.push(dxPara(dxRun(`Приладка (разово): ${formatMoney(doc.totals.setupFee)}`, meta), { align: 'right', after: 20 }));
  body.push(dxPara(dxRun(`Итого: ${formatMoney(doc.totals.total)}`, { b: true, size: 28 }), { align: 'right', after: 240 }));

  const terms = richBlock(doc, 'doc.terms');
  if (terms) body.push(dxRich(terms, pkg));
  body.push(dxPara(dxRun(doc.disclaimer, { size: 19 }), { style: 'Caption', before: 200, after: 200 }));

  const logo = doc.seller.logo;
  if (logo) {
    const img = images[logo.ref];
    if (img) body.push(dxPara(dxImage(pkg, img.bytes, img.mime, LOGO_CX, 900 + pkg.media.length), { after: 60 }));
  }
  const contacts = richBlock(doc, 'seller.contacts');
  body.push(dxPara(dxRun('Контакты', { b: true }), { after: 60 }));
  body.push(contacts ? dxRich(contacts, pkg) : dxPara(dxRun(''), { after: 0 }));

  const document = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="${W_NS}" xmlns:r="${REL_NS}" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><w:body>${body.join(
    '',
  )}<w:sectPr><w:pgSz w:w="${PAGE_WIDTH}" w:h="16838"/><w:pgMar w:top="${PAGE_MARGIN}" w:right="${PAGE_MARGIN}" w:bottom="${PAGE_MARGIN}" w:left="${PAGE_MARGIN}" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr></w:body></w:document>`;

  const rels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL_NS}/styles" Target="styles.xml"/><Relationship Id="rId2" Type="${REL_NS}/numbering" Target="numbering.xml"/>${pkg.rels
    .map((r) => `<Relationship Id="${r.id}" Type="${r.type}" Target="${xmlEscape(r.target)}"${r.external ? ' TargetMode="External"' : ''}/>`)
    .join('')}</Relationships>`;

  const defaults = pkg.media.some((m) => m.mime === 'image/png') ? '<Default Extension="png" ContentType="image/png"/>' : '';
  const jpegs = pkg.media.some((m) => m.mime === 'image/jpeg') ? '<Default Extension="jpeg" ContentType="image/jpeg"/>' : '';
  const types = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${defaults}${jpegs}<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/><Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/></Types>`;

  return zipStore([
    { name: '[Content_Types].xml', data: dxEnc(types) },
    {
      name: '_rels/.rels',
      data: dxEnc(
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL_NS}/officeDocument" Target="word/document.xml"/></Relationships>`,
      ),
    },
    { name: 'word/document.xml', data: dxEnc(document) },
    { name: 'word/_rels/document.xml.rels', data: dxEnc(rels) },
    { name: 'word/styles.xml', data: dxEnc(DX_STYLES_XML) },
    { name: 'word/numbering.xml', data: dxEnc(DX_NUMBERING_XML) },
    ...pkg.media.map((m) => ({ name: `word/media/${m.name}`, data: m.bytes })),
  ]);
}
