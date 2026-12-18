require('dotenv').config();
const express = require('express');
const cors = require('cors');
const path = require('path');
const { Pool } = require('pg');
const { createClient } = require('redis');
const { Client } = require('@elastic/elasticsearch');

// Движок коммерческих условий: цены корзины и запуск заказа считает он, а не фронт.
// Node 22 исполняет engine/src (TypeScript) напрямую. Каталог — из PostgreSQL прототипа
// (товары с sku и себестоимостью, клиенты), без БД — фолбэк на JSON с теми же данными.
// Слой вкл/выкл акций — таблица promo_state (фолбэк — файл backend/promo-state.json).
const { makeEngine } = require('./engine.js');
// Проверка макетов нанесения — внешний модуль (layout-service): сайт говорит с ним по HTTP
// и не проверяет PDF сам. Пресеты техтребований, макеты и сценарий корзины живут в модуле
// (PostgreSQL); здесь — клиент модуля, «Мои макеты», заказы и роуты вокруг сценария.
// Нанесение — отдельный домен: движок условий не трогаем, слои складываются в строке заказа.
const { makeLayoutClient } = require('./layout-client.js');
const { makeLayoutLibrary } = require('./library.js');
const { makeOrderStore } = require('./orders.js');
const { makeLayoutRoutes } = require('./layout-routes.js');
// Товары, категории и поиск без внешних сервисов — по каталогу движка.
const catalogFallback = require('./catalog-fallback.js');
// Индекс Elasticsearch: при старте сервер сам создаёт и заполняет его товарами каталога.
const { SEARCH_INDEX, ensureSearchIndex } = require('./search-index.js');

// Корень репозитория: локально — два уровня вверх, в Docker — маунт через GIFTS_ROOT.
// GIFTS_DATA_ROOT — где хранить runtime-данные (заказы, библиотека «Мои макеты»): по умолчанию
// там же (в репозитории, gitignored); в тестах/смоуках данные изолируются во временном каталог.
// Оба пути — только абсолютные, из обычных сегментов и без обхода («..»): относительный
// означал бы «каталог запуска», и данные писались бы куда попало.
const SAFE_ABS_PATH = /^\/[A-Za-z0-9._\-/]+$/;
const absoluteRoot = (value, what) => {
  if (!SAFE_ABS_PATH.test(value) || value.includes('..') || !path.isAbsolute(value)) {
    throw new Error(what + ' должен быть абсолютным путём без обхода каталогов: ' + value);
  }
  return path.resolve(value);
};
const moduleRoot = absoluteRoot(process.env.GIFTS_ROOT || path.resolve(__dirname, '../..'), 'GIFTS_ROOT');
const dataRoot = absoluteRoot(process.env.GIFTS_DATA_ROOT || moduleRoot, 'GIFTS_DATA_ROOT');

// PostgreSQL: адрес базы проверяем при старте — только postgres:// или postgresql://.
const databaseUrl = process.env.DATABASE_URL || null;
if (databaseUrl) {
  let parsed;
  try {
    parsed = new URL(databaseUrl);
  } catch {
    throw new Error('DATABASE_URL: некорректный адрес');
  }
  if (parsed.protocol !== 'postgresql:' && parsed.protocol !== 'postgres:') {
    throw new Error('DATABASE_URL: только postgres(postgresql)://, получилось — ' + parsed.protocol);
  }
}
const pool = new Pool(databaseUrl ? { connectionString: databaseUrl } : {});

const engine = makeEngine(pool);
// Модуль проверки макетов: без LAYOUT_SERVICE_URL сайт работает без макетов
// (оформление корзин, где их нет), корзина показывает, что модуль не подключён.
const layout = makeLayoutClient({
  baseUrl: process.env.LAYOUT_SERVICE_URL,
  key: process.env.LAYOUT_SERVICE_KEY || null,
});
const library = makeLayoutLibrary({ root: dataRoot });
const orderStore = makeOrderStore({ root: dataRoot });
// Конструктор КП: логика — в ядре proposal/src (тот же код, что в статической странице),
// здесь — подключение ядра, файловое хранилище кабинета, роуты и печать в PDF (Chromium).
const { makeProposalCore } = require('./proposal-core.js');
const { makeProposalStore } = require('./proposal-store.js');
const { makeProposalRoutes } = require('./proposal-routes.js');
const { makeProposalPdf } = require('./proposal-pdf.js');
const proposalCore = makeProposalCore(moduleRoot);
const proposalStore = makeProposalStore({ root: dataRoot, core: proposalCore.core });
const proposalPdf = makeProposalPdf({ chromePath: process.env.CHROME_PATH || null });

const app = express();
// Публичная страница КП ходит с cookie (открытый доступ после гейта): браузер пропускает
// ответ с учётными данными только при явном origin и credentials — для /api/public свой cors,
// общий (origin *) туда не пишем, иначе он затрёт заголовки.
const publicCors = cors({ origin: true, credentials: true });
const generalCors = cors();
app.use((req, res, next) => (req.path.startsWith('/api/public') ? publicCors(req, res, next) : generalCors(req, res, next)));
// Макеты приходят base64 внутри JSON (PDF до ~25 МБ) — на /api/layout поднимаем лимит.
app.use('/api/layout', express.json({ limit: '35mb' }));
// Картинки КП — base64 до 1 МБ: лимит тела для кабинета КП и публичных роутов.
app.use(['/api/proposals', '/api/public'], express.json({ limit: '3mb' }));
app.use(express.json());
// Сценарий макетов, заказ с макетами, кабинет: всё, что идёт через модуль проверки.
app.use('/api', makeLayoutRoutes({ layout, library, orderStore, engine }));
// «Мои КП», конструктор и публичная страница предложения.
app.use('/api', makeProposalRoutes({ proposal: proposalCore, engine, store: proposalStore, pdf: proposalPdf }));

// Redis (кеш товарных роутов) и Elasticsearch (поиск) — опциональны: локальный запуск без
// Docker не задаёт их адреса, тогда кеш пропускается, а поиск идёт по каталогу в памяти.
const redis = process.env.REDIS_URL ? createClient({ url: process.env.REDIS_URL }) : null;
if (redis) redis.connect().catch(console.error);

const esClient = process.env.ELASTICSEARCH_URL
  ? new Client({ node: process.env.ELASTICSEARCH_URL })
  : null;

// Строки каталога в форме таблицы products — из каталога движка: с БД — из БД,
// без БД — тот же JSON (seed/prototype-products.json), что и для расчёта цен.
const catalogRows = () => catalogFallback.toRows(engine.catalog.products, engine.idBySku);

// Кладёт ответ в кеш, если Redis доступен.
const cachePut = async (key, ttl, value) => {
  if (!redis?.isReady) return;
  try {
    await redis.setEx(key, ttl, JSON.stringify(value));
  } catch (redisErr) {
    console.log('Redis cache error:', redisErr.message);
  }
};

// Middleware для кеширования
const cache = async (req, res, next) => {
  if (!redis?.isReady) return next(); // Redis не настроен или недоступен — отвечаем без кеша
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
  // Без БД (локальный запуск без Docker) — тот же каталог из JSON, что и у движка.
  if (engine.source !== 'database') return res.json(catalogFallback.listProducts(catalogRows(), req.query));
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
    await cachePut(req.originalUrl, 300, result.rows);

    res.json(result.rows);
  } catch (err) {
    console.error('Products error:', err);
    res.status(500).json({ error: 'Database error' });
  }
});

// API: Один товар
app.get('/api/products/:id', cache, async (req, res) => {
  if (engine.source !== 'database') {
    const row = catalogFallback.productById(catalogRows(), req.params.id);
    if (!row) return res.status(404).json({ error: 'Product not found' });
    return res.json(row);
  }
  try {
    const result = await pool.query('SELECT * FROM products WHERE id = $1', [req.params.id]);

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Product not found' });
    }

    await cachePut(req.originalUrl, 300, result.rows[0]);

    res.json(result.rows[0]);
  } catch (err) {
    console.error('Product by id error:', err);
    res.status(500).json({ error: 'Database error' });
  }
});

// API: Поиск через Elasticsearch (с поддержкой подстрок).
// Если Elasticsearch не настроен или не ответил (ещё поднимается, нет индекса) — поиск
// по подстроке по каталогу в памяти: тем же кодом, что встроен в статичную демо-страницу.
app.get('/api/search', async (req, res) => {
  const q = String(req.query.q ?? '');
  const inMemory = (why) => {
    if (why) console.error('Search falls back to in-memory catalog:', why.message || why);
    res.json({ ...catalogFallback.search(catalogRows(), q), source: 'memory' });
  };
  if (!esClient) return inMemory();
  try {
    if (!q) {
      return res.json({ results: [], total: 0 });
    }

    const queryLower = q.toLowerCase();

    const result = await esClient.search({
      index: SEARCH_INDEX,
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
      total: result.hits.total.value,
      source: 'elasticsearch'
    });
  } catch (err) {
    inMemory(err);
  }
});

// API: Категории
app.get('/api/categories', cache, async (req, res) => {
  if (engine.source !== 'database') return res.json(catalogFallback.listCategories(catalogRows()));
  try {
    const result = await pool.query('SELECT DISTINCT category FROM products');

    // Сортируем здесь, а не в SQL: порядок групп — как у каталога в памяти и на статичной
    // странице, какой бы ни была сортировка самой БД (collation сервера бывает разный)
    const categories = result.rows.map(row => row.category).filter(Boolean).sort(catalogFallback.byName);
    
    // Кешируем уже преобразованный массив строк
    await cachePut(req.originalUrl, 3600, categories);
    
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

// ===== Сценарий макетов и запуск заказа =====
//
// Роуты проверки макетов, сценария корзины и запуска заказа — в layout-routes.js
// (модуль проверки макетов отвечает по HTTP через layout-client.js). Сюда они
// смонтированы на /api выше; здесь остаются только каталог, поиск и акции.

// Ручное вкл/выкл акции — общий слой состояния с админкой песочницы. Это действие
// сотрудника: когда задан ADMIN_TOKEN, роут пускает только с ним (заголовок x-admin-token).
// Без переменной (локальный запуск прототипа) роут открыт, как раньше.
app.get('/api/promos/disabled', async (req, res) => res.json(await engine.getDisabled()));
app.post('/api/promos/:id/state', async (req, res) => {
  if (process.env.ADMIN_TOKEN && req.get('x-admin-token') !== process.env.ADMIN_TOKEN) {
    return res.status(403).json({ error: 'Нужен заголовок x-admin-token' });
  }
  const { enabled } = req.body || {};
  if (typeof enabled !== 'boolean') return res.status(400).json({ error: 'enabled должен быть boolean' });
  await engine.setPromoEnabled(req.params.id, enabled);
  res.json({ id: req.params.id, enabled });
});

// API: Автодополнение поиска
app.get('/api/autocomplete', async (req, res) => {
  const q = String(req.query.q ?? '');
  // Без Elasticsearch — подсказки по каталогу в памяти; им же отвечаем, если он не смог.
  const inMemory = (why) => {
    if (why) console.error('Autocomplete falls back to in-memory catalog:', why.message || why);
    res.json(catalogFallback.autocomplete(catalogRows(), q));
  };
  if (!esClient) return inMemory();
  try {
    if (!q || q.length < 2) {
      return res.json([]);
    }

    const result = await esClient.search({
      index: SEARCH_INDEX,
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
    inMemory(err);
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
  // Поиск: если Elasticsearch задан, индекс «products» создаётся и заполняется товарами
  // каталога сам — руками его в Docker никто не создаёт. Не получилось — не страшно:
  // поиск и подсказки ответят по каталогу в памяти.
  try {
    const index = await ensureSearchIndex(esClient, catalogRows());
    if (index?.created) {
      console.log(index.errors
        ? 'Поиск: индекс создан, но часть товаров загрузилась с ошибками'
        : 'Поиск: индекс создан, товаров — ' + index.indexed);
    } else if (index) {
      console.log('Поиск: индекс уже есть');
    }
  } catch (e) {
    console.log('Поиск: Elasticsearch недоступен (' + e.message + ') — поиск пойдёт по каталогу в памяти');
  }
  // Модуль проверки макетов — внешний: сайт только спрашивает его по HTTP. Без него
  // корзина оформляется без макетов, а страница показывает, что модуль не подключён.
  // Адрес и ключ уже проверены клиентом модуля (layout-client.js) — здесь только-health.
  try {
    const health = layout.configured ? await layout.health() : null;
    if (health) console.log('Модуль проверки макетов: подключён (хранилище — ' + health.store + ')');
    else console.log('Модуль проверки макетов: недоступен по LAYOUT_SERVICE_URL — макеты в корзине отключены');
  } catch (e) {
    console.log('Модуль проверки макетов: недоступен (' + e.message + ') — макеты в корзине отключены');
  }
  // Конструктор КП: кабинет работает всегда; PDF — только если найден Chromium (иначе печать браузером)
  console.log(
    'КП: кабинет готов (' + proposalStore.get().proposals.length + ' предложений); PDF — ' +
      (proposalPdf.available ? 'Chromium, ' + proposalPdf.chrome : 'недоступен без Chromium, страница предложит печать браузером'),
  );
});
