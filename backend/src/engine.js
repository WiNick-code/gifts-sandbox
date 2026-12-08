// Каталог движка коммерческих условий внутри бэкенда.
// Node 22 исполняет TypeScript движка напрямую, без сборки: engine/src — чистый ESM-TS
// без Node-зависимостей в ядре; здесь он подключается через require (Node 22.21+).
//
// Источники (по приоритету):
//   1. PostgreSQL прототипа — товары (sku, price, cost, brand), клиенты, promo_state.
//      Роль условий (rules-prototype/) пока остаются файлами: у правил — история git
//      и валидация при старте; переезд в БД — этап 1 концепции.
//   2. Фолбэк без БД (локальный запуск без Docker): seed/prototype-*.json — те же данные,
//      сгенерированные из init.sql, поэтому расчёты идентичны.
//
// Слой состояния вкл/выкл акций: таблица promo_state в БД; фолбэк — JSON-файл
// (gitignored), чтобы пережить рестарт локального прототипа без БД.

const path = require('path');
const fs = require('fs');

// GIFTS_ROOT — корень репозитория: локально два уровня вверх, в Docker репозиторий
// смонтирован отдельно от /app (docker-compose), и путь задаётся переменной окружения.
// Путь из окружения — только абсолютный, из обычных сегментов и без обхода («..»):
// всё остальное считается ошибкой конфигурации, и модуль не читает файлы откуда попало.
const SAFE_ABS_PATH = /^\/[A-Za-z0-9._\-/]+$/;
const rootArg = process.env.GIFTS_ROOT || path.resolve(__dirname, '../..');
if (!SAFE_ABS_PATH.test(rootArg) || rootArg.includes('..') || !path.isAbsolute(rootArg)) {
  throw new Error('GIFTS_ROOT должен быть абсолютным путём без обхода каталогов: ' + rootArg);
}
const root = path.resolve(rootArg);
const statePath = path.join(root, 'backend', 'promo-state.json');

const { priceCart, launchOrder, validateCatalog, promoPhase, mechanicStatus } = require(path.join(root, 'engine/src/index.ts'));
const { buildTermIndex } = require(path.join(root, 'engine/src/terms.ts'));

// Правила читаются из файлов всегда: валидация при старте, история в git.
function loadTerms() {
  const terms = [];
  const walk = (dir) => {
    // Граница обхода: читаем только сам каталог и его подкаталоги — имя файла из readdir
    // не выводит чтение за пределы dir.
    const base = path.resolve(dir) + path.sep;
    for (const name of fs.readdirSync(dir).sort()) {
      if (name.startsWith('._')) continue; // AppleDouble с внешних дисков
      const p = path.resolve(dir, name);
      if (!p.startsWith(base)) continue;
      if (fs.statSync(p).isDirectory()) { walk(p); continue; }
      if (!name.endsWith('.json')) continue;
      const data = JSON.parse(fs.readFileSync(p, 'utf8'));
      for (const t of data.terms ?? []) {
        terms.push({ ...t, document: t.document ?? data.document, origin: path.relative(root, p) });
      }
    }
  };
  walk(path.join(root, 'rules-prototype'));
  return terms;
}

function mechanicsMap() {
  const mechanics = JSON.parse(fs.readFileSync(path.join(root, 'seed/presets.json'), 'utf8'));
  return new Map(mechanics.map((m) => [m.id, m]));
}

// Каталог из фолбэк-JSON (без БД): товары/клиенты — те же, что в init.sql.
function catalogFromFiles() {
  const products = JSON.parse(fs.readFileSync(path.join(root, 'seed/prototype-products.json'), 'utf8'));
  const customers = JSON.parse(fs.readFileSync(path.join(root, 'seed/prototype-customers.json'), 'utf8'));
  return {
    products: new Map(products.map((p) => [p.sku, p])),
    customers: new Map(customers.map((c) => [c.id, c])),
    source: 'files',
  };
}

// Каталог из PostgreSQL прототипа: строки products → карточки движка (см. seed/1c-mapping.json —
// та же карта полей: sku, name, category, listPrice=price, cost; brand — в attributes).
// Нестроковые значения pg приходят как строки — приводим к числам движка.
function catalogFromDb(pool) {
  const toProduct = (r) => ({
    sku: r.sku,
    name: r.name,
    category: r.category,
    listPrice: Number(r.price),
    cost: r.cost != null ? Number(r.cost) : 0,
    unit: 'шт.',
    description: r.description ?? undefined,
    attributes: r.brand ? { 'Бренд': r.brand } : undefined,
    productId: r.id,
  });
  const toCustomer = (r) => ({
    id: r.id,
    name: r.name,
    segment: r.segment,
    payment:
      r.payment_type === 'prepay'
        ? { type: 'prepay' }
        : r.payment_type === 'deferral'
          ? { type: 'deferral', days: Number(r.payment_days) }
          : { type: 'deferral_limit', days: Number(r.payment_days), limit: Number(r.payment_limit) },
  });
  return {
    products: new Map(),
    customers: new Map(),
    source: 'database',
    async load() {
      const [prod, cust] = await Promise.all([
        pool.query('SELECT id, sku, name, description, category, brand, price, cost FROM products WHERE sku IS NOT NULL'),
        pool.query('SELECT id, name, segment, payment_type, payment_days, payment_limit FROM customers'),
      ]);
      this.products = new Map(prod.rows.map(toProduct).map((p) => [p.sku, p]));
      this.customers = new Map(cust.rows.map(toCustomer).map((c) => [c.id, c]));
    },
    toProduct, toCustomer, // для тестов
  };
}

// Ручное вкл/выкл: таблица promo_state в БД; фолбэк — локальный JSON-файл.
function makeState(pool, catalog) {
  const memory = new Set();
  try { for (const id of JSON.parse(fs.readFileSync(statePath, 'utf8'))) memory.add(id); } catch { /* пусто — ок */ }

  const dbAvailable = () => pool && catalog.source === 'database';

  return {
    async disabled() {
      if (dbAvailable()) {
        try {
          const r = await pool.query('SELECT promo_id FROM promo_state WHERE enabled = false');
          return new Set(r.rows.map((x) => x.promo_id));
        } catch { /* БД легла — работаем по памяти */ }
      }
      return memory;
    },
    async setEnabled(promoId, enabled) {
      if (enabled) memory.delete(promoId);
      else memory.add(promoId);
      if (!enabled) fs.writeFileSync(statePath, JSON.stringify([...memory])); // фолбэк-персист
      else fs.writeFileSync(statePath, JSON.stringify([...memory]));
      if (dbAvailable()) {
        try {
          await pool.query(
            'INSERT INTO promo_state (promo_id, enabled) VALUES ($1, $2) ' +
            'ON CONFLICT (promo_id) DO UPDATE SET enabled = $2, changed_at = CURRENT_TIMESTAMP',
            [promoId, enabled],
          );
        } catch { /* БД легла — состояние уже в памяти/файле */ }
      }
    },
    memory, // тесты
  };
}

// Сборка каталога: без БД — сразу; с БД — асинхронно (товары приходят запросом).
// Правила валидируются при старте всегда: битые правила не должны молча работать.
function buildCatalog({ products, customers }, source) {
  const terms = loadTerms();
  const catalog = {
    products, customers,
    mechanics: mechanicsMap(),
    terms,
    index: buildTermIndex(terms),
    source,
  };
  const errors = validateCatalog(catalog).filter((i) => i.level === 'error');
  if (errors.length) {
    throw new Error('Правила не прошли валидацию:\n' + errors.map((i) => `  ${i.termId ?? ''} ${i.message}`).join('\n'));
  }
  return catalog;
}

// id БД ↔ sku движка: при работе из БД соответствие лежит в самой карточке (productId),
// из файлов — детерминированная генерация по порядку init.sql.
const skuById = new Map(JSON.parse(fs.readFileSync(path.join(root, 'seed/prototype-products.json'), 'utf8'))
  .map((p, i) => [String(i + 1), p.sku]));
const idBySku = new Map([...skuById.entries()].map(([id, sku]) => [sku, Number(id)]));

function makeEngine(pool) {
  let catalog; let state;

  const api = {
    // Готовность: при источнике «БД» — после loadFromDb(); файлы — синхронно.
    async ready() { return api.catalog; },
    get catalog() { return catalog; },
    get source() { return catalog.source; },
  };

  // Два режима инициализации: с БД (docker-compose) и без (локальный запуск без Docker).
  if (pool && process.env.ENGINE_SOURCE !== 'files') {
    const fromDb = catalogFromDb(pool);
    catalog = buildCatalog(catalogFromFiles(), 'files'); // стартовая заглушка до loadFromDb
    state = makeState(pool, fromDb);
    api.loadFromDb = async () => {
      await fromDb.load();
      catalog = buildCatalog({ products: fromDb.products, customers: fromDb.customers }, 'database');
      api.catalog = catalog;
      // соответствие id ↔ sku — из карточек
      skuById.clear();
      idBySku.clear();
      for (const [sku, p] of fromDb.products) {
        skuById.set(String(p.productId), sku);
        idBySku.set(sku, p.productId);
      }
    };
  } else {
    const files = catalogFromFiles();
    catalog = buildCatalog(files, 'files');
    state = makeState(null, catalog);
    api.loadFromDb = async () => {}; // без БД — уже готовы
  }

  api.priceCart = async (customerId, lines, date) => {
    const disabled = await state.disabled();
    return priceCart({ ...catalog, disabledPromos: disabled }, customerId, lines, date);
  };
  api.launchOrder = async (customerId, lines, date, opts) => {
    const disabled = await state.disabled();
    return launchOrder({ ...catalog, disabledPromos: disabled }, customerId, lines, date, opts);
  };
  api.promoPhase = promoPhase;
  api.mechanicStatus = mechanicStatus;
  api.skuById = skuById;
  api.idBySku = idBySku;
  api.getDisabled = async () => [...(await state.disabled())];
  api.setPromoEnabled = (promoId, enabled) => state.setEnabled(promoId, enabled);

  return api;
}

module.exports = { makeEngine, catalogFromDb, buildCatalog, loadTerms, skuById, idBySku };
