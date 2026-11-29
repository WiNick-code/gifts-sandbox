// Каталог движка коммерческих условий внутри бэкенда.
// Node 22 исполняет TypeScript движка напрямую, без сборки: engine/src — чистый ESM-TS
// без Node-зависимостей в ядре; здесь он подключается через require (Node 22.21+).
//
// Источник каталога — файлы репозитория (seed/prototype-*.json + rules/): в прототипе
// товары лежат в PostgreSQL, но движку на этом этапе достаточно и файлов; когда правила
// переедут в БД (этап 1 концепции), этот модуль сменит источник, а ядро не изменится.
//
// Слой состояния вкл/выкл акций: в песочнице это localStorage браузера админа, в бою —
// таблица в БД; здесь — в памяти процесса с сохранением в JSON-файл (gitignored), чтобы
// пережить рестарт в локальном прототипе.

const path = require('path');
const fs = require('fs');

const root = path.resolve(__dirname, '../..');
const statePath = path.join(root, 'backend', 'promo-state.json');

const { loadCatalog, priceCart, launchOrder, validateCatalog, promoPhase, mechanicStatus } = require('../../engine/src/index.ts');

// Каталог прототипа: товары/клиенты прототипа + общий справочник механик.
// loadCatalog из engine читает seed/products.json — для прототипа собираем вручную,
// чтобы не смешивать витринную синтетику (seed/products.json) с каталогом прототипа.
function loadPrototypeCatalog() {
  const { buildTermIndex } = require('../../engine/src/terms.ts');
  const products = JSON.parse(fs.readFileSync(path.join(root, 'seed/prototype-products.json'), 'utf8'));
  const customers = JSON.parse(fs.readFileSync(path.join(root, 'seed/prototype-customers.json'), 'utf8'));
  const mechanics = JSON.parse(fs.readFileSync(path.join(root, 'seed/presets.json'), 'utf8'));

  // Правила прототипа — свой каталог (rules-prototype/): витринная синтетика песочницы
  // (rules/, seed/products.json) тут ни при чём, и валидатор ругался бы на «чужих» клиентов.
  const terms = [];
  const walk = (dir) => {
    for (const name of fs.readdirSync(dir).sort()) {
      if (name.startsWith('._')) continue; // AppleDouble с внешних дисков
      const p = path.join(dir, name);
      if (fs.statSync(p).isDirectory()) { walk(p); continue; }
      if (!name.endsWith('.json')) continue;
      const data = JSON.parse(fs.readFileSync(p, 'utf8'));
      for (const t of data.terms ?? []) {
        terms.push({ ...t, document: t.document ?? data.document, origin: path.relative(root, p) });
      }
    }
  };
  walk(path.join(root, 'rules-prototype'));

  // Валидация при старте: битые правила не должны молча работать в проде.
  const catalog = {
    products: new Map(products.map((p) => [p.sku, p])),
    customers: new Map(customers.map((c) => [c.id, c])),
    mechanics: new Map(mechanics.map((m) => [m.id, m])),
    terms,
    index: buildTermIndex(terms),
  };
  const errors = validateCatalog(catalog).filter((i) => i.level === 'error');
  if (errors.length) {
    throw new Error('Правила не прошли валидацию:\n' + errors.map((i) => `  ${i.termId ?? ''} ${i.message}`).join('\n'));
  }
  return catalog;
}

const catalog = loadPrototypeCatalog();

// Ручное вкл/выкл акций — общий слой состояния с админкой песочницы (ключ gifts.promo-off).
function loadDisabled() {
  try { return new Set(JSON.parse(fs.readFileSync(statePath, 'utf8'))); }
  catch { return new Set(); }
}
let disabled = loadDisabled();

function saveDisabled() {
  fs.writeFileSync(statePath, JSON.stringify([...disabled]));
}

// id прототипа → sku движка: товары в БД имеют числовой SERIAL, движок — строковый sku.
// Генерация детерминированная (P-NNN по порядку в init.sql), поэтому соответствие стабильно.
const skuById = new Map([...catalog.products.keys()].map((sku, i) => [String(i + 1), sku]));
const idBySku = new Map([...skuById.entries()].map(([id, sku]) => [sku, Number(id)]));

function catalogWithState() {
  return { ...catalog, disabledPromos: disabled };
}

module.exports = {
  catalog,
  priceCart: (customerId, lines, date) => priceCart(catalogWithState(), customerId, lines, date),
  launchOrder: (customerId, lines, date, opts) => launchOrder(catalogWithState(), customerId, lines, date, opts),
  promoPhase, mechanicStatus,
  skuById, idBySku,
  getDisabled: () => [...disabled],
  setPromoEnabled(promoId, enabled) {
    if (enabled) disabled.delete(promoId);
    else disabled.add(promoId);
    saveDisabled();
  },
};
