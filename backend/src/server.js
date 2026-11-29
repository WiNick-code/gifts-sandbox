require('dotenv').config();
const express = require('express');
const cors = require('cors');
const { Pool } = require('pg');
const { createClient } = require('redis');
const { Client } = require('@elastic/elasticsearch');

// Движок коммерческих условий: цены корзины и запуск заказа считает он, а не фронт.
// Node 22 исполняет engine/src (TypeScript) напрямую. Каталог — из PostgreSQL прототипа
// (товары с sku и себестоимостью, клиенты), без БД — фолбэк на JSON с теми же данными.
// Слой вкл/выкл акций — таблица promo_state (фолбэк — файл backend/promo-state.json).
const { makeEngine } = require('./engine.js');

// PostgreSQL
const pool = new Pool({
  connectionString: process.env.DATABASE_URL
});

const engine = makeEngine(pool);

const app = express();
app.use(cors());
app.use(express.json());

// Redis
const redis = createClient({ url: process.env.REDIS_URL });
redis.connect().catch(console.error);

// Elasticsearch
const esClient = new Client({ node: process.env.ELASTICSEARCH_URL });

// Middleware для кеширования
const cache = async (req, res, next) => {
  const key = req.originalUrl;
  try {
    const cached = await redis.get(key);
    if (cached) {
      return res.json(JSON.parse(cached));
    }
    next();
  } catch (err) {
    next();
  }
};

// API: Список товаров
app.get('/api/products', cache, async (req, res) => {
  try {
    const { category, limit = 20, offset = 0 } = req.query;

    let query = 'SELECT * FROM products';
    const params = [];

    if (category) {
      query += ' WHERE category = $1';
      params.push(category);
    }

    query += ' LIMIT $' + (params.length + 1) + ' OFFSET $' + (params.length + 2);
    params.push(parseInt(limit), parseInt(offset));

    const result = await pool.query(query, params);

    // Кешируем на 5 минут
    try {
      await redis.setEx(req.originalUrl, 300, JSON.stringify(result.rows));
    } catch (redisErr) {
      console.log('Redis cache error:', redisErr.message);
    }

    res.json(result.rows);
  } catch (err) {
    console.error('Products error:', err);
    res.status(500).json({ error: 'Database error' });
  }
});

// API: Один товар
app.get('/api/products/:id', cache, async (req, res) => {
  try {
    const result = await pool.query('SELECT * FROM products WHERE id = $1', [req.params.id]);

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Product not found' });
    }

    try {
      await redis.setEx(req.originalUrl, 300, JSON.stringify(result.rows[0]));
    } catch (redisErr) {
      console.log('Redis cache error:', redisErr.message);
    }

    res.json(result.rows[0]);
  } catch (err) {
    console.error('Product by id error:', err);
    res.status(500).json({ error: 'Database error' });
  }
});

// API: Поиск через Elasticsearch (с поддержкой подстрок)
app.get('/api/search', async (req, res) => {
  try {
    const { q } = req.query;
    
    if (!q) {
      return res.json({ results: [], total: 0 });
    }
    
    const queryLower = q.toLowerCase();
    
    const result = await esClient.search({
      index: 'products',
      query: {
        bool: {
          should: [
            // 1. Поиск по полным словам (с опечатками)
            {
              match: {
                name: {
                  query: q,
                  fuzziness: 'AUTO',
                  operator: 'or',
                  boost: 3  // Повышаем вес этого критерия
                }
              }
            },
            // 2. Поиск по началу слова (префикс)
            {
              match_phrase_prefix: {
                name: {
                  query: q,
                  max_expansions: 50,
                  boost: 2
                }
              }
            },
            // 3. Поиск по подстроке в любом месте слова (wildcard)
            // Работает только для запросов длиной 3+ символа
            ...(queryLower.length >= 3 ? [{
              wildcard: {
                'name.keyword': {
                  value: '*' + queryLower + '*',
                  case_insensitive: true,
                  boost: 1
                }
              }
            }] : []),
            // 4. Поиск по бренду
            {
              match: {
                brand: {
                  query: q,
                  fuzziness: 'AUTO',
                  boost: 2
                }
              }
            },
            // 5. Поиск по описанию
            {
              match: {
                description: {
                  query: q,
                  fuzziness: 'AUTO'
                }
              }
            }
          ],
          minimum_should_match: 1
        }
      },
      highlight: {
        fields: {
          name: {},
          description: {},
          category: {},
          brand: {}
        },
        pre_tags: ['<mark>'],
        post_tags: ['</mark>']
      }
    });
    
    res.json({
      results: result.hits.hits.map(hit => ({
        id: hit._id,
        name: hit._source.name,
        description: hit._source.description,
        category: hit._source.category,
        brand: hit._source.brand,
        price: hit._source.price,
        highlight: hit.highlight || {}
      })),
      total: result.hits.total.value
    });
  } catch (err) {
    console.error('Search error details:', err.message);
    res.status(500).json({ error: 'Search error' });
  }
});

// API: Категории
app.get('/api/categories', cache, async (req, res) => {
  try {
    const result = await pool.query('SELECT DISTINCT category FROM products ORDER BY category');
    
    // Преобразуем в массив строк ДО кеширования
    const categories = result.rows.map(row => row.category);
    
    // Кешируем уже преобразованный массив строк
    try {
      await redis.setEx(req.originalUrl, 3600, JSON.stringify(categories));
    } catch (redisErr) {
      console.log('Redis cache error:', redisErr.message);
    }
    
    res.json(categories);
  } catch (err) {
    console.error('Categories error:', err);
    res.status(500).json({ error: 'Database error' });
  }
});

// Health check
app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

// ===== Коммерческие условия (движок) =====

// Список клиентов для селектора «Я — клиент»: без понятия клиента корзине нечего расценивать.
app.get('/api/customers', async (req, res) => {
  res.json([...engine.catalog.customers.values()].map(({ payment, ...c }) => ({ ...c, payment })));
});

// Расчёт корзины: цены и объяснения — из движка, а не с фронта.
// Вход: { customerId, lines: [{ sku | product_id, qty }], date? }
// Выход: PricedCart — цена каждой строки, применённые условия, подсказки порогов,
// бюджеты акций, предупреждения. SKU можно передавать и как P-001, и как числовой id БД.
app.post('/api/cart/price', async (req, res) => {
  try {
    const { customerId, lines, date } = req.body || {};
    if (!customerId) return res.status(400).json({ error: 'Не задан customerId' });
    if (!Array.isArray(lines) || !lines.length) {
      return res.status(400).json({ error: 'Корзина пуста: передайте lines: [{ sku, qty }]' });
    }
    const cartLines = lines.map((l) => {
      const sku = engine.skuById.get(String(l.sku ?? l.product_id)) ?? l.sku;
      const qty = Math.max(1, Math.round(Number(l.qty) || 0));
      return { sku, qty };
    });
    const priced = await engine.priceCart(customerId, cartLines, date || new Date().toISOString().slice(0, 10));
    // Каждой строке — числовой id товара прототипа, чтобы фронт нашёл товар по ссылке
    const pricedWithIds = {
      ...priced,
      lines: priced.lines.map((l) => ({ ...l, product_id: engine.idBySku.get(l.sku) ?? null })),
    };
    res.json(pricedWithIds);
  } catch (err) {
    if (/не найден/.test(err.message)) return res.status(404).json({ error: err.message });
    console.error('Cart price error:', err);
    res.status(500).json({ error: 'Calculation error' });
  }
});

// Запуск заказа: проверка условий оплаты (предоплата/отсрочка/лимит) и фиксация цен
// в неизменяемом снимке. Тело: как у /api/cart/price + optional outstandingDebt.
app.post('/api/order/launch', async (req, res) => {
  try {
    const { customerId, lines, date, outstandingDebt } = req.body || {};
    if (!customerId) return res.status(400).json({ error: 'Не задан customerId' });
    if (!Array.isArray(lines) || !lines.length) {
      return res.status(400).json({ error: 'Корзина пуста: передайте lines: [{ sku, qty }]' });
    }
    const cartLines = lines.map((l) => {
      const sku = engine.skuById.get(String(l.sku ?? l.product_id)) ?? l.sku;
      return { sku, qty: Math.max(1, Math.round(Number(l.qty) || 0)) };
    });
    const order = await engine.launchOrder(customerId, cartLines, date || new Date().toISOString().slice(0, 10), { outstandingDebt });
    res.status(order.status === 'blocked_credit_limit' ? 409 : 201).json(order);
  } catch (err) {
    if (/не найден/.test(err.message)) return res.status(404).json({ error: err.message });
    console.error('Order launch error:', err);
    res.status(500).json({ error: 'Order error' });
  }
});

// Ручное вкл/выкл акции — общий слой состояния с админкой песочницы.
app.get('/api/promos/disabled', async (req, res) => res.json(await engine.getDisabled()));
app.post('/api/promos/:id/state', async (req, res) => {
  const { enabled } = req.body || {};
  if (typeof enabled !== 'boolean') return res.status(400).json({ error: 'enabled должен быть boolean' });
  await engine.setPromoEnabled(req.params.id, enabled);
  res.json({ id: req.params.id, enabled });
});

// API: Автодополнение поиска (ИСПРАВЛЕННАЯ ВЕРСИЯ)
app.get('/api/autocomplete', async (req, res) => {
  try {
    const { q } = req.query;
    
    if (!q || q.length < 2) {
      return res.json([]);
    }
    
    const result = await esClient.search({
      index: 'products',
      size: 5, // Возвращаем только 5 лучших подсказок
      _source: ['name', 'category', 'brand'],
      query: {
        multi_match: {
          query: q,
          fields: ['name^3', 'brand^2', 'category'], // name имеет наибольший вес
          type: 'best_fields', // Стандартный тип, который отлично работает для автодополнения
          operator: 'or'
          // Мы убрали type: 'phrase_prefix' и fuzziness, так как они конфликтуют
        }
      }
    });
    
    const suggestions = result.hits.hits.map(hit => ({
      id: hit._id,
      name: hit._source.name,
      category: hit._source.category,
      brand: hit._source.brand
    }));
    
    res.json(suggestions);
  } catch (err) {
    console.error('Autocomplete error details:', err.message);
    res.status(500).json({ error: 'Autocomplete error' });
  }
});

const PORT = process.env.PORT || 3001;
app.listen(PORT, async () => {
  console.log('Backend running on port ' + PORT);
  // Каталог из БД грузим после поднятия порта: без БД движок уже готов (фолбэк на JSON).
  try {
    await engine.loadFromDb();
    console.log('Каталог движка: источник — ' + engine.source);
  } catch (e) {
    console.log('Каталог движка: БД недоступна (' + e.message + '), работаем на JSON-фолбэке');
  }
});
