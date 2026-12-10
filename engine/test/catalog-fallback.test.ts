// Каталог и поиск без внешних сервисов (backend/src/catalog-fallback.js): локальный запуск
// прототипа без Docker — товары, категории и поиск работают по JSON-каталогу движка.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
// CommonJS-модуль бэкенда без деклараций типов
const fallback = require('../../backend/src/catalog-fallback.js');
const { makeEngine } = require('../../backend/src/engine.js');

// Без pool — файловый источник (локальный запуск без Docker): те же 40 товаров, что в init.sql
const engine = makeEngine(null);
const rows: any[] = fallback.toRows(engine.catalog.products, engine.idBySku);

test('строки каталога — как из таблицы products: 40 товаров, id ↔ sku движка', () => {
  assert.equal(rows.length, 40);
  assert.deepEqual(rows[0], {
    id: 1, sku: 'P-001', name: 'Ежедневник кожаный', description: 'Классический ежедневник',
    category: 'Ежедневники', brand: 'Moleskine', price: 2500, cost: 1625,
    image_url: '/images/diary1.jpg', in_stock: true,
  });
  assert.equal(fallback.productById(rows, '40').sku, 'P-040');
  assert.equal(fallback.productById(rows, '999'), null);
});

test('категории: уникальные и по алфавиту; список товаров режется по категории и лимиту', () => {
  const categories: string[] = fallback.listCategories(rows);
  assert.equal(new Set(categories).size, categories.length);
  assert.deepEqual([...categories].sort((a, b) => a.localeCompare(b, 'ru')), categories);
  assert.ok(categories.includes('Посуда'));
  // тот же порядок даёт и список из БД: сервер сортирует его этим сравнением (/api/categories)
  assert.deepEqual([...categories].reverse().sort(fallback.byName), categories);
  const dishes: any[] = fallback.listProducts(rows, { category: 'Посуда' });
  assert.ok(dishes.length > 0 && dishes.every((r) => r.category === 'Посуда'));
  assert.equal(fallback.listProducts(rows).length, 20, 'по умолчанию 20 строк — как у запроса к БД');
  assert.equal(fallback.listProducts(rows, { limit: 5, offset: 5 })[0].id, 6);
});

test('поиск по подстроке: должны найтись все термы запроса, совпадения подсвечены', () => {
  const mug = fallback.search(rows, 'ТЕРМОКРУЖКА');
  assert.equal(mug.total, 1);
  assert.equal(mug.results[0].id, 2);
  assert.equal(mug.results[0].highlight.name[0], '<mark>Термокружка</mark> 500мл');

  // «ежедневник parker» — нет товара, где есть и то и другое (И по термам)
  assert.equal(fallback.search(rows, 'ежедневник parker').total, 0);
  // название весомее описания и категории
  const top = fallback.search(rows, 'кружка').results[0];
  assert.ok(top.name.toLowerCase().includes('кружка'), 'первым — совпадение в названии');
  assert.equal(fallback.search(rows, '   ').total, 0);
});

test('поиск: регистр и «ё» не важны, подсветка экранирует HTML', () => {
  const custom = [
    { id: 1, name: 'Ёлочные игрушки', brand: null, category: 'Новый год', description: null },
    { id: 2, name: '<b>Кружка</b> & co', brand: 'A&B', category: 'Посуда', description: 'ситечко' },
  ];
  const tree = fallback.search(custom, 'елочные');
  assert.equal(tree.total, 1);
  assert.equal(tree.results[0].highlight.name[0], '<mark>Ёлочные</mark> игрушки');
  // фронт вставляет подсветку как HTML — сырые тэги из данных наружу не выходят,
  // а спецсимволы в терме — просто текст, не регулярка
  const mug = fallback.search(custom, 'кружка').results[0];
  assert.equal(mug.highlight.name[0], '&lt;b&gt;<mark>Кружка</mark>&lt;/b&gt; &amp; co');
  const tag = fallback.search(custom, '<b>');
  assert.equal(tag.total, 1);
  assert.equal(tag.results[0].highlight.name[0], '<mark>&lt;b&gt;</mark>Кружка&lt;/b&gt; &amp; co');
  assert.equal(fallback.search(custom, 'a&b').results[0].highlight.brand[0], '<mark>A&amp;B</mark>');
});

test('автодополнение: от 2 символов, до 5 подсказок, начало названия — первым', () => {
  assert.deepEqual(fallback.autocomplete(rows, 'е'), [], 'один символ — подсказок нет (как у ES-маршрута)');
  assert.equal(fallback.autocomplete(rows, 'еж')[0].name, 'Ежедневник кожаный');
  const many = fallback.autocomplete(rows, 'ка');
  assert.ok(many.length > 0 && many.length <= 5, `широкий запрос «ка»: ${many.length} подсказок`);
  assert.deepEqual(Object.keys(many[0]).sort(), ['brand', 'category', 'id', 'name']);
  assert.equal(fallback.autocomplete(rows, 'zzz').length, 0);
});
