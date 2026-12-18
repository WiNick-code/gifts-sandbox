// Ядро КП на данных прототипа: снимок, цены продавца, срок цен, история версий, файлы.
// Ожидаемые числа посчитаны вручную по правилам движка (docs/concept.md) для агентства C-102:
// договор −8 % на всё, акция «Посуда −10 %», «Агентствам: −7 % на корпоративные подарки» поверх договора,
// наценка агентства 30 %; нанесение — правила calculator/main.py.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deflateSync } from 'node:zlib';
import {
  buildDocx,
  buildXlsx,
  copyVersion,
  crc32,
  diffVersions,
  formatDuration,
  freezeDeep,
  imprintQuoteFromCalc,
  imageSize,
  lineageTree,
  makeSnapshot,
  newVersion,
  publicView,
  renderHtml,
  reprice,
  resolveDocument,
  summarizeEvents,
  zipList,
  zipRead,
  zipStore,
} from '../src/index.ts';
import { DATE, DEMO_LINES, INTERNAL_KEYS, allKeys, demoSnapshot, engine, quoteOf, twin, xmlProblems } from './helpers.ts';
import type { AnalyticsEvent, Overrides, ProposalVersion, Snapshot } from '../src/types.ts';
import type { PricedCart } from '../../engine/src/types.ts';
import type { SnapshotRequestLine } from '../src/snapshot.ts';

const dec = new TextDecoder();
const parts = (bytes: Uint8Array): Record<string, string> =>
  Object.fromEntries(zipList(bytes).map((e) => [e.name, dec.decode(zipRead(bytes, e.name) ?? new Uint8Array())]));

test('снимок агентства: цены движка + нанесение, наценка 30 %, итог в копейках без float-хвоста', async () => {
  const s = await demoSnapshot('C-102');
  assert.equal(s.seller.kind, 'buyer');
  assert.equal(s.markupPct, 30);
  const expect = [
    ['Термокружка 500мл', 180000, 234000, 70200000, 'Печать DTF (полноцвет)'],
    ['Ежедневник кожаный', 236000, 306800, 46020000, 'Шелкография (1 цвет)'],
    ['Кружка керамическая', 39000, 50700, 10140000, 'Шелкография (1 цвет)'],
    ['Ручка шариковая', 85600, 111280, 55640000, 'Лазерная гравировка'],
    ['Бейдж', 25668, 33368, 6673600, null],
  ] as const;
  assert.deepEqual(
    s.lines.map((l) => [l.name, l.baseUnitKop, l.unitKop, l.totalKop, l.imprint?.name ?? null]),
    expect,
  );
  assert.equal(s.totals.totalKop, 188673600);
  assert.equal(s.totals.baseTotalKop, 145133600, 'столько же стоит покупателя в gifts.ru');
  assert.equal(s.lines[2].imprint?.colors, 2);
  assert.equal(s.lines[0].imprint?.productionDays, 4);
  // внутренняя часть на месте — она нужна покупателю, но не документу
  assert.equal(s.lines[4].internal.termId, 'proto-agency-gifts');
  assert.ok(s.lines[0].internal.candidates.length > 0);
  assert.equal(s.lines[0].internal.margin > 0, true);
});

test('срок цен: раньше из двух дат — конец применённой акции и N дней от формирования', async () => {
  const s = await demoSnapshot('C-102');
  assert.equal(s.validUntil, '2027-01-16', 'акции длиннее — берём 30 дней от 17.12.2026');
  const long = await demoSnapshot('C-102', { validityDays: 200 });
  assert.equal(long.validUntil, '2027-03-31', '200 дней длиннее акции «Посуда −10%» — берём её конец');
  const corporate = await demoSnapshot('C-101');
  assert.equal(corporate.validUntil, '2027-01-16');
});

test('профиль продавца: корпоративный клиент покупает у gifts.ru без наценки, реселлер — со своей', async () => {
  const corporate = await demoSnapshot('C-101');
  assert.equal(corporate.seller.kind, 'gifts');
  assert.equal(corporate.seller.brand, 'gifts.ru');
  assert.equal(corporate.markupPct, 0);
  assert.equal(corporate.lines[0].baseUnitKop, corporate.lines[0].unitKop, '1620 за товар + 180 нанесение');
  assert.equal(corporate.lines[0].unitKop, 180000);

  const reseller = await demoSnapshot('C-100');
  assert.equal(reseller.seller.kind, 'buyer');
  assert.equal(reseller.markupPct, 20);
  assert.equal(reseller.seller.brand, engine.catalog.customers.get('C-100').name);
  assert.equal(reseller.lines[0].unitKop, Math.round(180000 * 1.2), 'посуда: акция −10 % beating договор −7 %');
});

test('публичная проекция снимка не содержит внутренних полей', async () => {
  const s = await demoSnapshot('C-102');
  const keys = allKeys(publicView(s));
  assert.deepEqual([...keys].filter((k) => INTERNAL_KEYS.includes(k)), []);
  const pub = publicView(s);
  assert.equal(pub.lines[0].unitPrice, 2340);
  assert.equal(pub.totals.total, 1886736);
  assert.equal(pub.seller.brand.includes('Медиа Групп'), true);
});

test('пересчёт наценки меняет только цены продавца: база для покупателя и итоги пересчитываются в копейках', async () => {
  const s = await demoSnapshot('C-102');
  const zero = reprice(s, 0);
  assert.equal(zero.lines[0].unitKop, zero.lines[0].baseUnitKop);
  assert.equal(zero.totals.totalKop, s.totals.baseTotalKop);
  assert.equal(zero.lines[0].baseUnitKop, s.lines[0].baseUnitKop, 'снимок не изменён');
  assert.equal(s.markupPct, 30, 'исходный снимок не тронут');
  const fifty = reprice(s, 50);
  assert.equal(fifty.lines[3].unitKop, 128400, '856 × 1,5');
  assert.equal(fifty.totals.totalKop, fifty.lines.reduce((a, l) => a + l.totalKop, 0));
});

test('приладка: до порога тиража — разовая сумма, она тоже с наценкой и входит в итог строки', async () => {
  const lines: SnapshotRequestLine[] = [{ lineId: '1_silk_50_1', sku: 'P-001', qty: 50, imprint: { method: 'silk', colors: 1 } }];
  const s = await demoSnapshot('C-102', { lines, priced: await engine.priceCart('C-102', lines.map((l) => ({ sku: l.sku, qty: l.qty })), DATE) });
  assert.equal(s.lines[0].imprint?.baseSetupFeeKop, 150000);
  assert.equal(s.lines[0].imprint?.setupFeeKop, 195000);
  assert.equal(s.lines[0].totalKop, 306800 * 50 + 195000);
  assert.equal(s.totals.setupFeeKop, 195000);
});

test('снимок отказывает: пустая спецификация, чужая расценка, неизвестное нанесение, повтор идентификатора', async () => {
  const pricedFor = (skus: string[]): Promise<PricedCart> => engine.priceCart('C-102', skus.map((sku) => ({ sku, qty: 1 })), DATE);
  const base = { customer: engine.catalog.customers.get('C-102'), date: DATE, products: engine.catalog.products, imagesBySku: () => [], imprintQuote: quoteOf, terms: [], validityDays: 30, markupPct: null };
  await assert.rejects(async () => makeSnapshot({ ...base, priced: await pricedFor([]), lines: [] }), /пуста/);
  await assert.rejects(async () => makeSnapshot({ ...base, priced: await pricedFor(['P-002']), lines: DEMO_LINES }), /не совпадают/);
  await assert.rejects(
    async () => makeSnapshot({ ...base, priced: await pricedFor(['P-002']), lines: [{ lineId: 'x', sku: 'P-002', qty: 1, imprint: { method: 'unknown', colors: 1 } }] }),
    /неизвестный метод нанесения «unknown»/,
  );
  await assert.rejects(
    async () =>
      makeSnapshot({
        ...base,
        priced: await pricedFor(['P-002', 'P-002']),
        lines: [
          { lineId: 'x', sku: 'P-002', qty: 1, imprint: null },
          { lineId: 'x', sku: 'P-002', qty: 1, imprint: null },
        ],
      }),
    /Повторяющийся идентификатор/,
  );
  await assert.rejects(
    async () => makeSnapshot({ ...base, priced: await pricedFor(['P-002']), lines: [{ lineId: '../etc', sku: 'P-002', qty: 1, imprint: null }] }),
    /некорректный идентификатор строки/,
  );
  assert.equal(imprintQuoteFromCalc({ print_method_name: 'X', price_per_unit: '1', setup_fee: 0, production_days: 1 }), null, 'цена строкой — не котировка');
  assert.equal(imprintQuoteFromCalc(null), null);
});

test('котировка нанесения: ответ калькулятора (snake_case) → котировка снимка, типы проверяются', () => {
  const calc = twin.calculateImprintLocal({ productId: 1, method: 'dtf', quantity: 300, colors: 1 });
  assert.deepEqual(imprintQuoteFromCalc(calc), { name: 'Печать DTF (полноцвет)', pricePerUnit: 180, setupFee: 0, productionDays: 4 });
  assert.equal(imprintQuoteFromCalc({ ...calc, price_per_unit: NaN }), null);
  assert.equal(imprintQuoteFromCalc({ ...calc, setup_fee: -1 }), null);
  assert.equal(imprintQuoteFromCalc({ ...calc, print_method_name: '' }), null);
});

test('сборка документа: правки по семантическим ключам переживают смену шаблона, сброс возвращает карточку товара', async () => {
  const s = await demoSnapshot();
  const overrides: Overrides = {
    'doc.intro': { type: 'doc', content: [{ type: 'p', content: [{ type: 'text', text: 'Собрали подборку к вашему форуму.' }] }] },
    [`item.${DEMO_LINES[0].lineId}.description`]: { type: 'doc', content: [{ type: 'p', content: [{ type: 'text', text: 'Своя кружка для форума', marks: ['b'] }] }] },
    [`item.${DEMO_LINES[1].lineId}.name`]: 'Ежедневник, тёмно-синий',
  };
  const docA = resolveDocument(s, overrides, 'document', { recipientCompany: 'ООО «Полярная звезда» (вымышл.)' });
  const docB = resolveDocument(s, overrides, 'catalog', { recipientCompany: 'ООО «Полярная звезда» (вымышл.)' });
  for (const doc of [docA, docB]) {
    assert.equal(doc.items[0].descriptionHtml, '<p><strong>Своя кружка для форума</strong></p>');
    assert.equal(doc.items[0].descriptionOverridden, true);
    assert.equal(doc.items[1].name, 'Ежедневник, тёмно-синий');
    assert.equal(doc.items[2].descriptionOverridden, false, 'эту позицию не правили — берётся карточка');
    assert.equal(doc.items[2].descriptionText, 'Кружка с логотипом');
    assert.equal(doc.blocks.find((b) => b.key === 'doc.intro')?.overridden, true);
  }
  assert.equal(docA.blocks.find((b) => b.key === 'doc.intro')?.source !== undefined, true);
  const reset = resolveDocument(s, {}, 'document');
  assert.equal(reset.items[0].descriptionText, 'Вакуумная термокружка');
  assert.equal(reset.blocks.find((b) => b.key === 'doc.intro')?.overridden, false);
});

test('шаблоны: у «Краткого» нет фотографий и вступления, блоки идут в порядке манифеста', async () => {
  const s = await demoSnapshot();
  const brief = resolveDocument(s, {}, 'brief');
  assert.equal(brief.blocks.some((b) => b.key === 'doc.intro'), false);
  const html = renderHtml(brief, 'view');
  assert.equal(html.includes('kp-thumb'), false);
  assert.equal((html.match(/<tr /g) ?? []).length, 5);
  assert.deepEqual(
    resolveDocument(s, {}, 'document').blocks.map((b) => b.key),
    ['seller.brand', 'doc.title', 'doc.recipient', 'doc.intro', 'items', 'totals', 'doc.terms', 'disclaimer', 'seller.logo', 'seller.contacts'],
  );
  assert.equal(resolveDocument(s, {}, 'catalog').blocks.find((b) => b.key === 'seller.logo') !== undefined, true);
});

test('плашка о ценах: дата формирования и срок — одна формулировка для web, PDF, Excel и Word', async () => {
  const s = await demoSnapshot();
  const doc = resolveDocument(s, {}, 'document', { number: 'КП-2026/1001' });
  assert.equal(doc.disclaimer, 'Цены действительны на дату формирования КП (17.12.2026) и до 16.01.2027 включительно. В ценах учтено нанесение; разовая приладка включена в итоговую сумму.');
  const x = buildXlsx(doc);
  assert.ok(parts(x)['xl/worksheets/sheet1.xml']?.includes(doc.disclaimer));
  assert.ok(parts(buildDocx(doc))['word/document.xml']?.includes('действительны на дату формирования КП (17.12.2026)'));
});

test('HTML документа: в режиме правки блоки помечены, в режиме просмотра — позиции; внутренних данных нет', async () => {
  const s = await demoSnapshot();
  const doc = resolveDocument(s, { 'doc.intro': { type: 'doc', content: [{ type: 'p', content: [{ type: 'text', text: 'a <b>c</b>' }] }] } }, 'document');
  const edit = renderHtml(doc, 'edit');
  const view = renderHtml(doc, 'view');
  for (const key of ['seller.brand', 'seller.contacts', 'doc.title', 'doc.recipient', 'doc.intro', 'doc.terms', `item.${DEMO_LINES[0].lineId}.name`, `item.${DEMO_LINES[0].lineId}.image`]) {
    assert.ok(edit.includes(`data-kp-block="${key}"`), `нет блока ${key}`);
    assert.equal(view.includes('data-kp-block'), false);
  }
  assert.equal((edit.match(/data-kp-overridden="1"/g) ?? []).length, 1);
  assert.equal((view.match(/data-kp-item="\d"/g) ?? []).length, 5);
  assert.ok(view.includes('id="kp-item-3"'));
  assert.ok(edit.includes('a &lt;b&gt;c&lt;/b&gt;'), 'текст правки экранирован');
  for (const html of [edit, view]) {
    for (const secret of ['candidates', 'baseUnitKop', 'markupPct', 'margin', 'internal', '"cost"']) {
      assert.equal(html.includes(secret), false, `${secret} утёк в HTML`);
    }
  }
  assert.ok(view.includes('Итого'), 'итог на месте');
});

test('Excel: ZIP корректен, XML частей хорошо оформлен, формулы и кешированные значения на месте', async () => {
  const s = await demoSnapshot();
  const doc = resolveDocument(s, {}, 'document', { number: 'КП-2026/1001', recipientCompany: 'ООО «Полярная звезда» (вымышл.)' });
  const files = parts(buildXlsx(doc));
  assert.deepEqual(Object.keys(files).sort(), [
    '[Content_Types].xml', '_rels/.rels', 'xl/_rels/workbook.xml.rels', 'xl/styles.xml', 'xl/workbook.xml', 'xl/worksheets/sheet1.xml',
  ]);
  for (const [name, xml] of Object.entries(files)) assert.deepEqual(xmlProblems(xml), [], name);
  const sheet = files['xl/worksheets/sheet1.xml'] ?? '';
  for (const snippet of ['<f>E8*F8+G8</f><v>702000</v>', '<f>SUM(H8:H12)</f><v>1886736</v>', 'Кому: ООО «Полярная звезда» (вымышл.)', '№ КП-2026/1001', '<mergeCell ref="A5:H5"/>', 'Итого']) {
    assert.ok(sheet.includes(snippet), `в листе нет «${snippet}»`);
  }
});

// PNG 2×1, собранный вручную: единственное, что нужно для проверки встраивания картинок в Word.
function tinyPng(): Uint8Array {
  const enc = (s: string): Uint8Array => new TextEncoder().encode(s);
  const u32 = (n: number): Uint8Array => new Uint8Array(new DataView(new ArrayBuffer(4)).buffer).map((_, i) => (n >>> (24 - i * 8)) & 0xff);
  const chunk = (type: string, data: Uint8Array): Uint8Array => {
    const body = new Uint8Array([...enc(type), ...data]);
    return new Uint8Array([...u32(data.length), ...body, ...u32(crc32(body))]);
  };
  const ihdr = new Uint8Array([...u32(2), ...u32(1), 8, 2, 0, 0, 0]);
  const raw = new Uint8Array([0, 255, 0, 0, 0, 0, 255, 0]); // две строки фильтра 0 + RGB
  return new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...chunk('IHDR', ihdr), ...chunk('IDAT', deflateSync(raw)), ...chunk('IEND', new Uint8Array())]);
}

test('ZIP: CRC-32, список и чтение назад — тот же байт-в-байт', () => {
  assert.equal(crc32(new TextEncoder().encode('hello')), 0x3610a686);
  const hello = new TextEncoder().encode('привет');
  const zip = zipStore([{ name: 'a.txt', data: hello }, { name: 'dir/b.bin', data: new Uint8Array([0, 1, 255]) }]);
  assert.deepEqual(zipList(zip), [
    { name: 'a.txt', size: hello.length, crc: crc32(hello) },
    { name: 'dir/b.bin', size: 3, crc: crc32(new Uint8Array([0, 1, 255])) },
  ]);
  assert.deepEqual(zipRead(zip, 'a.txt'), hello);
  assert.equal(zipRead(zip, 'nope.txt'), null);
});

test('Word: таблица, текст, списки; в «Каталоге» — карточки с картинками и связи на них', async () => {
  const s = await demoSnapshot();
  const png = tinyPng();
  assert.deepEqual(imageSize(png, 'png'), { width: 2, height: 1 });
  const doc = resolveDocument(s, {}, 'document');
  const plain = parts(buildDocx(doc));
  assert.equal(Object.keys(plain).some((n) => n.includes('media')), false);
  for (const [name, xml] of Object.entries(plain)) assert.deepEqual(xmlProblems(xml), [], name);
  const document = plain['word/document.xml'] ?? '';
  for (const snippet of ['<w:tbl>', '<w:tblHeader/>', '<w:gridSpan w:val="4"/>', '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>', 'Коммерческое предложение', 'Итого']) {
    assert.ok(document.includes(snippet), `в document.xml нет «${snippet}»`);
  }

  const catalog = resolveDocument(s, {}, 'catalog');
  const images = { [catalog.items[0].image.ref]: { bytes: png, mime: 'image/png' as const } };
  const withImages = parts(buildDocx(catalog, images));
  assert.ok('word/media/image1.png' in withImages);
  assert.ok(withImages['word/_rels/document.xml.rels']?.includes('Target="media/image1.png"'));
  assert.ok(withImages['word/document.xml']?.includes('<w:drawing>'));
  assert.ok(withImages['[Content_Types].xml']?.includes('<Default Extension="png" ContentType="image/png"/>'));
  for (const [name, xml] of Object.entries(withImages)) assert.deepEqual(xmlProblems(xml), [], name);
});

test('Word: ссылки из текста становятся настоящими гиперссылками пакета', async () => {
  const s = await demoSnapshot();
  const doc = resolveDocument(s, { 'doc.intro': { type: 'doc', content: [{ type: 'p', content: [{ type: 'text', text: 'Каталог', href: 'https://example.invalid/catalog' }] }] } }, 'document');
  const files = parts(buildDocx(doc));
  assert.ok(files['word/_rels/document.xml.rels']?.includes('TargetMode="External"'));
  assert.ok(files['word/_rels/document.xml.rels']?.includes('Target="https://example.invalid/catalog"'));
  assert.ok(files['word/document.xml']?.includes('<w:hyperlink r:id="rId3">'));
});

test('аналитика: время по heartbeat с пределом на интервал, самая дальняя позиция, кнопки, уникальные зрители', () => {
  const t0 = Date.parse(`${DATE}T10:00:00Z`);
  const at = (sec: number): string => new Date(t0 + sec * 1000).toISOString();
  const A: AnalyticsEvent[] = [
    { t: 'start', at: at(0), viewer: 'zakaz@polar.example' },
    ...[15, 30, 45, 60, 75, 90, 105, 120].map((s, i): AnalyticsEvent => ({ t: 'hb', at: at(s), item: (i % 4) + 1 })),
    { t: 'item', at: at(40), item: 3 },
    { t: 'item', at: at(95), item: 4 },
    { t: 'hb', at: at(720), item: 4 }, // ушёл на 10 минут и вернулся: интервал ограничен 45 с
    { t: 'download', at: at(725), format: 'pdf' },
  ];
  const B: AnalyticsEvent[] = [
    { t: 'start', at: at(3600), viewer: null },
    { t: 'hb', at: at(3615), item: 1 },
    { t: 'hb', at: at(3630), item: 2 },
    { t: 'cta', at: at(3632), action: 'approve' as const, comment: 'Согласуем', name: 'Иван', email: '', consent: true },
  ];
  const summary = summarizeEvents({ A, B });
  assert.equal(summary.views, 2);
  assert.equal(summary.uniqueViewers, 1);
  assert.equal(summary.totalSeconds, 165 + 30);
  assert.equal(summary.maxItem, 4);
  assert.equal(summary.sessions[0].sessionId, 'B', 'от поздних к ранним');
  assert.equal(summary.sessions[1].seconds, 165, '8 × 15 с и ещё 45 с после паузы, не 600');
  assert.deepEqual(summary.sessions[1].items.map((i) => i.item), [1, 2, 3, 4]);
  assert.deepEqual(summary.cta.map((c) => [c.action, c.comment]), [['approve', 'Согласуем']]);
  assert.deepEqual(summary.sessions[1].downloads, ['pdf']);
  assert.equal(formatDuration(252), '4 мин 12 с');
  assert.equal(formatDuration(40), '40 с');
});

test('линия развития: копия итогового — черновик со снимком родителя, различия версий, дерево', async () => {
  const s = await demoSnapshot();
  const settings = { templateId: 'document', title: 'Коммерческое предложение', number: '', recipientCompany: '', recipientPerson: '', validityDays: 30, markupPct: null };
  const draft = newVersion({ id: 'v1', kind: 'draft', parentId: null, proposalId: 'p1', number: null, createdAt: '2026-12-17T10:00:00Z', createdBy: 'C-102', snapshot: s, overrides: {}, settings });
  const final = newVersion({ ...draft, id: 'v2', kind: 'final', parentId: 'v1', number: 'КП-2026/1001', createdAt: '2026-12-17T10:05:00Z' });
  const copy = copyVersion(final, 'v3', '2026-12-18T09:00:00Z', 'C-102');
  assert.equal(copy.kind, 'draft');
  assert.equal(copy.parentId, 'v2');
  assert.equal(copy.number, null);
  assert.equal(copy.snapshot, final.snapshot, 'копия начинается со снимка родителя');
  assert.throws(() => copyVersion(draft, 'x', '2026-12-18T09:00:00Z', 'C-102'), /только итоговое/);
  assert.throws(() => { (copy.overrides as Record<string, unknown>).hack = 1; }, TypeError, 'итог и его копия заморожены');

  const edited = newVersion({ ...copy, overrides: { 'doc.intro': { type: 'doc', content: [{ type: 'p', content: [{ type: 'text', text: 'Новый текст' }] }] } }, settings: { ...settings, templateId: 'catalog' } });
  const changes = diffVersions(final, edited);
  assert.deepEqual(changes.map((c) => c.key), ['override.doc.intro', 'settings.templateId']);
  // v4 — ещё одна версия того же итога (родитель — v2): дерево ветвится, корень один
  const repriced = newVersion({ ...final, id: 'v4', parentId: 'v2', createdAt: '2026-12-19T09:00:00Z', snapshot: reprice(s, 10) });
  const priceChanges = diffVersions(final, repriced);
  assert.equal(priceChanges.length, 6, 'цены пяти позиций и наценка');
  assert.ok(priceChanges.slice(0, 5).every((c) => c.key.endsWith('.price')), 'сначала цены позиций');
  assert.equal(priceChanges[5].key, 'settings.markupPct');
  assert.equal(priceChanges[5].after, '10 %');

  // v4 — ещё одна версия того же итога: дерево ветвится, корень один
  const tree = lineageTree([edited, final, draft, repriced]);
  assert.equal(tree.length, 1, 'корень — версия без родителя в наборе');
  assert.equal(tree[0].version.id, 'v1');
  assert.equal(tree[0].children[0].version.id, 'v2');
  assert.deepEqual(tree[0].children[0].children.map((c) => c.version.id), ['v3', 'v4']);
  assert.deepEqual(lineageTree([final, edited]).map((n) => n.version.id), ['v2'], 'родителя нет в наборе — итог сам корень');
  assert.equal(freezeDeep({ a: { b: 1 } }).a.b, 1);
});
