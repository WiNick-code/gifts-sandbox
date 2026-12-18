// Правки на границе доверия: всё, что пришло от редактора или запросом, проходит проверку
// по манифесту шаблона и нормализацию по типу блока.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyOverrides, blockDefForKey, imagesForKey, resolveDocument, validateOverrides } from '../src/index.ts';
import { svgDataUri } from '../src/image.ts';
import type { Overrides, SnapshotImage } from '../src/types.ts';
import { DEMO_LINES, demoSnapshot } from './helpers.ts';

const rich = (text: string): Overrides[string] => ({ type: 'doc', content: [{ type: 'p', content: [{ type: 'text', text }] }] });

async function withImages() {
  const s = await demoSnapshot();
  const catalog: SnapshotImage = { ref: 'catalog:P-002:0', source: 'catalog', sku: 'P-002', mime: 'image/svg+xml', dataUrl: svgDataUri('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"/>'), alt: 'x' };
  const upload: SnapshotImage = { ref: 'asset:abc', source: 'asset', sku: 'P-002', mime: 'image/png', dataUrl: 'data:image/png;base64,AAAA' };
  const logo: SnapshotImage = { ref: 'asset:logo', source: 'asset', sku: null, mime: 'image/png', dataUrl: 'data:image/png;base64,BBBB' };
  const line = s.lines[0];
  return {
    ...s,
    assets: [upload, logo],
    lines: s.lines.map((l) => (l.lineId === line.lineId ? { ...l, images: [catalog, upload] } : l)),
  };
}

test('неизвестный ключ, невычисляемый блок и блок-настройка отклоняются с ошибкой', async () => {
  const s = await demoSnapshot();
  const bad = validateOverrides({ items: 'x', 'disclaimer': 'y', 'doc.title': 'Заголовок', 'item.nope.description': 'z', 'item.2_dtf_300_1.price': '1', 'totally.unknown': 1 }, s);
  assert.equal(bad.errors.length, 6);
  assert.deepEqual(bad.value, {});
  assert.equal(blockDefForKey('items', s)?.editable, false);
  assert.equal(blockDefForKey('doc.title', s)?.setting, 'title');
  assert.equal(blockDefForKey('item.2_dtf_300_1.price', s), null);
  assert.equal(blockDefForKey('item.2_dtf_300_1.description', s)?.type, 'rich');
});

test('текст: обрезается по пробелам, пустой — сброс; длиннее нормы — ошибка', async () => {
  const s = await demoSnapshot();
  assert.deepEqual(validateOverrides({ [`item.${DEMO_LINES[1].lineId}.name`]: '  Ежедневник   синий  ' }, s).value, {
    [`item.${DEMO_LINES[1].lineId}.name`]: 'Ежедневник синий',
  });
  assert.deepEqual(validateOverrides({ seller: 42 }, s).value, {});
  assert.equal(validateOverrides({ 'seller.brand': 42 }, s).errors.length, 1);
  assert.equal(validateOverrides({ 'seller.brand': 'x'.repeat(501) }, s).errors.length, 1);
});

test('rich-текст из запроса нормализуется: неизвестное отбрасывается, опасная ссылка не проходит', async () => {
  const s = await demoSnapshot();
  const { value, errors } = validateOverrides(
    {
      'doc.intro': {
        type: 'doc',
        content: [
          { type: 'paragraph', content: [{ type: 'text', text: 'Жирный', bold: true }, { type: 'image', src: 'x' }, { type: 'text', text: 'Ссылка', href: 'javascript:alert(1)' }] },
          { type: 'table', rows: [] },
        ],
      },
    },
    s,
  );
  assert.deepEqual(errors, []);
  assert.deepEqual(value['doc.intro'], {
    type: 'doc',
    content: [{ type: 'p', content: [{ type: 'text', text: 'Жирный', marks: ['b'] }, { type: 'text', text: 'Ссылка' }] }],
  });
  assert.equal(validateOverrides({ 'doc.intro': 7 }, s).errors.length, 1, 'число текстом не бывает');
  assert.equal(validateOverrides({ 'doc.intro': '' }, s).value['doc.intro'], undefined, 'пустая правка — сброс');
});

test('фотография позиции: только картинка из её карточки или загрузка по её артикулу; логотип — загрузка без артикула', async () => {
  const s = await withImages();
  assert.deepEqual(imagesForKey(`item.${DEMO_LINES[0].lineId}.image`, s).map((i) => i.ref), ['catalog:P-002:0', 'asset:abc']);
  assert.deepEqual(imagesForKey('seller.logo', s).map((i) => i.ref), ['asset:logo']);
  assert.ok(validateOverrides({ [`item.${DEMO_LINES[0].lineId}.image`]: 'asset:abc' }, s).value[`item.${DEMO_LINES[0].lineId}.image`]);
  assert.equal(validateOverrides({ [`item.${DEMO_LINES[0].lineId}.image`]: 'asset:logo' }, s).errors.length, 1, 'чужой артикул');
  assert.equal(validateOverrides({ [`item.${DEMO_LINES[3].lineId}.image`]: 'asset:abc' }, s).errors.length, 1, 'загрузка другого артикула');
  assert.equal(validateOverrides({ 'seller.logo': 'catalog:P-002:0' }, s).errors.length, 1, 'картинка товара не логотип');
  const doc = resolveDocument(s, { [`item.${DEMO_LINES[0].lineId}.image`]: 'asset:abc', 'seller.logo': 'asset:logo' }, 'document');
  assert.equal(doc.items[0].image.ref, 'asset:abc');
  assert.equal(doc.items[0].imageOverridden, true);
  assert.equal(doc.seller.logo?.ref, 'asset:logo');
});

test('патч правок: null снимает правку, ошибочные ключи не трогают текущее состояние', async () => {
  const s = await demoSnapshot();
  const key = `item.${DEMO_LINES[0].lineId}.description`;
  const first = applyOverrides({}, { [key]: rich('Своя кружка'), 'doc.intro': rich('Вступление') }, s);
  assert.deepEqual(first.errors, []);
  assert.deepEqual(Object.keys(first.value).sort(), ['doc.intro', key]);
  const reset = applyOverrides(first.value, { [key]: null, 'items': 'взлом' }, s);
  assert.equal(reset.errors.length, 1);
  assert.deepEqual(Object.keys(reset.value), ['doc.intro'], 'сброс удаляет ключ, остальное не тронуто');
  assert.deepEqual(applyOverrides(first.value, 'не объект', s).errors.length, 1);
});
