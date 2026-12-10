// Индекс Elasticsearch «products» — товары каталога для поиска и подсказок.
// Определение одно для ручной загрузки из БД (src/scripts/indexToElasticsearch.js)
// и для автозагрузки при старте сервера: в Docker индекс никто руками не создаёт,
// без него поиск и подсказки отвечали бы ошибкой.

const SEARCH_INDEX = 'products';

const SEARCH_MAPPING = {
  properties: {
    id: { type: 'integer' },
    name: {
      type: 'text',
      analyzer: 'standard',
      fields: {
        keyword: { type: 'keyword' },
      },
    },
    description: {
      type: 'text',
      analyzer: 'standard',
    },
    category: { type: 'keyword' },
    brand: {
      type: 'keyword',
      fields: {
        text: { type: 'text', analyzer: 'standard' },
      },
    },
    price: { type: 'float' },
    in_stock: { type: 'boolean' },
  },
};

// Строки каталога (форма таблицы products) → операции bulk-загрузки
const operationsFor = (rows) => rows.flatMap((doc) => [
  { index: { _index: SEARCH_INDEX, _id: String(doc.id) } },
  {
    id: doc.id,
    name: doc.name,
    description: doc.description,
    category: doc.category,
    brand: doc.brand,
    price: parseFloat(doc.price),
    in_stock: doc.in_stock,
  },
]);

// Создать индекс, если его нет, и загрузить в него товары. Существующий индекс не трогает:
// внутри уже могут быть документы, которых нет в текущем каталоге.
async function ensureSearchIndex(esClient, rows) {
  if (!esClient) return null;
  if (await esClient.indices.exists({ index: SEARCH_INDEX })) return { created: false };
  await esClient.indices.create({ index: SEARCH_INDEX, mappings: SEARCH_MAPPING });
  const result = await esClient.bulk({ refresh: true, operations: operationsFor(rows) });
  return { created: true, indexed: rows.length, errors: Boolean(result.errors) };
}

module.exports = { SEARCH_INDEX, SEARCH_MAPPING, operationsFor, ensureSearchIndex };
