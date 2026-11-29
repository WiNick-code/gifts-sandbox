const { Client } = require('@elastic/elasticsearch');
const { Pool } = require('pg');

const esClient = new Client({ node: process.env.ELASTICSEARCH_URL });
const pool = new Pool({ connectionString: process.env.DATABASE_URL });

async function indexProducts() {
  try {
    const exists = await esClient.indices.exists({ index: 'products' });
    
    if (!exists) {
      await esClient.indices.create({
        index: 'products',
        mappings: {
          properties: {
            id: { type: 'integer' },
            name: { 
              type: 'text', 
              analyzer: 'standard',
              fields: {
                keyword: { type: 'keyword' }
              }
            },
            description: { 
              type: 'text', 
              analyzer: 'standard'
            },
            category: { type: 'keyword' },
            brand: { 
              type: 'keyword',
              fields: {
                text: { type: 'text', analyzer: 'standard' }
              }
            },
            price: { type: 'float' },
            in_stock: { type: 'boolean' }
          }
        }
      });
      console.log('Index "products" created with keyword field');
    } else {
      console.log('Index "products" already exists');
    }

    const result = await pool.query('SELECT * FROM products');
    
    const operations = result.rows.flatMap(doc => [
      { index: { _index: 'products', _id: String(doc.id) } },
      {
        id: doc.id,
        name: doc.name,
        description: doc.description,
        category: doc.category,
        brand: doc.brand,
        price: parseFloat(doc.price),
        in_stock: doc.in_stock
      }
    ]);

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