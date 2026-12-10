// Ручная (пере)загрузка товаров из PostgreSQL в индекс Elasticsearch «products»:
//   ELASTICSEARCH_URL=… DATABASE_URL=… node src/scripts/indexToElasticsearch.js
// При старте сервер создаёт и заполняет индекс сам (src/search-index.js), если его ещё нет;
// этот скрипт нужен, чтобы перезалить документы вручную. Схема индекса — та же, из общего модуля.
const { Client } = require('@elastic/elasticsearch');
const { Pool } = require('pg');
const { SEARCH_INDEX, SEARCH_MAPPING, operationsFor } = require('../search-index.js');

const esClient = new Client({ node: process.env.ELASTICSEARCH_URL });
const pool = new Pool({ connectionString: process.env.DATABASE_URL });

async function indexProducts() {
  try {
    const exists = await esClient.indices.exists({ index: SEARCH_INDEX });

    if (!exists) {
      await esClient.indices.create({ index: SEARCH_INDEX, mappings: SEARCH_MAPPING });
      console.log('Index "' + SEARCH_INDEX + '" created with keyword field');
    } else {
      console.log('Index "' + SEARCH_INDEX + '" already exists');
    }

    const result = await pool.query('SELECT * FROM products');

    const operations = operationsFor(result.rows);
    const bulkResult = await esClient.bulk({ refresh: true, operations });

    if (bulkResult.errors) {
      console.error('Bulk indexing had errors');
    } else {
      console.log('Indexed ' + result.rows.length + ' products');
    }
  } catch (err) {
    console.error('Error:', err.message);
  } finally {
    await pool.end();
    await esClient.close();
  }
}

indexProducts();
