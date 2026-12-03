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
// Модуль проверки макетов нанесения (layout/): хранилище Git-метода + справочник ТТ.
// Нанесение — отдельный домен: движок условий не трогаем, слои складываются в строке заказа.
const { makeLayoutStore } = require('./layouts.js');
const { makeOrderStore } = require('./orders.js');

// Корень репозитория: локально — два уровня вверх, в Docker — маунт через GIFTS_ROOT.
// GIFTS_DATA_ROOT — где хранить runtime-данные (макеты, заказы, библиотека): по умолчанию
// там же (в репозитории, gitignored); в тестах/смоуках данные изолируются во временный каталог.
const moduleRoot = process.env.GIFTS_ROOT || path.resolve(__dirname, '../..');
const dataRoot = process.env.GIFTS_DATA_ROOT || moduleRoot;

// PostgreSQL
const pool = new Pool({
  connectionString: process.env.DATABASE_URL
});

const engine = makeEngine(pool);
const layouts = makeLayoutStore({ root: dataRoot, pool, moduleRoot });
const orderStore = makeOrderStore({ root: dataRoot });

const app = express();
app.use(cors());
// Макеты приходят base64 внутри JSON (PDF до ~25 МБ) — на /api/layout поднимаем лимит.
app.use('/api/layout', express.json({ limit: '35mb' }));
app.use(express.json());

// Redis
const redis = createClient({ url: process.env.REDIS_URL });
redis.connect().catch(console.error);

// Elasticsearch — опционален: без него работают роуты движка и макетов (поиск — 503).
// Локальный запуск без Docker переменных окружения не задаёт (см. README).
const esClient = process.env.ELASTICSEARCH_URL
  ? new Client({ node: process.env.ELASTICSEARCH_URL })
  : null;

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
  if (!esClient) return res.status(503).json({ error: 'Поиск недоступен: Elasticsearch не настроен' });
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

// ===== Проверка макетов нанесения (модуль layout/) =====

// Каталог техтребований: справочник в БД (редактируемый, следующий этап), без БД — seed JSON.
app.get('/api/layout/specs', (req, res) => {
  res.json(layouts.specsList());
});

// Проверка base64-фрагмента запроса: байты макета из pdfBase64 + защита от не-PDF.
const layoutBytes = (body, res) => {
  const { pdfBase64 } = body || {};
  if (typeof pdfBase64 !== 'string' || !pdfBase64) {
    res.status(400).json({ error: 'Передайте pdfBase64 — содержимое PDF-файла' });
    return null;
  }
  const bytes = new Uint8Array(Buffer.from(pdfBase64, 'base64'));
  if (bytes.length === 0) {
    res.status(400).json({ error: 'Пустой файл' });
    return null;
  }
  if (bytes.length > 25 * 1024 * 1024) {
    res.status(400).json({ error: 'Файл больше 25 МБ' });
    return null;
  }
  // ТТ принимают только PDF; ломанный PDF с заголовком проверка макета опишет сама.
  const header = Buffer.from(bytes.subarray(0, 1024)).toString('latin1');
  if (!header.includes('%PDF-')) {
    res.status(400).json({ error: 'Макет должен быть в формате PDF' });
    return null;
  }
  return bytes;
};

// Загрузка макета (корзина): объект уходит в контентно-адресуемое хранилище Git-метода.
// Вход: { pdfBase64, fileName, customerId? } → { layoutId, fileName, size, dedup }
app.post('/api/layout', async (req, res) => {
  try {
    const bytes = layoutBytes(req.body, res);
    if (!bytes) return;
    const { fileName, customerId } = req.body || {};
    const { layoutId, dedup, entry } = layouts.saveLayout(bytes, {
      fileName,
      uploadedBy: customerId ?? null,
    });
    res.status(dedup ? 200 : 201).json({ layoutId, fileName: entry.fileName, size: entry.size, dedup });
  } catch (err) {
    console.error('Layout save error:', err);
    res.status(err.status || 500).json({ error: err.status ? err.message : 'Ошибка сохранения макета' });
  }
});

// Личный кабинет: загрузка + проверка по технологии разом.
// Вход: { pdfBase64, fileName, techId, customerId? } → { layoutId, report }
app.post('/api/layout/check', async (req, res) => {
  try {
    const bytes = layoutBytes(req.body, res);
    if (!bytes) return;
    const { fileName, techId, customerId } = req.body || {};
    const { layoutId, dedup, entry } = layouts.saveLayout(bytes, {
      fileName,
      uploadedBy: customerId ?? null,
    });
    const report = await layouts.checkLayoutById(layoutId, techId);
    res.json({ layoutId, dedup, fileName: entry.fileName, report });
  } catch (err) {
    console.error('Layout check error:', err);
    res.status(err.status || 500).json({ error: err.status ? err.message : 'Ошибка проверки макета' });
  }
});

// Корзина: проверка уже сохранённого объекта (кеш по содержимому и технологии).
// Вход: { techId } → { layoutId, report }
app.post('/api/layout/:id/check', async (req, res) => {
  try {
    const report = await layouts.checkLayoutById(req.params.id, req.body?.techId);
    res.json({ layoutId: req.params.id, report });
  } catch (err) {
    res.status(err.status || 500).json({ error: err.status ? err.message : 'Ошибка проверки макета' });
  }
});

// Библиотека кабинета: макеты, прошедшие проверку, — для повторного использования в корзине.
app.get('/api/layout/library', (req, res) => {
  const { customerId } = req.query;
  if (!customerId) return res.status(400).json({ error: 'Не задан customerId' });
  res.json(layouts.listSaved(String(customerId)));
});

// Сохранение в кабинет — только прошедший проверку макет (иначе 409).
app.post('/api/layout/library', async (req, res) => {
  try {
    const { customerId, layoutId, techId } = req.body || {};
    if (!customerId || !layoutId || !techId) {
      return res.status(400).json({ error: 'Нужны customerId, layoutId и techId' });
    }
    const saved = await layouts.addSaved(String(customerId), String(layoutId), String(techId));
    res.status(201).json(saved);
  } catch (err) {
    res.status(err.status || 500).json({ error: err.status ? err.message : 'Ошибка сохранения' });
  }
});

// Удаление — единственная операция над сохранённым макетом: он неизменяем.
// Файл-объект остаётся в хранилище, пока на него ссылается хоть один заказ.
app.delete('/api/layout/library', (req, res) => {
  try {
    const { customerId, layoutId, techId } = req.query;
    if (!customerId || !layoutId || !techId) {
      return res.status(400).json({ error: 'Нужны customerId, layoutId и techId' });
    }
    layouts.removeSaved(String(customerId), String(layoutId), String(techId));
    res.json({ deleted: true });
  } catch (err) {
    res.status(err.status || 500).json({ error: err.status ? err.message : 'Ошибка удаления' });
  }
});

// ===== Запуск заказа и черновики =====

// Слой нанесения строки запроса: { imprint: { techId, layoutId, source } }.
// Проверяем макеты до запуска заказа и прикладываем отчёты к строкам снимка:
// заказ хранит файл макета (контентно-адресуемый объект) вместе с отчётом проверки.
async function imprintReports(lines, res) {
  const reports = [];
  for (const l of lines) {
    if (!l.imprint) { reports.push(null); continue; }
    const { techId, layoutId, source } = l.imprint;
    if (!techId || !layoutId) {
      res.status(400).json({ error: 'imprint требует techId и layoutId' });
      return null;
    }
    const report = await layouts.checkLayoutById(String(layoutId), String(techId));
    reports.push({
      techId: String(techId),
      techName: report.techName,
      layoutId: String(layoutId),
      source: source === 'library' ? 'library' : 'upload',
      report,
    });
  }
  return reports;
}

const imprintForOrder = (imprint) => ({
  techId: imprint.techId,
  techName: imprint.techName,
  layoutId: imprint.layoutId,
  fileName: layouts.getEntry(imprint.layoutId).fileName,
  source: imprint.source,
  report: imprint.report,
});

// Запуск заказа: условия оплаты проверяет движок, цены фиксируются в снимке.
// Если у прикреплённых макетов есть несоответствия ТТ — заказ не оформляется (200
// status:'layout_issues'), пока клиент не выберет: «Исправить макет» (/api/order/draft)
// или «Отправить на доработку» (layoutDecision:'send-for-revision' — заказ оформляется
// с меткой needsLayoutRevision и списком несоответствий).
app.post('/api/order/launch', async (req, res) => {
  try {
    const { customerId, lines, date, outstandingDebt, layoutDecision } = req.body || {};
    if (!customerId) return res.status(400).json({ error: 'Не задан customerId' });
    if (!Array.isArray(lines) || !lines.length) {
      return res.status(400).json({ error: 'Корзина пуста: передайте lines: [{ sku, qty }]' });
    }
    const reports = await imprintReports(lines, res);
    if (!reports) return;
    const hasLayoutErrors = reports.some((r) => r && !r.report.ok);
    if (hasLayoutErrors && layoutDecision !== 'send-for-revision') {
      return res.json({
        status: 'layout_issues',
        reason: 'Макеты не соответствуют техническим требованиям',
        lines: lines.map((l, i) => ({
          sku: l.sku ?? l.product_id,
          qty: l.qty,
          ...(reports[i] ? { imprint: imprintForOrder(reports[i]) } : {}),
        })),
      });
    }
    const cartLines = lines.map((l) => {
      const sku = engine.skuById.get(String(l.sku ?? l.product_id)) ?? l.sku;
      return { sku, qty: Math.max(1, Math.round(Number(l.qty) || 0)) };
    });
    const order = await engine.launchOrder(customerId, cartLines, date || new Date().toISOString().slice(0, 10), { outstandingDebt });
    if (order.status === 'blocked_credit_limit') return res.status(409).json(order);
    const persisted = {
      ...order,
      id: orderStore.nextId('ORD'),
      needsLayoutRevision: hasLayoutErrors,
      lines: order.lines.map((line, i) => ({
        ...line,
        ...(reports[i] ? { imprint: imprintForOrder(reports[i]) } : {}),
      })),
    };
    orderStore.create(persisted);
    res.status(201).json(persisted);
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    if (/не найден/.test(err.message)) return res.status(404).json({ error: err.message });
    console.error('Order launch error:', err);
    res.status(500).json({ error: 'Order error' });
  }
});

// Черновик («Исправить макет»): заказ не оформляется, корзина сохраняется в кабинете —
// вместе с отчётами проверки, чтобы вернуться к ней после правки макетов.
app.post('/api/order/draft', async (req, res) => {
  try {
    const { customerId, lines, date } = req.body || {};
    if (!customerId) return res.status(400).json({ error: 'Не задан customerId' });
    if (!Array.isArray(lines) || !lines.length) {
      return res.status(400).json({ error: 'Корзина пуста: передайте lines: [{ sku, qty }]' });
    }
    const reports = await imprintReports(lines, res);
    if (!reports) return;
    const cartLines = lines.map((l) => {
      const sku = engine.skuById.get(String(l.sku ?? l.product_id)) ?? l.sku;
      return { sku, qty: Math.max(1, Math.round(Number(l.qty) || 0)) };
    });
    const priced = await engine.priceCart(customerId, cartLines, date || new Date().toISOString().slice(0, 10));
    const draft = {
      id: orderStore.nextId('DRF'),
      customerId,
      status: 'draft',
      fixedAt: new Date().toISOString(),
      total: priced.total,
      needsLayoutRevision: reports.some((r) => r && !r.report.ok),
      lines: priced.lines.map((pl, i) => ({
        sku: pl.sku,
        name: pl.name,
        qty: pl.qty,
        unitPrice: pl.unitPrice,
        total: pl.total,
        termTitle: pl.applied?.title,
        document: pl.applied?.document,
        ...(reports[i] ? { imprint: imprintForOrder(reports[i]) } : {}),
      })),
    };
    orderStore.create(draft);
    res.status(201).json(draft);
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    if (/не найден/.test(err.message)) return res.status(404).json({ error: err.message });
    console.error('Order draft error:', err);
    res.status(500).json({ error: 'Draft error' });
  }
});

// Заказы и черновики клиента — для кабинета: метка «требуется доработка макета»
// и сохранённые отчёты проверки по строкам.
app.get('/api/orders', (req, res) => {
  const { customerId } = req.query;
  if (!customerId) return res.status(400).json({ error: 'Не задан customerId' });
  res.json(orderStore.listByCustomer(String(customerId)));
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
  if (!esClient) return res.status(503).json({ error: 'Автодополнение недоступно: Elasticsearch не настроен' });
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
  // Справочник техтребований к макетам: таблица layout_specs (автосев из seed при первом
  // старте), без БД — тот же JSON. Редактирование ТТ — следующий этап.
  try {
    const specs = await layouts.initSpecs();
    console.log('Техтребования макетов: источник — ' + specs.source + ' (' + specs.byId.size + ' технологий)');
  } catch (e) {
    console.log('Техтребования макетов: ошибка загрузки — ' + e.message);
  }
});
